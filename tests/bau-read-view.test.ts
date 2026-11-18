import test from 'node:test';
import assert from 'node:assert/strict';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {fixture,NOW} from './fixtures.ts';

const now='2026-10-20T03:00:00Z',teamId='MASTER_ORDER_ALLOCATION';
const window={start:'2026-10-12',endExclusive:'2026-11-01'};
function setup(){
 const state=fixture();state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.access.teamMemberships=state.members.map(member=>({id:member.id+'-team',memberId:member.id,
  teamId:member.id==='bob'?'DEMAND_SUPPLY':teamId,role:member.id==='pm'?'TEAM_PM' as const:'TEAM_MEMBER' as const,
  active:true,version:1,source:'MANUAL' as const,createdAt:NOW,updatedAt:NOW}));
 state.projects=['visible','hidden','archived'].map(id=>({id:'project-'+id,title:id+' project',description:'',ownerId:'pm',
  startDate:'2026-01-01',dueDate:'2026-12-31',archived:id==='archived',version:1,createdAt:NOW,updatedAt:NOW}));
 state.access.projectTeams=state.projects.map(project=>({id:'scope-'+project.id,projectId:project.id,
  teamId:project.id==='project-hidden'?'DEMAND_SUPPLY':teamId,version:1,createdAt:NOW}));
 const store=new MemoryBauStore(state,'scoped-bau-view');
 return {store,service:new BauService(store,'scoped-bau-view-test-secret-at-least-32')};
}
const definition=(id='schedule-a')=>({id,teamId,ownerId:'alice',
 task:{title:'Scoped BAU template',description:'Synthetic template',workstream:'MASTER_DATA',projectId:'project-visible',
  ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
async function active(service:BauService){
 await service.saveSchedule('pm','view-save-001',definition(),now);
 await service.setStatus('pm','view-activate-001','schedule-a',1,'ACTIVE',now);
}

test('BA1 editor context selects current visible references without auth/email or hidden Team identities',async()=>{
 const {store,service}=setup(),before=await store.read(draft=>draft);
 const context=await service.editorContext('pm',teamId,now);
 assert.equal(context.sourceState,'AVAILABLE');assert.equal(context.capabilities.manage,true);
 assert.deepEqual(context.owners.map(row=>row.id),['alice','pm']);
 assert.deepEqual(context.projects.map(row=>row.id),['project-visible']);
 assert.ok(context.workstreams.some(row=>row.id==='MASTER_DATA'));
 assert.ok(context.workstreams.every(row=>row.teamId===teamId));
 assert.doesNotMatch(JSON.stringify(context),/googleSub|@gmail|sub-alice|project-hidden|bob/);
 assert.equal(context.checkedAt,now);assert.ok(Number.isInteger(context.calendarVersion));
 assert.equal((await service.editorContext('alice',teamId,now)).capabilities.manage,false);
 await assert.rejects(service.editorContext('bob',teamId,now),{code:'FORBIDDEN'});
 assert.deepEqual(await store.read(draft=>draft),before);
});

test('BA1 list filters before deterministic pagination and reports only the visible total',async()=>{
 const {service,store}=setup();
 for(const id of ['schedule-c','schedule-a','schedule-b'])await service.saveSchedule('pm','save-'+id,definition(id),now);
 await service.setStatus('pm','view-state-b','schedule-b',1,'ACTIVE',now);
 await store.transact(async draft=>{
  const source=structuredClone(draft.ledger.schedules['schedule-a']);
  draft.ledger.schedules['aaa-hidden']={...source,id:'aaa-hidden',teamId:'DEMAND_SUPPLY',ownerId:'bob'};
 });
 const page=await service.list('alice',{teamId,limit:1,offset:1});
 assert.equal(page.total,3);assert.equal(page.limit,1);assert.equal(page.offset,1);
 assert.deepEqual(page.items.map(row=>row.id),['schedule-b']);
 assert.equal(page.items[0].title,'Scoped BAU template');assert.equal(page.items[0].ownerName,'alice');
 assert.equal(page.items[0].capabilities.manage,false);
 const activeOnly=await service.list('pm',{teamId,status:'ACTIVE',ownerId:'alice',workstream:'MASTER_DATA',limit:1});
 assert.equal(activeOnly.total,1);assert.equal(activeOnly.items[0].id,'schedule-b');
 assert.doesNotMatch(JSON.stringify(page),/aaa-hidden|bob|googleSub|@gmail/);
 await assert.rejects(service.list('alice',{teamId:'DEMAND_SUPPLY'}),{code:'FORBIDDEN'});
 await assert.rejects(service.list('alice',{ownerId:'bob'}),{code:'FORBIDDEN'});
 await assert.rejects(service.list('pm',{limit:101}),{code:'VALIDATION'});
 await assert.rejects(service.list('pm',{status:'UNSUPPORTED'}),{code:'VALIDATION'});
});

test('BA1 definition Preview is read-only before Save and respects selected Team/project scope',async()=>{
 const {service,store}=setup(),before=await store.read(draft=>draft);
 const view=await service.previewDefinition('pm',definition(),window,now);
 assert.equal(view.definition.id,'schedule-a');assert.equal(view.items.length,3);
 assert.ok(view.items.every(row=>row.canConfirm===false));
 assert.equal(Object.hasOwn(view,'token'),false);assert.equal(view.checkedAt,now);
 assert.equal(view.sourceState,'DRAFT_PREVIEW');
 await assert.rejects(service.previewDefinition('alice',definition(),window,now),{code:'FORBIDDEN'});
 await assert.rejects(service.previewDefinition('pm',{...definition(),task:{...definition().task,projectId:'project-hidden'}},window,now),{code:'FORBIDDEN'});
 await assert.rejects(service.saveSchedule('pm','view-hidden-project',{
  ...definition(),task:{...definition().task,projectId:'project-hidden'}},now),{code:'FORBIDDEN'});
 assert.deepEqual(await store.read(draft=>draft),before);
});

test('BA1 Preview blocks inactive owners and moved workstreams using the same checks as Confirm',async()=>{
 const {service,store}=setup();await active(service);
 const prior=await service.preview('alice','schedule-a',window,now);
 store.mutateState(state=>{state.members.find(row=>row.id==='alice')!.active=false;});
 const inactive=await service.preview('pm','schedule-a',window,now);
 const row=inactive.items.find(item=>item.originalRecurrenceId==='2026-10-19')!;
 assert.equal(row.canConfirm,false);assert.ok(row.blockedReasons.includes('REFERENCE_UNAVAILABLE'));
 const before=store.snapshot().tasks.length;
 await assert.rejects(service.confirm('pm',{requestId:'view-inactive-confirm',scheduleId:'schedule-a',expectedVersion:2,
  previewToken:inactive.token,selected:['2026-10-19']},now));
 assert.equal(store.snapshot().tasks.length,before);
 store.mutateState(state=>{
  state.members.find(row=>row.id==='alice')!.active=true;
  state.current=getWorkstreams(state).map(stream=>({id:stream.id,kind:'workstream' as const,entityId:stream.id,
   body:{...stream,...(stream.id==='MASTER_DATA'?{teamId:'DEMAND_SUPPLY'}:{})}}));
 });
 const moved=await service.preview('alice','schedule-a',window,now);
 assert.ok(moved.items.every(item=>!item.canConfirm));
 assert.ok(moved.items.every(item=>item.task===null));
 await assert.rejects(service.confirm('alice',{requestId:'view-moved-confirm',scheduleId:'schedule-a',expectedVersion:2,
  previewToken:prior.token,selected:['2026-10-19']},now));
 assert.equal(store.snapshot().tasks.length,before);
});

test('BA1 saving a template cannot bind a hidden cross-Team project',async()=>{
 const {service,store}=setup(),before=await store.read(draft=>draft);
 await assert.rejects(service.saveSchedule('pm','view-forbidden-project',{
  ...definition(),task:{...definition().task,projectId:'project-hidden'}},now),{code:'FORBIDDEN'});
 assert.deepEqual(await store.read(draft=>draft),before);
});

test('BA1 a workstream moved to another Team invalidates an already issued Confirm token',async()=>{
 const {service,store}=setup();
 await service.saveSchedule('pm','view-move-create',{...definition(),task:{...definition().task,projectId:''}},now);
 await service.setStatus('pm','view-move-activate','schedule-a',1,'ACTIVE',now);
 const preview=await service.preview('alice','schedule-a',window,now),before=store.snapshot().tasks.length;
 store.mutateState(state=>{
  state.current=getWorkstreams(state).map(stream=>({id:stream.id,kind:'workstream' as const,entityId:stream.id,
   body:{...stream,...(stream.id==='MASTER_DATA'?{teamId:'DEMAND_SUPPLY'}:{})}}));
 });
 await assert.rejects(service.confirm('alice',{requestId:'view-workstream-team-moved',scheduleId:'schedule-a',expectedVersion:2,
  previewToken:preview.token,selected:['2026-10-19']},now));
 assert.equal(store.snapshot().tasks.length,before);
});

test('BA1 Detail/redacted Preview never substitutes hidden owners with a different person',async()=>{
 const {service,store}=setup();await active(service);
 const current=await service.detail('pm','schedule-a',now);
 assert.equal(current.definition?.ownerId,'alice');assert.equal(current.capabilities.manage,true);
 assert.equal(current.sourceState,'AVAILABLE');assert.equal(current.segments.length,1);
 store.mutateState(state=>{state.access!.teamMemberships.find(row=>row.memberId==='alice')!.teamId='DEMAND_SUPPLY';});
 const detail=await service.detail('pm','schedule-a',now),list=await service.list('pm');
 assert.equal(detail.definition,null);assert.equal(detail.sourceState,'BLOCKED');
 assert.equal(list.items[0].ownerId,null);assert.equal(list.items[0].ownerName,null);
 const preview=await service.preview('pm','schedule-a',window,now);
 assert.ok(preview.items.every(row=>row.task===null&&!row.canConfirm));
 assert.doesNotMatch(JSON.stringify({detail,list,preview}),/"alice"|sub-alice|@gmail|googleSub/);
});

test('BA1 Future Preview returns exact override impacts before decisions and never writes',async()=>{
 const {service,store}=setup();await active(service);
 await service.overrideThis('pm','view-this-before-future','schedule-a',2,'2026-10-19',{title:'Special cycle'},'Do not lose this',now);
 const before=await store.read(draft=>draft);
 const view=await service.previewFuture('pm','schedule-a',3,'2026-10-19',{
  rule:{kind:'WEEKLY',anchor:'2026-10-20',interval:1,weekdays:[2]}},window,now);
 assert.deepEqual(view.impacted.map(row=>row.originalRecurrenceId),['2026-10-19']);
 assert.equal(view.version,3);assert.equal(view.checkedAt,now);
 assert.deepEqual(view.items.map(row=>row.originalRecurrenceId),['2026-10-12','2026-10-20','2026-10-27']);
 assert.ok(view.items.every(row=>!row.canConfirm));
 assert.deepEqual(await store.read(draft=>draft),before);
 await assert.rejects(service.previewFuture('alice','schedule-a',3,'2026-10-19',{rule:definition().rule},window,now),{code:'FORBIDDEN'});
});
