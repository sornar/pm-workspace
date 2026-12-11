import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesTaskQuery,normalizeTaskQuery,queryTasks,type TaskQuery} from '../src/domain/task-query.ts';
import type {State,WorkstreamDefinition} from '../src/domain/model.ts';
import {fixture,task} from './fixtures.ts';

const NOW=new Date('2026-09-19T01:00:00.000Z');
const streams:WorkstreamDefinition[]=[
 {id:'MASTER_DATA',teamId:'MASTER_ORDER_ALLOCATION',name:'Master Data',description:'',version:1},
 {id:'ORDERING',teamId:'DEMAND_SUPPLY',name:'Ordering',description:'',version:1},
 {id:'ALLOCATION',teamId:'MASTER_ORDER_ALLOCATION',name:'Allocation',description:'',version:1},
];
const base:TaskQuery={queue:'',search:'',team:'',workstream:'',owner:'',status:'',priority:'',project:'',workType:'',from:'',to:'',mine:false,limit:100,sort:'due'};

function queryState():State{
 const state=fixture();
 state.projects=[{id:'project-a',title:'Project A',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z'}];
 state.tasks=[
  task('alpha','alice',{title:'Alpha exact',description:'Primary delivery',workstream:'MASTER_DATA',projectId:'project-a',priority:'HIGH',plannedStartDate:'2026-09-01',dueDate:'2026-09-10',status:'BLOCKED',workType:'PROJECT'}),
  task('beta','bob',{title:'Beta delivery',description:'Contains Needle',workstream:'ORDERING',priority:'NORMAL',plannedStartDate:'2026-09-18',dueDate:'2026-09-19',status:'IN_REVIEW',workType:'BAU'}),
  task('gamma','alice',{title:'Gamma',description:'',workstream:'ALLOCATION',projectId:'project-a',priority:'URGENT',plannedStartDate:'2026-09-20',dueDate:'2026-09-24',status:'NOT_STARTED',workType:'ADHOC'}),
  task('done','alice',{title:'Done item',workstream:'MASTER_DATA',dueDate:'2026-09-01',status:'DONE'}),
  task('undated','bob',{title:'Undated',workstream:'ORDERING',dueDate:'',status:'IN_PROGRESS'}),
 ];
 state.current=[{id:'hierarchy:gamma',kind:'hierarchy',entityId:'gamma',body:{parentId:'alpha'}}];
 return state;
}

test('task query preserves current Task List filters and derived parentTaskId',()=>{
 const state=queryState(),alice=state.members.find(member=>member.id==='alice')!;
 const cases:Array<[Partial<TaskQuery>,string[]]>=[
  [{queue:'open'},['alpha','beta','gamma','undated']],
  [{queue:'overdue'},['alpha']],
  [{queue:'upcoming'},['beta','gamma']],
  [{queue:'review'},['beta']],
  [{queue:'attention'},['alpha','beta']],
  [{search:'needle'},['beta']],
  [{search:'ALPHA'},['alpha']],
  [{team:'DEMAND_SUPPLY'},['beta','undated']],
  [{workstream:'ALLOCATION'},['gamma']],
  [{owner:'alice'},['done','alpha','gamma']],
  [{status:'NOT_STARTED'},['gamma']],
  [{priority:'URGENT'},['gamma']],
  [{project:'project-a'},['alpha','gamma']],
  [{workType:'PROJECT'},['alpha']],
  [{from:'2026-09-19'},['beta','gamma']],
  [{to:'2026-09-19'},['done','alpha','beta']],
  [{mine:true},['done','alpha','gamma']],
 ];
 for(const [partial,want] of cases){
  const page=queryTasks(state,streams,alice,{...base,...partial},NOW);
  assert.deepEqual(page.items.map(row=>row.id),want,JSON.stringify(partial));
 }
 const gamma=queryTasks(state,streams,alice,{...base,workstream:'ALLOCATION'},NOW).items[0];
 assert.equal(gamma.parentTaskId,'alpha');
 assert.equal(matchesTaskQuery(state.tasks[0],streams,alice,{...base,limit:undefined,cursor:undefined,sort:undefined} as never,NOW),true);
});

test('undated queue intersects project, team, owner and other Task List filters',()=>{
 const state=queryState(),alice=state.members.find(member=>member.id==='alice')!;
 const inProject={projectId:'project-a',dueDate:''};
 state.tasks.push(
  task('open-undated','alice',{...inProject,workstream:'MASTER_DATA',status:'IN_PROGRESS',plannedStartDate:'2026-09-10'}),
  task('done-undated','alice',{...inProject,workstream:'MASTER_DATA',status:'DONE'}),
  task('cancelled-undated','alice',{...inProject,workstream:'MASTER_DATA',status:'CANCELLED'}),
  task('other-owner','bob',{...inProject,workstream:'MASTER_DATA',status:'NOT_STARTED'}),
  task('other-team','alice',{...inProject,workstream:'ORDERING',status:'BLOCKED'}),
 );
 const query=normalizeTaskQuery(new URLSearchParams({queue:'unscheduled',project:'project-a',team:'MASTER_ORDER_ALLOCATION',owner:'alice'}));
 const page=queryTasks(state,streams,alice,query,NOW);
 assert.deepEqual(page.items.map(row=>row.id),['open-undated']);
 assert.equal(page.total,1);
 assert.equal(queryTasks(state,streams,alice,{...query,from:'2026-09-01'},NOW).total,0);
});

test('task query paginates by due, keeps original state order for ties, and puts undated tasks last',()=>{
 const state=fixture(),actor=state.members[0];
 state.tasks=[
  task('tie-a','alice',{dueDate:'2026-09-20'}),
  task('tie-b','alice',{dueDate:'2026-09-20'}),
  task('early','alice',{dueDate:'2026-09-18'}),
  task('none-a','alice',{dueDate:''}),
  task('none-b','alice',{dueDate:''}),
 ];
 const first=queryTasks(state,streams,actor,{...base,limit:2},NOW);
 const second=queryTasks(state,streams,actor,{...base,limit:2,cursor:first.nextCursor!},NOW);
 const third=queryTasks(state,streams,actor,{...base,limit:2,cursor:second.nextCursor!},NOW);
 assert.deepEqual(first.items.map(row=>row.id),['early','tie-a']);
 assert.deepEqual(second.items.map(row=>row.id),['tie-b','none-a']);
 assert.deepEqual(third.items.map(row=>row.id),['none-b']);
 assert.equal(first.total,5);assert.equal(second.total,5);assert.equal(third.nextCursor,null);
 assert.equal(new Set([...first.items,...second.items,...third.items].map(row=>row.id)).size,5);
 assert.throws(()=>queryTasks(state,streams,actor,{...base,limit:2,cursor:'missing'},NOW),/VALIDATION/);
});

test('normalizeTaskQuery validates approved keys, values, duplicates and bounds',()=>{
 assert.deepEqual(normalizeTaskQuery(new URLSearchParams()),{...base,limit:50});
 const parsed=normalizeTaskQuery(new URLSearchParams('queue=overdue&search=Alpha&team=MASTER_ORDER_ALLOCATION&workstream=MASTER_DATA&owner=alice&status=BLOCKED&priority=HIGH&project=project-a&workType=PROJECT&from=2026-09-01&to=2026-09-30&mine=true&limit=100&sort=due'));
 assert.equal(parsed.queue,'overdue');assert.equal(parsed.mine,true);assert.equal(parsed.limit,100);assert.equal(parsed.sort,'due');
 for(const query of ['limit=101','limit=0','status=INVALID','priority=INVALID','workType=INVALID','queue=INVALID','mine=yes','sort=title','from=2026-02-30','unknown=private','mine=true&mine=false']){
  assert.throws(()=>normalizeTaskQuery(new URLSearchParams(query)),/VALIDATION/,query);
 }
});
