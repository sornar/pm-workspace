import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import {member} from './fixtures.ts';
import {MemoryKpiPeriodStore} from '../server/kpi-period-store.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';

const at='2026-10-10T03:00:00Z',ended='2026-11-01T03:00:00Z';
function setup(){
 const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'admin'};
 access.workspaceRoles=[{id:'admin-role',memberId:'admin',role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at}];
 access.teamMemberships=[['pm','TEAM_A','TEAM_PM'],['alice','TEAM_A','TEAM_MEMBER'],['bob','TEAM_A','TEAM_MEMBER'],
  ['viewer','TEAM_A','TEAM_MEMBER'],['carol','TEAM_B','TEAM_MEMBER']].map(([id,teamId,role])=>({
   id:'tm-'+id,memberId:id,teamId,role:role as 'TEAM_PM'|'TEAM_MEMBER',active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL' as const,
  }));
 const store=new MemoryKpiPeriodStore({scope:'edit-fixture',access,activeTeamIds:['TEAM_A','TEAM_B'],
  members:['admin','pm','alice','bob','viewer','carol'].map(id=>member(id)),
  kpis:[{id:101,teamId:'TEAM_A',title:'Quality',unit:'%',definitionVersion:1,target:'99.5'},
   {id:102,teamId:'TEAM_A',title:'Second quality',unit:'%',definitionVersion:2,target:'100'},
   {id:202,teamId:'TEAM_B',title:'Hidden KPI',unit:'items',definitionVersion:1,target:'10'}]});
 return {store,service:new KpiPeriodService(store)};
}
const manifest=()=>[101,102].map(id=>({kpiId:id,definitionVersion:id===101?1:2,title:id===101?'Quality':'Second quality',unit:'%',
 aggregation:'RATIO_OF_SUMS',direction:'HIGHER_IS_BETTER',target:id===101?'99.5':'100',weightBps:5000,
 editorIds:[id===101?'alice':'bob'],slots:[{inputKey:'monthly',required:true,sourceContract:'certified-source-'+id}]}));
const create=(id='cycle-edit')=>({requestId:'create-'+id,command:{type:'CREATE_KPI_CYCLE',id,teamId:'TEAM_A',periodSchemeId:id,month:'2026-10',manifest:manifest()}});
const save=(kpiId:number,version:number)=>({requestId:'save-kpi-'+kpiId,cycleId:'cycle-edit',command:{type:'SAVE_KPI_MEASUREMENT',version,kpiId,
 observation:{inputKey:'monthly',sourceKey:'PRIVATE_SOURCE_'+kpiId,numerator:'0',denominator:'100'},
 evidence:{reference:'https://private.invalid/evidence/'+kpiId,contentHash:'a'.repeat(64)},attested:true,reason:''}});
async function open(){const result=setup();await result.service.execute('pm',create(),at);return result;}
async function measured(){const result=await open();await result.service.execute('alice',save(101,1),at);await result.service.execute('bob',save(102,2),at);return result;}

test('KP1 editor context contains raw inputs only for the assigned KPI and is read-only',async()=>{
 const {store,service}=await measured();const before=store.measurementHistory();
 const own=await service.editor('alice','cycle-edit','sub-alice',at);
 assert.deepEqual(own.rows.map(row=>row.kpiId),[101]);
 assert.equal(own.rows[0].slots[0].measurement?.observation.numerator,'0');
 assert.equal(own.rows[0].slots[0].measurement?.revision,1);
 assert.equal(own.rows[0].slots[0].canSave,true);
 assert.doesNotMatch(JSON.stringify(own),/PRIVATE_SOURCE_102|evidence\/102|sub-alice|googleSub|gmail\.com|admin-role/);
 const manager=await service.editor('pm','cycle-edit','sub-pm',at);
 assert.deepEqual(manager.rows.map(row=>row.kpiId),[101,102]);
 assert.deepEqual(store.measurementHistory(),before);
 assert.equal((await service.detail('pm','cycle-edit')).status,'OPEN');
});
test('KP1 editor rejects unassigned same-Team actors and rechecks subject and revocation',async()=>{
 const {store,service}=await open();
 await assert.rejects(service.editor('viewer','cycle-edit','sub-viewer',at),{code:'FORBIDDEN'});
 await assert.rejects(service.editor('carol','cycle-edit','sub-carol',at),{code:'FORBIDDEN'});
 await assert.rejects(service.editor('alice','cycle-edit','wrong-subject',at),{code:'FORBIDDEN'});
 store.updateAccess(access=>{access.teamMemberships=access.teamMemberships.filter(row=>row.memberId!=='alice');});
 await assert.rejects(service.editor('alice','cycle-edit','sub-alice',at),{code:'FORBIDDEN'});
});
test('KP1 editor action availability reuses complete-data and independent review rules',async()=>{
 const {service}=await open();
 const empty=await service.editor('alice','cycle-edit','sub-alice',at);
 assert.equal(empty.actions.submit.allowed,false);assert.ok(empty.actions.submit.reason);
 await service.execute('alice',save(101,1),at);await service.execute('bob',save(102,2),at);
 const complete=await service.editor('alice','cycle-edit','sub-alice',at);
 assert.equal(complete.actions.submit.allowed,true);
 await service.execute('alice',{requestId:'submit-edit-001',cycleId:'cycle-edit',command:{type:'SUBMIT_KPI_CYCLE',version:3}},at);
 const author=await service.editor('alice','cycle-edit','sub-alice',at);
 assert.equal(author.rows[0].slots[0].canSave,false);assert.equal(author.rows[0].slots[0].review.allowed,false);
 const manager=await service.editor('pm','cycle-edit','sub-pm',at);
 assert.equal(manager.rows[0].slots[0].review.allowed,true);assert.equal(manager.actions.return.allowed,true);
 assert.equal(manager.actions.close.allowed,false);
 await service.execute('pm',{requestId:'review-edit-101',cycleId:'cycle-edit',command:{type:'REVIEW_KPI_MEASUREMENT',version:4,kpiId:101,inputKey:'monthly',measurementRevision:1}},at);
 await service.execute('pm',{requestId:'review-edit-102',cycleId:'cycle-edit',command:{type:'REVIEW_KPI_MEASUREMENT',version:5,kpiId:102,inputKey:'monthly',measurementRevision:1}},at);
 assert.equal((await service.editor('pm','cycle-edit','sub-pm',at)).actions.close.allowed,false,'Period has not ended');
 assert.equal((await service.editor('pm','cycle-edit','sub-pm',ended)).actions.close.allowed,true);
});
test('KP1 source catalog is bounded, Team-authorized and contains only permitted member references',async()=>{
 const {service}=setup();
 const first=await service.catalog('pm',{teamId:'TEAM_A',limit:1,offset:0},'sub-pm');
 assert.equal(first.total,2);assert.deepEqual(first.items.map(row=>row.id),[101]);
 const second=await service.catalog('pm',{teamId:'TEAM_A',limit:1,offset:1},'sub-pm');
 assert.deepEqual(second.items.map(row=>row.id),[102]);
 assert.ok(first.members.some(row=>row.id==='alice'));
 assert.equal(first.members.some(row=>row.id==='admin'||row.id==='carol'),false);
 for(const ref of first.members)assert.deepEqual(Object.keys(ref).sort(),['id','name']);
 assert.doesNotMatch(JSON.stringify(first),/googleSub|gmail\.com|Hidden KPI/);
 const empty=await service.catalog('pm',{teamId:'TEAM_A',limit:1,offset:9},'sub-pm');
 assert.equal(empty.total,2);assert.deepEqual(empty.items,[]);
 await assert.rejects(service.catalog('pm',{teamId:'TEAM_B'},'sub-pm'),{code:'FORBIDDEN'});
 await assert.rejects(service.catalog('alice',{teamId:'TEAM_A'},'sub-alice'),{code:'FORBIDDEN'});
 await assert.rejects(service.catalog('pm',{teamId:'TEAM_A'},'wrong-subject'),{code:'FORBIDDEN'});
});
test('KP1 explicit new-period target can differ from the proven current source without writing legacy KPI',async()=>{
 const {store,service}=setup(),input=create('independent-target');
 input.command.manifest=input.command.manifest.map(row=>({...row,sourceTarget:row.target,target:row.kpiId===101?'89':row.target}));
 const result=await service.execute('pm',input,at);assert.equal(result.version,1);
 const cycle=await service.detail('pm',result.id);assert.equal(cycle.manifest[0].target,'89');
 assert.equal(cycle.manifest[0].sourceTarget,'99.5');
 const current=await store.transaction(store.scope,tx=>tx.kpis([101]));assert.equal(current[0].target,'99.5');
 const stale=create('stale-source-target');
 stale.command.manifest=stale.command.manifest.map(row=>({...row,sourceTarget:row.kpiId===101?'98':row.target,target:'89'}));
 await assert.rejects(service.execute('pm',stale,at),{code:'CONFLICT'});
});
test('KP1 editor never leaks a pending amendment to another assigned Member',async()=>{
 const {service}=await measured();
 await service.execute('alice',{requestId:'submit-amend-001',cycleId:'cycle-edit',command:{type:'SUBMIT_KPI_CYCLE',version:3}},ended);
 await service.execute('pm',{requestId:'review-amend-101',cycleId:'cycle-edit',command:{type:'REVIEW_KPI_MEASUREMENT',version:4,kpiId:101,inputKey:'monthly',measurementRevision:1}},ended);
 await service.execute('pm',{requestId:'review-amend-102',cycleId:'cycle-edit',command:{type:'REVIEW_KPI_MEASUREMENT',version:5,kpiId:102,inputKey:'monthly',measurementRevision:1}},ended);
 await service.execute('pm',{requestId:'close-amend-001',cycleId:'cycle-edit',command:{type:'CLOSE_KPI_CYCLE',version:6}},ended);
 const {type,version,...change}=save(101,1).command;void type;void version;
 change.observation.numerator='99';change.reason='Correct source';
 await service.execute('alice',{requestId:'request-amend-001',cycleId:'cycle-edit',command:{type:'REQUEST_KPI_AMENDMENT',version:7,reason:'Correction evidence',changes:[change]}},ended);
 const own=await service.editor('alice','cycle-edit','sub-alice',ended);assert.equal(own.amendments.length,1);
 const other=await service.editor('bob','cycle-edit','sub-bob',ended);assert.deepEqual(other.amendments,[]);
 assert.doesNotMatch(JSON.stringify(other),/PRIVATE_SOURCE_101|evidence\/101|Correction evidence/);
 const manager=await service.editor('pm','cycle-edit','sub-pm',ended);
 assert.equal(manager.amendments[0].accept.allowed,true);assert.equal(manager.amendments[0].reject.allowed,true);
 assert.equal(own.amendments[0].accept.allowed,false);
});
