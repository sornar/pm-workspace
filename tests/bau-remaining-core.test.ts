import test from 'node:test';
import assert from 'node:assert/strict';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {previewBauSchedule} from '../server/bau-schedule-preview.ts';
import {fixture,NOW} from './fixtures.ts';
import {emptyAccessState} from '../src/domain/access.ts';

const now='2026-10-20T03:00:00Z',teamId='MASTER_ORDER_ALLOCATION';
const window={start:'2026-10-12',endExclusive:'2026-11-01'};
function setup(){
 const state=fixture();state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.access.workspaceRoles=[{id:'admin',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}];
 state.access.teamMemberships=[{id:'alice-team',memberId:'alice',teamId,role:'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:NOW,updatedAt:NOW}];
 const store=new MemoryBauStore(state,'remaining-core');
 return {store,service:new BauService(store,'remaining-bau-core-test-secret-32-bytes')};
}
const definition=()=>({id:'weekly',teamId,ownerId:'alice',
 task:{title:'Weekly maintenance',description:'Synthetic only',workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}});
async function create(service:BauService,rule?:unknown){
 await service.saveSchedule('pm','core-create-001',{...definition(),...(rule?{rule}:{})},now);
 await service.setStatus('pm','core-active-001','weekly',1,'ACTIVE',now);
}

test('BA1 Future explicitly retains/cancels the exact orphaned overrides without silently changing rule bounds',async()=>{
 const {service,store}=setup();await create(service);
 await service.overrideThis('pm','core-this-001','weekly',2,'2026-10-19',{startDate:'2026-10-20',dueDate:'2026-10-24'},'Moved one cycle',now);
 await service.skipOccurrence('pm','core-skip-001','weekly',3,'2026-10-26','Skip older slot',now);
 const before=await store.read(draft=>draft);
 const changes={rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2],count:1},
  overrideDecisions:{'2026-10-19':'RETAIN','2026-10-26':'CANCEL'}};
 const result=await service.changeFuture('pm','core-future-001','weekly',4,'2026-10-19',changes,'Reviewed both impacts',now);
 assert.deepEqual(result,{id:'weekly',version:5});
 const page=await service.preview('pm','weekly',window,now);
 assert.deepEqual(page.items.map(row=>[row.originalRecurrenceId,row.startDate]),[
  ['2026-10-12','2026-10-12'],['2026-10-19','2026-10-20'],['2026-10-27','2026-10-27']]);
 const after=await store.read(draft=>draft);
 assert.equal(after.ledger.schedules.weekly.rule.anchor,'2026-10-27');
 assert.equal(after.ledger.schedules.weekly.rule.count,1);
 assert.equal(after.ledger.overrides[JSON.stringify(['weekly','2026-10-26'])],undefined);
 assert.equal(before.ledger.overrides[JSON.stringify(['weekly','2026-10-26'])].skipped,true);
 assert.deepEqual(await service.changeFuture('pm','core-future-001','weekly',4,'2026-10-19',changes,'Reviewed both impacts',now),result);
 const generated=await service.confirm('pm',{requestId:'core-retained-confirm-001',scheduleId:'weekly',expectedVersion:5,
  previewToken:page.token,selected:['2026-10-19']},now);
 assert.equal(generated[0].originalRecurrenceId,'2026-10-19');
 assert.equal(store.snapshot().tasks.find(row=>row.id===generated[0].taskId)?.plannedStartDate,'2026-10-20');
});

test('BA1 Future rejects missing, extra or invalid override decisions without writing a version',async()=>{
 const {service,store}=setup();await create(service);
 await service.overrideThis('pm','core-invalid-this','weekly',2,'2026-10-19',{title:'One special cycle'},'Special task',now);
 const before=await store.read(draft=>draft);
 const rule={kind:'WEEKLY',anchor:'2026-10-20',interval:1,weekdays:[2]};
 for(const [index,overrideDecisions] of [{},{'2026-10-19':'UNKNOWN'},{'2026-10-19':'RETAIN','2026-10-26':'CANCEL'}].entries()){
  await assert.rejects(service.changeFuture('pm',`core-invalid-decisions-${index}`,'weekly',3,'2026-10-19',
   {rule,overrideDecisions},'Review required',now),/OVERRIDE_IMPACT|VALIDATION/);
 }
 assert.deepEqual(await store.read(draft=>draft),before);
});

test('BA1 occurrence cursor traverses all nominal dates once across pages and Confirm can use a later page',async()=>{
 const {service,store}=setup();
 await create(service,{kind:'DAILY',anchor:'2026-01-01',interval:1});
 const full={start:'2026-01-01',endExclusive:'2027-01-01'},seen:string[]=[];
 let after:string|undefined;
 do{
  const page=await store.read(draft=>previewBauSchedule(draft,draft.ledger.schedules.weekly,full,'2026-12-31',{limit:12,after}));
  assert.ok(page.items.length<=12);
  seen.push(...page.items.map(row=>row.originalRecurrenceId));
  after=page.nextCursor??undefined;
  if(seen.length>365)assert.fail('Cursor repeated a nominal slot');
 }while(after);
 assert.equal(seen.length,365);assert.equal(new Set(seen).size,365);
 const later=await service.preview('pm','weekly',full,now,{limit:12,after:'2026-09-30'});
 assert.equal(later.items[0].originalRecurrenceId,'2026-10-01');
 assert.equal(later.items.length,12);
 const result=await service.confirm('pm',{requestId:'core-page-confirm-001',scheduleId:'weekly',expectedVersion:2,
  previewToken:later.token,selected:['2026-10-01'],catchUpReason:'Explicit missed cycle'},now);
 assert.equal(result[0].originalRecurrenceId,'2026-10-01');
 const fresh=await service.preview('pm','weekly',full,now,{limit:12,after:'2026-09-30'});
 assert.equal(fresh.items[0].status,'GENERATED');
 await assert.rejects(service.preview('pm','weekly',full,now,{limit:101}),/VALIDATION/);
 await assert.rejects(service.preview('pm','weekly',full,now,{after:'2027-01-01'}),/VALIDATION/);
});
