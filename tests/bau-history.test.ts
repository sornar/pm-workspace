import test from 'node:test';
import assert from 'node:assert/strict';
import {BauService,MemoryBauStore} from '../server/bau-service.ts';
import {fixture,NOW} from './fixtures.ts';

const now='2026-10-20T03:00:00Z',id='history-schedule',teamId='MASTER_ORDER_ALLOCATION';
function setup(){
 const state=fixture();state.access={workspaceRoles:[],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'},
  teamMemberships:['pm','alice'].map(memberId=>({id:memberId,memberId,teamId,role:memberId==='pm'?'TEAM_PM' as const:'TEAM_MEMBER' as const,
   active:true,version:1,source:'MANUAL' as const,createdAt:NOW,updatedAt:NOW}))};
 const store=new MemoryBauStore(state,'history-fixture');
 return {store,service:new BauService(store,'history-signature-secret-at-least-32bytes')};
}
async function create(service:BauService){
 await service.saveSchedule('pm','history-create-001',{id,teamId,ownerId:'alice',task:{title:'Versioned task',description:'Synthetic',
  workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
  rule:{kind:'WEEKLY',anchor:'2026-10-12',interval:1,weekdays:[1]},dueRule:{kind:'CALENDAR_DAYS',offset:4}},now);
 await service.setStatus('pm','history-activate-001',id,1,'ACTIVE',now);
 await service.overrideThis('pm','history-this-001',id,2,'2026-10-19',{startDate:'2026-10-20',dueDate:'2026-10-24'},'Retain special cycle',now);
 await service.skipOccurrence('pm','history-skip-001',id,3,'2026-10-26','Waived cycle',now);
 await service.changeFuture('pm','history-future-001',id,4,'2026-10-19',{
  rule:{kind:'WEEKLY',anchor:'2026-10-27',interval:1,weekdays:[2],count:1},
  overrideDecisions:{'2026-10-19':'RETAIN','2026-10-26':'CANCEL'}},'Reviewed exceptions',now);
}

test('BA1 history is immutable, bounded, newest first and scoped to current authorization',async()=>{
 const {service,store}=setup();await create(service);
 const page=await service.history('pm',id,{limit:2,offset:1},now);
 assert.equal(page.total,5);assert.equal(page.limit,2);assert.equal(page.offset,1);
 assert.deepEqual(page.items.map(row=>row.version),[4,3]);
 assert.equal(page.items[0].overrides.find(row=>row.originalRecurrenceId==='2026-10-26')?.skipped,true);
 assert.equal(page.items[1].overrides.some(row=>row.originalRecurrenceId==='2026-10-26'),false);
 assert.equal(page.items[0].capabilities.manage,false);assert.equal(page.items[0].capabilities.confirm,false);
 assert.equal((await service.detail('pm',id)).overrides.some(row=>row.originalRecurrenceId==='2026-10-26'),false);
 page.items[0].overrides[0].reason='Changed client copy';
 assert.notEqual((await service.history('pm',id,{limit:2,offset:1},now)).items[0].overrides[0].reason,'Changed client copy');
 await assert.rejects(service.history('bob',id,{},now),{code:'FORBIDDEN'});
 await assert.rejects(service.history('pm',id,{limit:101},now),{code:'VALIDATION'});
 store.mutateState(state=>{state.access!.teamMemberships.find(row=>row.memberId==='alice')!.teamId='DEMAND_SUPPLY';});
 const redacted=await service.history('pm',id,{},now);
 assert.ok(redacted.items.every(row=>row.definition===null&&row.ownerId===null));
 assert.doesNotMatch(JSON.stringify(redacted),/"alice"|googleSub|@gmail/);
 const session=service.forSession('pm','sub-pm');
 store.mutateState(state=>{state.members.find(member=>member.id==='pm')!.googleSub='rebound';});
 await assert.rejects(session.history('pm',id,{},now),{code:'FORBIDDEN'});
});

test('BA1 missing history capability is unavailable, never an invented empty history',async()=>{
 const {service,store}=setup();await create(service);
 const withoutHistory=new BauService({scope:store.scope,read:work=>store.read(work),transact:work=>store.transact(work)},'history-signature-secret-at-least-32bytes');
 await assert.rejects(withoutHistory.history('pm',id,{},now),{code:'DEPENDENCY_UNAVAILABLE'});
});
