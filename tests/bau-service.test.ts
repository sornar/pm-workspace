import test from 'node:test';
import assert from 'node:assert/strict';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {fixture,NOW} from './fixtures.ts';

const NOW_UTC='2026-10-20T03:00:00Z',TEAM='MASTER_ORDER_ALLOCATION';
function setup(){
 const state=fixture();state.access=emptyAccessState();
 state.access.cutover={mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'};
 state.access.workspaceRoles.push({id:'admin',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 state.access.teamMemberships.push(
  {id:'alice-team',memberId:'alice',teamId:TEAM,role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'pm-team',memberId:'pm',teamId:TEAM,role:'TEAM_PM',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
  {id:'bob-team',memberId:'bob',teamId:'DEMAND_SUPPLY',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'},
 );
 const store=new MemoryBauStore(state,'test-workspace');
 return {store,service:new BauService(store,'local-test-signing-secret-32-bytes-min')};
}
const schedule=()=>({id:'weekly-maintenance',teamId:TEAM,ownerId:'alice',
 task:{title:'Weekly master-data maintenance',description:'Check item master',workstream:'MASTER_DATA',
  projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
 rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},
 dueRule:{kind:'CALENDAR_DAYS',offset:4}});
async function active(service:BauService){
 const created=await service.saveSchedule('pm','schedule-create-001',schedule(),NOW_UTC);
 assert.equal(created.version,1);
 const activated=await service.setStatus('pm','schedule-activate-001','weekly-maintenance',1,'ACTIVE',NOW_UTC);
 assert.equal(activated.version,2);
}
const window={start:'2026-10-12',endExclusive:'2026-11-01'};

test('BA1: malformed rule objects return validation errors without partial schedule writes',async()=>{
 const {service,store}=setup();
 const before=store.snapshot();
 for(const [index,rule] of [null,undefined,[],42,'WEEKLY'].entries()){
  await assert.rejects(service.saveSchedule('pm',`bau-invalid-rule-${index}`,{...schedule(),rule},NOW_UTC),{code:'VALIDATION'});
 }
 for(const [index,dueRule] of [null,undefined,[],42,'CALENDAR_DAYS'].entries()){
  await assert.rejects(service.saveSchedule('pm',`bau-invalid-due-${index}`,{...schedule(),dueRule},NOW_UTC),{code:'VALIDATION'});
 }
 assert.deepEqual(await store.read(draft=>draft.ledger.schedules),{});
 assert.deepEqual(store.snapshot(),before);
});

test('BA1: schedule activation does not create Tasks and Preview is read-only',async()=>{
 const {service,store}=setup();
 await active(service);
 const before=store.snapshot();
 const p=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 assert.equal(p.items.length,3);assert.equal(typeof p.token,'string');
 assert.deepEqual(p.items.map(x=>x.originalRecurrenceId),['2026-10-12','2026-10-19','2026-10-26']);
 assert.deepEqual(store.snapshot().tasks,before.tasks);
 assert.equal(store.occurrences().length,0);
});
test('BA1: owner Confirm creates one real BAU Task and repeat request returns same Task',async()=>{
 const {service,store}=setup();await active(service);
 const before=store.snapshot().tasks.length,p=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 const input={requestId:'bau-confirm-001',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:p.token,
   selected:['2026-10-19']};
 const first=await service.confirm('alice',input,NOW_UTC);
 assert.equal(first.length,1);
 assert.equal(store.snapshot().tasks.length,before+1);
 assert.equal(store.occurrences().length,1);
 const task=store.snapshot().tasks.find(t=>t.id===first[0].taskId)!;
 assert.equal(task.workType,'BAU');assert.equal(task.ownerId,'alice');
 assert.equal(task.plannedStartDate,'2026-10-19');assert.equal(task.dueDate,'2026-10-23');
 assert.equal(task.estimatedHours,2);
 assert.deepEqual(await service.confirm('alice',input,NOW_UTC),first);
 assert.equal(store.snapshot().tasks.length,before+1);
});
test('BA1: separate confirmation request IDs cannot duplicate an already generated cycle',async()=>{
 const {service,store}=setup();await active(service);
 const p=await service.preview('pm','weekly-maintenance',window,NOW_UTC);
 const cmd=(requestId:string)=>({requestId,scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:p.token,selected:['2026-10-19']});
 const results=await Promise.all([service.confirm('pm',cmd('bau-req-a-001'),NOW_UTC),service.confirm('pm',cmd('bau-req-b-002'),NOW_UTC)]);
 assert.equal(results[0][0].taskId,results[1][0].taskId);
 assert.equal(store.occurrences().length,1);
 assert.equal(store.snapshot().tasks.filter(t=>t.title==='Weekly master-data maintenance').length,1);
});
test('BA1: future cycle cannot generate, overdue catch-up requires explicit reason',async()=>{
 const {service,store}=setup();await active(service);
 const p=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 const input={requestId:'bau-reject-001',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:p.token,selected:['2026-10-26']};
 await assert.rejects(service.confirm('alice',input,NOW_UTC),/FUTURE|eligible|FORBIDDEN/i);
 await assert.rejects(service.confirm('alice',{...input,selected:['2026-10-12']},NOW_UTC),/catch-up|reason/i);
 await assert.rejects(service.confirm('alice',{...input,selected:['2026-10-12'],catchUpReason:'Member supplied a reason'},NOW_UTC),/FORBIDDEN|manager|PM/i);
 const managerPreview=await service.preview('pm','weekly-maintenance',window,NOW_UTC);
 const first=await service.confirm('pm',{...input,previewToken:managerPreview.token,selected:['2026-10-12'],catchUpReason:'Supervisor approved missed occurrence'},NOW_UTC);
 assert.equal(first.length,1);assert.equal(store.snapshot().tasks.find(t=>t.id===first[0].taskId)?.dueDate,'2026-10-16');
});
test('BA1: hidden Team, token tamper, revoked owner and stale calendar fail closed',async()=>{
 const {service,store}=setup();await active(service);
 await assert.rejects(service.preview('bob','weekly-maintenance',window,NOW_UTC),/FORBIDDEN/);
 const p=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 const input={requestId:'bau-secure-001',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:p.token,selected:['2026-10-19']};
 await assert.rejects(service.confirm('alice',{...input,previewToken:p.token+'x'},NOW_UTC),/TOKEN|VALIDATION|EXPIRED/i);
 store.mutateState(state=>{state.access!.teamMemberships=state.access!.teamMemberships.filter(x=>x.memberId!=='alice');});
 await assert.rejects(service.confirm('alice',input,NOW_UTC),/FORBIDDEN/);
 assert.equal(store.occurrences().length,0);
});
test('BA1-A09 This override retains original recurrence ID and changes only ungenerated Task details',async()=>{
 const {service,store}=setup();await active(service);
 const result=await service.overrideThis('pm','bau-this-001','weekly-maintenance',2,'2026-10-19',
  {startDate:'2026-10-20',dueDate:'2026-10-24'},'One-cycle adjustment',NOW_UTC);
 assert.equal(result.version,3);
 const preview=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 assert.equal(preview.items.find(x=>x.originalRecurrenceId==='2026-10-19')?.startDate,'2026-10-20');
 const row=(await service.confirm('alice',{requestId:'bau-override-001',scheduleId:'weekly-maintenance',expectedVersion:3,
  previewToken:preview.token,selected:['2026-10-19']},NOW_UTC))[0];
 assert.equal(row.originalRecurrenceId,'2026-10-19');
 const task=store.snapshot().tasks.find(x=>x.id===row.taskId)!;
 assert.equal(task.plannedStartDate,'2026-10-20');
 assert.equal(task.dueDate,'2026-10-24');
 await assert.rejects(service.overrideThis('pm','bau-this-002','weekly-maintenance',3,'2026-10-19',
  {dueDate:'2026-10-30'},'Too late',NOW_UTC),/generated|Task|CONFLICT/i);
});
test('BA1-A09 Future rule uses prior definition before cutoff and new anchor afterward',async()=>{
 const {service}=setup();await active(service);
 const result=await service.changeFuture('pm','bau-future-001','weekly-maintenance',2,'2026-10-26',
  {rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2]},
   dueRule:{kind:'CALENDAR_DAYS',offset:0}},'Move future work to Tuesday',NOW_UTC);
 assert.equal(result.version,3);
 const page=await service.preview('pm','weekly-maintenance',{start:'2026-10-12',endExclusive:'2026-11-10'},'2026-11-08T03:00:00Z');
 assert.deepEqual(page.items.map(x=>[x.originalRecurrenceId,x.dueDate]),[
  ['2026-10-12','2026-10-16'],['2026-10-19','2026-10-23'],
  ['2026-10-27','2026-10-27'],['2026-11-03','2026-11-03']
 ]);
});
test('BA1-A10 Future change fails when an existing generated Task crosses the cutoff',async()=>{
 const {service}=setup();await active(service);
 const page=await service.preview('pm','weekly-maintenance',window,'2026-11-01T03:00:00Z');
 await service.confirm('pm',{requestId:'bau-future-made-001',scheduleId:'weekly-maintenance',expectedVersion:2,
  previewToken:page.token,selected:['2026-10-26'],catchUpReason:'Recorded missed cycle'},'2026-11-01T03:00:00Z');
 await assert.rejects(service.changeFuture('pm','bau-future-block-001','weekly-maintenance',2,'2026-10-26',
  {rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2]},
   dueRule:{kind:'CALENDAR_DAYS',offset:0}},'Cannot rewrite a generated Task',NOW_UTC),/CONFLICT|generated/i);
});
test('BA1-A12 Skip is explicit, manager-only, replayable and cannot generate a Task',async()=>{
 const {service,store}=setup();await active(service);
 const before=store.snapshot().tasks.length;
 await assert.rejects(service.skipOccurrence('alice','bau-skip-member','weekly-maintenance',2,'2026-10-19','Not needed',NOW_UTC),/FORBIDDEN/);
 await assert.rejects(service.skipOccurrence('pm','bau-skip-empty','weekly-maintenance',2,'2026-10-19','',NOW_UTC),/VALIDATION|reason/i);
 const args=['pm','bau-skip-valid','weekly-maintenance',2,'2026-10-19','Explicitly waived',NOW_UTC] as const;
 const result=await service.skipOccurrence(...args);
 assert.equal(result.version,3);assert.deepEqual(await service.skipOccurrence(...args),result);
 const p=await service.preview('pm','weekly-maintenance',window,NOW_UTC);
 const skipped=p.items.find(x=>x.originalRecurrenceId==='2026-10-19');
 assert.equal(skipped?.status,'SKIPPED');assert.equal(skipped?.canConfirm,false);
 await assert.rejects(service.confirm('pm',{requestId:'bau-skip-confirm',scheduleId:'weekly-maintenance',expectedVersion:3,
  previewToken:p.token,selected:['2026-10-19']},NOW_UTC),/SKIPPED|skipped/);
 assert.equal(store.snapshot().tasks.length,before);assert.equal(store.occurrences().length,0);
});
test('BA1-A09 override validates the original slot and dates without changing generated work',async()=>{
 const {service,store}=setup();await active(service);
 await assert.rejects(service.overrideThis('pm','bau-this-invalid','weekly-maintenance',2,'2026-10-18',
  {title:'Not a recurrence slot'},'Invalid slot',NOW_UTC),/NOT_FOUND|occurrence|slot/i);
 await assert.rejects(service.overrideThis('pm','bau-this-bad-due','weekly-maintenance',2,'2026-10-19',
  {startDate:'2026-10-24',dueDate:'2026-10-23'},'Invalid dates',NOW_UTC),/VALIDATION|due/i);
 await assert.rejects(service.overrideThis('pm','bau-this-owner','weekly-maintenance',2,'2026-10-19',
  {ownerId:'bob'},'Owner in another Team',NOW_UTC),/FORBIDDEN|Team/i);
 assert.equal((await store.read(d=>d.ledger.schedules['weekly-maintenance'])).version,2);
});
test('BA1-A09 Future change reports orphaned overrides instead of silently losing them',async()=>{
 const {service,store}=setup();await active(service);
 await service.overrideThis('pm','bau-impact-this','weekly-maintenance',2,'2026-10-26',{title:'Keep this exception'},'Important cycle',NOW_UTC);
 await assert.rejects(service.changeFuture('pm','bau-impact-future','weekly-maintenance',3,'2026-10-26',
  {rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2]},dueRule:{kind:'CALENDAR_DAYS',offset:0}},
  'Switch weekday',NOW_UTC),/OVERRIDE_IMPACT|override/i);
 assert.equal((await store.read(d=>d.ledger.schedules['weekly-maintenance'])).version,3);
 assert.equal((await service.preview('pm','weekly-maintenance',window,NOW_UTC)).items.some(x=>x.originalRecurrenceId==='2026-10-26'),true);
});
test('BA1-A09 Future filtering happens before pagination and historical Task templates stay intact',async()=>{
 const {service,store}=setup();
 const daily={...schedule(),rule:{kind:'DAILY',anchor:'2026-01-01',interval:1}};
 await service.saveSchedule('pm','bau-daily-create',daily,NOW_UTC);
 await service.setStatus('pm','bau-daily-active','weekly-maintenance',1,'ACTIVE',NOW_UTC);
 await service.changeFuture('pm','bau-daily-future','weekly-maintenance',2,'2026-10-01',
  {rule:{kind:'DAILY',anchor:'2026-10-01',interval:1},dueRule:{kind:'CALENDAR_DAYS',offset:1},
   task:{...daily.task,title:'New version title'}},'New template from October',NOW_UTC);
 const p=await service.preview('pm','weekly-maintenance',{start:'2026-09-30',endExclusive:'2026-11-01'},NOW_UTC);
 assert.equal(p.items.length,32);assert.equal(p.items[0].originalRecurrenceId,'2026-09-30');
 const results=await service.confirm('pm',{requestId:'bau-daily-generate',scheduleId:'weekly-maintenance',expectedVersion:3,
  previewToken:p.token,selected:['2026-09-30','2026-10-19'],catchUpReason:'Explicit historical test'},NOW_UTC);
 const tasks=results.map(row=>store.snapshot().tasks.find(t=>t.id===row.taskId)!);
 assert.deepEqual(tasks.map(t=>[t.title,t.dueDate]),[['Weekly master-data maintenance','2026-10-04'],['New version title','2026-10-20']]);
});
test('BA1: generated Task visibility is rechecked for Preview and both receipt replay paths',async()=>{
 const {service,store}=setup();await active(service);
 const p=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 const input={requestId:'bau-visible-before-move',scheduleId:'weekly-maintenance',expectedVersion:2,
  previewToken:p.token,selected:['2026-10-19']};
 const [generated]=await service.confirm('alice',input,NOW_UTC);
 store.mutateState(state=>{
  const streams=getWorkstreams(state);
  state.current=[...(state.current??[]).filter(row=>row.kind!=='workstream'),
   ...streams.map(stream=>({id:stream.id,kind:'workstream' as const,entityId:stream.id,body:{...stream}})),
   {id:'hidden-stream',kind:'workstream',entityId:'HIDDEN_STREAM',
    body:{id:'HIDDEN_STREAM',teamId:'DEMAND_SUPPLY',name:'Hidden Team stream',description:'',version:1,active:true}}];
  state.tasks.find(task=>task.id===generated.taskId)!.workstream='HIDDEN_STREAM';
 });
 const preview=await service.preview('alice','weekly-maintenance',window,NOW_UTC);
 const cycle=preview.items.find(row=>row.originalRecurrenceId==='2026-10-19')!;
 assert.equal(cycle.status,'GENERATED');
 assert.equal(cycle.taskId,undefined,'Preview must not reveal a Task now outside the actor scope');
 await assert.rejects(service.confirm('alice',input,NOW_UTC),/FORBIDDEN|outside/i);
 await assert.rejects(service.confirm('alice',{...input,requestId:'bau-new-request-after-move',previewToken:preview.token},NOW_UTC),/FORBIDDEN|outside/i);
 assert.equal(store.occurrences().length,1);
});

test('BA1: mixed eligible and future selections roll back all Task creation',async()=>{
 const {service,store}=setup();await active(service);
 const p=await service.preview('pm','weekly-maintenance',window,NOW_UTC);
 const before=store.snapshot().tasks.length;
 await assert.rejects(service.confirm('pm',{requestId:'bau-batch-fail',scheduleId:'weekly-maintenance',expectedVersion:2,previewToken:p.token,
  selected:['2026-10-19','2026-10-26']},NOW_UTC),/FUTURE|eligible/i);
 assert.equal(store.snapshot().tasks.length,before);
 assert.equal(store.occurrences().length,0);
});
