import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {MemoryActionReadRepository} from '../server/read-models/memory-actions.ts';
import {MemorySearchReadRepository} from '../server/read-models/memory-search.ts';
import {MemoryOutcomeReadRepository} from '../server/read-models/memory-outcomes.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {actionCenter} from '../src/domain/action-center.ts';
import {searchWorkspace} from '../src/domain/search.ts';
import {outcomePortfolio} from '../src/domain/outcome-view.ts';
import {actorScope} from '../src/domain/access.ts';
import {fixture,task,NOW} from './fixtures.ts';
import type {KpiRow} from '../server/kpi-store.ts';

const kpis:KpiRow[]=[{id:1,name:'Service',team:'Master',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:'MASTER_DATA',target:98,actual:97,unit:'%',rating_grade:3}];

function scoped(){
 const state=fixture();
 state.current=[
  {id:'workstream:MASTER_DATA',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:'MASTER_ORDER_ALLOCATION',name:'Master Data',description:'',version:1,active:true}},
  {id:'workstream:OTHER_WS',kind:'workstream',entityId:'OTHER_WS',body:{id:'OTHER_WS',teamId:'DATA_REPORT',name:'Other',description:'',version:1,active:true}}
 ];
 state.tasks=[task('visible','alice',{title:'Visible task',workstream:'MASTER_DATA',status:'BLOCKED'}),task('hidden','bob',{title:'Hidden task',workstream:'OTHER_WS'})];
 state.outcomeLinks=[{id:'link-visible',kpiId:1,targetKind:'task',targetId:'visible',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}];
 state.access={workspaceRoles:[],teamMemberships:[{id:'tm',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'}],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 return state;
}

test('memory Action repository is exact domain parity under ActorScope',async()=>{
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={category:'task' as const,limit:20};
 assert.deepEqual(await new MemoryActionReadRepository(state,new Date(NOW)).queryActions(scope,query),actionCenter(state,actor,NOW,query,scope));
});

test('memory Search repository is exact domain parity and keeps hidden Team rows out',async()=>{
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={q:'task',limit:20};
 const actual=await new MemorySearchReadRepository(state,kpis).search(scope,query);
 assert.deepEqual(actual,{items:searchWorkspace(state,actor,query.q,query.limit,kpis,scope)});
 assert.equal(actual.items.some(row=>row.id==='hidden'),false);
});

test('memory Outcome repository is exact domain parity and applies two-sided visibility',async()=>{
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={limit:20};
 assert.deepEqual(await new MemoryOutcomeReadRepository(state,kpis,new Date(NOW)).queryOutcomes(scope,query),outcomePortfolio(state,actor,kpis,query,new Date(NOW),scope));
});

test('postgres Search repository uses parameterized Team scope and preserves memory parity',async()=>{
 const module=await import('../server/read-models/postgres-search.ts').catch(()=>null);
 assert.ok(module?.PostgresSearchReadRepository,'PostgresSearchReadRepository must exist');
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={q:'task',limit:20};
 const workstreams=(state.current??[]).filter(row=>row.kind==='workstream').map(row=>row.body);
 const calls:Array<{text:string;params?:unknown[]}>=[];
 const db={query:async(text:string,params?:unknown[])=>{
  calls.push({text,params});
  return {rows:[{projection:{mode:'ENFORCED',members:state.members,projects:state.projects,tasks:state.tasks,workstreams,governance:[],registrations:[],planning:[],memberships:state.access?.teamMemberships??[],projectTeams:state.access?.projectTeams??[]}}]};
 }};
 const actual=await new module.PostgresSearchReadRepository(db,'workspace',kpis).search(scope,query);
 assert.deepEqual(actual,await new MemorySearchReadRepository(state,kpis).search(scope,query));
 assert.equal(calls.length,1);
 assert.match(calls[0].text,/pm_team_memberships/);
 assert.match(calls[0].text,/pm_workspace_roles/);
 assert.match(calls[0].text,/pm_project_teams/);
 assert.match(calls[0].text,/pm_workstreams/);
 assert.deepEqual(calls[0].params?.slice(0,3),['workspace',['MASTER_ORDER_ALLOCATION'],'alice']);
 assert.equal(calls[0].text.includes('alice'),false);
});

test('postgres Outcome repository scopes targets before composition and preserves memory parity',async()=>{
 const module=await import('../server/read-models/postgres-outcomes.ts').catch(()=>null);
 assert.ok(module?.PostgresOutcomeReadRepository,'PostgresOutcomeReadRepository must exist');
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={limit:20};
 const workstreams=(state.current??[]).filter(row=>row.kind==='workstream').map(row=>row.body);
 const calls:Array<{text:string;params?:unknown[]}>=[];
 const db={query:async(text:string,params?:unknown[])=>{
  calls.push({text,params});
  return {rows:[{projection:{mode:'ENFORCED',members:[actor],projects:state.projects,tasks:state.tasks,workstreams,outcomeLinks:state.outcomeLinks??[],projectTeams:state.access?.projectTeams??[]}}]};
 }};
 const actual=await new module.PostgresOutcomeReadRepository(db,'workspace',kpis,new Date(NOW)).queryOutcomes(scope,query);
 assert.deepEqual(actual,await new MemoryOutcomeReadRepository(state,kpis,new Date(NOW)).queryOutcomes(scope,query));
 assert.equal(calls.length,1);
 assert.match(calls[0].text,/pm_outcome_links/);
 assert.match(calls[0].text,/pm_project_teams/);
 assert.match(calls[0].text,/pm_workstreams/);
 assert.deepEqual(calls[0].params?.slice(0,3),['workspace',['MASTER_ORDER_ALLOCATION'],'alice']);
 assert.equal(calls[0].text.includes('alice'),false);
});

test('postgres Action repository scopes operational rows before composition and preserves memory parity',async()=>{
 const module=await import('../server/read-models/postgres-actions.ts').catch(()=>null);
 assert.ok(module?.PostgresActionReadRepository,'PostgresActionReadRepository must exist');
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor),query={category:'task' as const,limit:20};
 const workstreams=(state.current??[]).filter(row=>row.kind==='workstream').map(row=>row.body);
 const calls:Array<{text:string;params?:unknown[]}>=[];
 const db={query:async(text:string,params?:unknown[])=>{
  calls.push({text,params});
  return {rows:[{projection:{mode:'ENFORCED',members:state.members,tasks:state.tasks,workstreams,schedules:[],governance:[],registrations:[],fte:state.fte,memberships:state.access?.teamMemberships??[],projectTeams:state.access?.projectTeams??[]}}]};
 }};
 const actual=await new module.PostgresActionReadRepository(db,'workspace',new Date(NOW)).queryActions(scope,query);
 assert.deepEqual(actual,await new MemoryActionReadRepository(state,new Date(NOW)).queryActions(scope,query));
 assert.equal(calls.length,1);
 assert.match(calls[0].text,/pm_schedule_documents/);
 assert.match(calls[0].text,/pm_fte_capacity_requests/);
 assert.match(calls[0].text,/pm_team_memberships/);
 assert.match(calls[0].text,/pm_workspace_roles/);
 assert.match(calls[0].text,/pm_workstreams/);
 assert.deepEqual(calls[0].params?.slice(0,3),['workspace',['MASTER_ORDER_ALLOCATION'],'alice']);
 assert.equal(calls[0].text.includes('alice'),false);
});

test('memory Portfolio repository aggregates only visible Team detail and task-linked FTE',async()=>{
 const module=await import('../server/read-models/memory-portfolio.ts').catch(()=>null);
 assert.ok(module?.MemoryPortfolioReadRepository,'MemoryPortfolioReadRepository must exist');
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor);
 state.fte.planAllocations.push(
  {id:'p-visible',memberId:'alice',weekStart:'2026-09-08',workType:'BAU',taskId:'visible',plannedHours:5,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW},
  {id:'p-hidden',memberId:'bob',weekStart:'2026-09-08',workType:'BAU',taskId:'hidden',plannedHours:7,version:1,createdBy:'bob',createdAt:NOW,updatedAt:NOW}
 );
 state.fte.actualEntries.push(
  {id:'a-visible',memberId:'alice',workDate:'2026-09-12',workType:'BAU',taskId:'visible',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:3,note:'',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW},
  {id:'a-hidden',memberId:'bob',workDate:'2026-09-12',workType:'BAU',taskId:'hidden',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:9,note:'',version:1,createdBy:'bob',createdAt:NOW,updatedAt:NOW}
 );
 const page=await new module.MemoryPortfolioReadRepository(state,kpis,new Date(NOW)).queryPortfolio(scope,{});
 assert.deepEqual(page.items,[{
  teamId:'MASTER_ORDER_ALLOCATION',
  outcomes:{kpis:1,linkedProjects:0,linkedTasks:1,openTasks:1,blockedTasks:1,overdueTasks:0},
  projects:{active:0,overdue:0},
  tasks:{open:1,blocked:1,inReview:0,overdue:0},
  fte:{plannedHours:5,actualHours:3},
  automation:{escalations:0}
 }]);
});

test('postgres Portfolio repository uses scoped operational projections and preserves memory parity',async()=>{
 const module=await import('../server/read-models/postgres-portfolio.ts').catch(()=>null);
 assert.ok(module?.PostgresPortfolioReadRepository,'PostgresPortfolioReadRepository must exist');
 const state=scoped(),actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor);
 state.fte.planAllocations.push({id:'p-visible',memberId:'alice',weekStart:'2026-09-08',workType:'BAU',taskId:'visible',plannedHours:5,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 state.fte.actualEntries.push({id:'a-visible',memberId:'alice',workDate:'2026-09-12',workType:'BAU',taskId:'visible',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:3,note:'',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 const workstreams=(state.current??[]).filter(row=>row.kind==='workstream').map(row=>row.body),calls:Array<{text:string;params?:unknown[]}>=[];
 const db={query:async(text:string,params?:unknown[])=>{
  calls.push({text,params});
  return {rows:[{projection:{mode:'ENFORCED',members:[actor],projects:state.projects,tasks:state.tasks,workstreams,outcomeLinks:state.outcomeLinks??[],projectTeams:state.access?.projectTeams??[],fte:{planAllocations:state.fte.planAllocations,actualEntries:state.fte.actualEntries},automation:{occurrences:[],notifications:[]}}}]};
 }};
 const actual=await new module.PostgresPortfolioReadRepository(db,'workspace',kpis,new Date(NOW)).queryPortfolio(scope,{});
 assert.deepEqual(actual,await new (await import('../server/read-models/memory-portfolio.ts')).MemoryPortfolioReadRepository(state,kpis,new Date(NOW)).queryPortfolio(scope,{}));
 assert.equal(calls.length,1);
 assert.match(calls[0].text,/pm_fte_plan_allocations/);
 assert.match(calls[0].text,/pm_notifications/);
 assert.match(calls[0].text,/pm_workstreams/);
 assert.deepEqual(calls[0].params?.slice(0,3),['workspace',['MASTER_ORDER_ALLOCATION'],'alice']);
 assert.equal(calls[0].text.includes('alice'),false);
});

test('PostgresStateStore exposes database-native operational read delegates',async()=>{
 const store=new PostgresStateStore('postgresql://user:pass@db.example.supabase.co:5432/postgres','workspace') as any;
 try{
  for(const method of ['overviewPage','taskDetailPage','actionPage','searchPage','outcomePage','portfolioPage'])assert.equal(typeof store[method],'function',method);
 }finally{await store.close();}
});

test('PostgresStateStore scoped reads never borrow another request writer transaction',async()=>{
 const store=new PostgresStateStore('postgresql://user:pass@db.example.supabase.co:5432/postgres','workspace') as any;let writerQueries=0,readerQueries=0,released=0;let releaseError:unknown;
 store.active={query:async()=>{writerQueries++;throw Error('scoped read leaked into writer transaction');}};
 const client=Object.assign(new EventEmitter(),{query:async(text:string)=>{readerQueries++;if(text.startsWith('begin')||text==='commit'||text==='rollback')return {rows:[],command:text.startsWith('begin')?'BEGIN':text.toUpperCase()};if(text.includes('pm_storage'))return {rows:[{ready:1}],rowCount:1};if(text.includes('pm_members'))return {rows:[{id:'alice',name:'Alice',email:'alice@example.com',googleSub:'sub-alice',role:'MEMBER',active:true,version:1,createdAt:NOW,defaultWeeklyCapacityHours:null}]};if(text.includes('pm_workstreams'))return {rows:[]};if(text.includes('pm_workspace_roles'))return {rows:[]};if(text.includes('pm_team_memberships'))return {rows:[]};if(text.includes('pm_access_cutover'))return {rows:[]};throw Error('unexpected SQL '+text);},release:(error?:Error)=>{released++;releaseError=error;}});
 const originalPool=store.pool;store.pool={connect:async()=>client,end:async()=>{}};
 try{const page=await store.bootstrapPage('alice');assert.equal(page.actor.id,'alice');assert.equal(writerQueries,0);assert.ok(readerQueries>=6);assert.equal(released,1);assert.equal(releaseError,undefined);}
 finally{store.pool=originalPool;store.active=null;await originalPool.end();}
});
