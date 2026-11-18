import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryTaskReadRepository} from '../server/read-models/memory-task-read.ts';
import {PostgresTaskReadRepository} from '../server/read-models/postgres-task-read.ts';
import {Repository,type StateStore} from '../server/store.ts';
import {actorScope,type ActorScope} from '../src/domain/access.ts';
import {queryTasks,type TaskQuery} from '../src/domain/task-query.ts';
import type {State,WorkstreamDefinition} from '../src/domain/model.ts';
import {fixture,task,NOW} from './fixtures.ts';

const AT=new Date('2026-09-19T01:00:00.000Z');
const streams:WorkstreamDefinition[]=[
 {id:'WS_A',teamId:'TEAM_A',name:'A',description:'',version:1},
 {id:'WS_B',teamId:'TEAM_B',name:'B',description:'',version:1},
];
const base:TaskQuery={queue:'',search:'',team:'',workstream:'',owner:'',status:'',priority:'',project:'',workType:'',from:'',to:'',mine:false,limit:100,sort:'due'};

function state():State{
 const value=fixture();
 value.current=streams.map(row=>({id:`workstream:${row.id}`,kind:'workstream' as const,entityId:row.id,body:{...row}}));
 value.projects=[{id:'project-a',title:'Project A',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}];
 value.tasks=[
  task('a-overdue','alice',{title:'Alpha needle',workstream:'WS_A',projectId:'project-a',priority:'HIGH',dueDate:'2026-09-10',status:'BLOCKED',workType:'PROJECT'}),
  task('a-review','alice',{title:'Review',workstream:'WS_A',projectId:'project-a',priority:'URGENT',dueDate:'2026-09-19',status:'IN_REVIEW',workType:'PROJECT'}),
  task('b-hidden','bob',{title:'Hidden needle',workstream:'WS_B',dueDate:'2026-09-19',status:'IN_PROGRESS',workType:'BAU'}),
  task('a-undated','bob',{title:'Undated',workstream:'WS_A',dueDate:'',status:'IN_PROGRESS',workType:'ADHOC'}),
 ];
 value.current.push({id:'hierarchy:a-review',kind:'hierarchy',entityId:'a-review',body:{parentId:'a-overdue'}});
 value.access={
  workspaceRoles:[],
  teamMemberships:[{id:'tm-alice-a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],
  projectTeams:[{id:'pt-project-a-a',projectId:'project-a',teamId:'TEAM_A',version:1,createdAt:NOW}],
  cutover:{mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:'pm'}
 };
 return value;
}

test('memory Task read repository preserves every 1.3 filter, cursor, total and Team visibility',async()=>{
 const value=state(),alice=value.members.find(member=>member.id==='alice')!,scope=actorScope(value.access,alice);
 const repository=new MemoryTaskReadRepository(value,streams,AT);
 const cases:Partial<TaskQuery>[]=[
  {queue:'open'},{queue:'overdue'},{queue:'upcoming'},{queue:'review'},{queue:'attention'},
  {search:'needle'},{team:'TEAM_A'},{workstream:'WS_A'},{owner:'alice'},{status:'BLOCKED'},
  {priority:'URGENT'},{project:'project-a'},{workType:'PROJECT'},{from:'2026-09-19'},{to:'2026-09-19'},{mine:true}
 ];
 for(const partial of cases){
  const query={...base,...partial};
  assert.deepEqual(await repository.queryTasks(scope,query),queryTasks(value,streams,alice,query,AT,scope),JSON.stringify(partial));
 }
 const first=await repository.queryTasks(scope,{...base,limit:2});
 const second=await repository.queryTasks(scope,{...base,limit:2,cursor:first.nextCursor!});
 assert.equal(first.total,3);assert.equal(second.total,3);
 assert.deepEqual([...first.items,...second.items].map(row=>row.id),['a-overdue','a-review','a-undated']);
 assert.equal(first.items.some(row=>row.id==='b-hidden'),false);
 assert.equal(first.items.find(row=>row.id==='a-review')?.parentTaskId,'a-overdue');
});

test('PostgreSQL Task read is parameterized, Team-scoped and maps a bounded page without hidden totals',async()=>{
 const calls:Array<{text:string;params:unknown[]}>=[];
 const connection={query:async(text:string,params:unknown[])=>{
  calls.push({text,params});
  if(calls.length===1)return {rows:[{total:2,cursor_valid:true}]};
  return {rows:[
   {id:'safe-1',title:'Safe',description:'',workstream:'WS_A',projectId:null,ownerId:'alice',priority:'HIGH',plannedStartDate:null,dueDate:'2026-09-19',status:'IN_PROGRESS',requiresReview:false,workType:'BAU',estimatedHours:'2.5',version:3,createdBy:'alice',createdAt:new Date('2026-09-01T00:00:00Z'),updatedAt:new Date('2026-09-02T00:00:00Z'),parentTaskId:null,position:4,planHours:6,actualHours:4},
   {id:'safe-2',title:'Safe 2',description:'',workstream:'WS_A',projectId:'project-a',ownerId:'alice',priority:'NORMAL',plannedStartDate:'2026-09-18',dueDate:null,status:'NOT_STARTED',requiresReview:true,workType:'PROJECT',estimatedHours:null,version:1,createdBy:'alice',createdAt:new Date('2026-09-01T00:00:00Z'),updatedAt:new Date('2026-09-01T00:00:00Z'),parentTaskId:'safe-1',position:5,planHours:0,actualHours:0},
  ]};
 }};
 const scope:ActorScope={memberId:'alice',workspaceRole:'USER',teamRoles:new Map([['TEAM_A','TEAM_MEMBER']]),visibleTeamIds:new Set(['TEAM_A']),capabilities:new Set(['portfolio.read'])};
 const query={...base,search:"needle' OR true --",limit:2};
 const page=await new PostgresTaskReadRepository(connection,'workspace-a',AT).queryTasks(scope,query);
 assert.equal(calls.length,2);
 assert.ok(calls.every(call=>call.text.includes('pm_workspace.pm_tasks')));
 assert.ok(calls.every(call=>!call.text.includes(query.search)),'search text must stay out of SQL text');
 assert.ok(calls.some(call=>call.params.some(value=>Array.isArray(value)&&value.length===1&&value[0]==='TEAM_A')),'visible Team IDs must be bound as data');
 assert.deepEqual(page,{items:[
  {id:'safe-1',title:'Safe',description:'',workstream:'WS_A',projectId:'',ownerId:'alice',priority:'HIGH',plannedStartDate:'',dueDate:'2026-09-19',status:'IN_PROGRESS',requiresReview:false,workType:'BAU',estimatedHours:2.5,version:3,createdBy:'alice',createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-02T00:00:00.000Z',effort:{actual:4,plan:6}},
  {id:'safe-2',title:'Safe 2',description:'',workstream:'WS_A',projectId:'project-a',ownerId:'alice',priority:'NORMAL',plannedStartDate:'2026-09-18',dueDate:'',status:'NOT_STARTED',requiresReview:true,workType:'PROJECT',estimatedHours:null,version:1,createdBy:'alice',createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z',parentTaskId:'safe-1',effort:{actual:0,plan:0}},
 ],total:2,nextCursor:null});
});

test('Repository delegates Task reads to a database-native store without loading the aggregate',async()=>{
 const value=state(),alice=value.members.find(member=>member.id==='alice')!,scope=actorScope(value.access,alice),sentinel={items:[],total:7,nextCursor:null};
 let loaded=false,queried=false;
 const store:StateStore={
  load:async()=>{loaded=true;return value;},
  save:async()=>{},
  taskPage:async(receivedScope,receivedQuery)=>{queried=true;assert.equal(receivedScope.memberId,'alice');assert.equal(receivedQuery.limit,2);return sentinel;}
 };
 const result=await new Repository(store).taskPage(scope,{...base,limit:2},AT);
 assert.equal(queried,true);assert.equal(loaded,false);assert.deepEqual(result,sentinel);
});
