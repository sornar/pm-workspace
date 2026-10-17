import test from 'node:test';
import assert from 'node:assert/strict';
import {searchWorkspace} from '../src/domain/search.ts';
import {fixture,member,task} from './fixtures.ts';

test('search ranks exact then prefix then title contains then secondary matches',()=>{
 const state=fixture();
 state.tasks.push(
  task('alpha-exact','alice',{title:'Alpha'}),
  task('alpha-prefix','alice',{title:'Alpha delivery'}),
  task('alpha-contains','alice',{title:'Review Alpha item'}),
  task('secondary','alice',{title:'Different title',description:'alpha in notes'})
 );
 const rows=searchWorkspace(state,state.members[0],'alpha',20).filter(r=>r.kind==='task');
 assert.deepEqual(rows.slice(0,4).map(r=>r.id),['alpha-exact','alpha-prefix','alpha-contains','secondary']);
});

test('member search excludes hidden planning and pending signup identities',()=>{
 const state=fixture();
 state.members.push({...member('pending-user'),name:'Private pending'});
 state.current=[
  {id:'registration:pending-user',kind:'registration',entityId:'pending-user',body:{status:'pending'}},
  {id:'planning:private-plan',kind:'planning',entityId:'private-plan',body:{id:'private-plan',document:{kind:'plan',id:'private-plan',version:1,status:'DRAFT',templateId:'',templateRevision:1,calendarVersion:1,projectId:'',teamId:'MASTER_ORDER_ALLOCATION',workstream:'MASTER_DATA',title:'Private launch',startDate:'2026-09-20',dueDate:'2026-09-30',ownerId:'bob',roleMembers:{},tasks:[],allocations:[],createdBy:'bob',createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z',decisionNote:''}}}
 ];
 const alice=state.members.find(m=>m.id==='alice')!;
 const rows=searchWorkspace(state,alice,'private',50);
 assert.equal(rows.some(r=>r.id==='private-plan'),false);
 assert.equal(rows.some(r=>r.id==='pending-user'),false);
 assert.ok(searchWorkspace(state,state.members[0],'private',50).some(r=>r.id==='private-plan'));
});

test('ENFORCED search uses ActorScope rather than legacy PM role for private planning and signup identities',()=>{
 const state=fixture(),legacyPm=member('legacy-pm','PM'),explicitAdmin=member('explicit-admin');state.members.push(legacyPm,explicitAdmin,{...member('pending-scope'),name:'Private scoped signup'});
 state.current=[
  {id:'workstream:MASTER_DATA',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:'MASTER_ORDER_ALLOCATION',name:'Master Data',description:'',version:1,active:true}},
  {id:'workstream:OTHER_WS',kind:'workstream',entityId:'OTHER_WS',body:{id:'OTHER_WS',teamId:'DATA_REPORT',name:'Other',description:'',version:1,active:true}},
  {id:'registration:pending-scope',kind:'registration',entityId:'pending-scope',body:{status:'pending'}},
  {id:'planning:private-scope-plan',kind:'planning',entityId:'private-scope-plan',body:{id:'private-scope-plan',document:{kind:'plan',id:'private-scope-plan',version:1,status:'DRAFT',templateId:'',templateRevision:1,calendarVersion:1,projectId:'',teamId:'DATA_REPORT',workstream:'OTHER_WS',title:'Private scoped launch',startDate:'2026-09-20',dueDate:'2026-09-30',ownerId:'bob',roleMembers:{},tasks:[],allocations:[],createdBy:'bob',createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z',decisionNote:''}}}
 ];
 state.access={workspaceRoles:[{id:'wr-admin',memberId:explicitAdmin.id,role:'WORKSPACE_ADMIN',version:1,createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z'}],teamMemberships:[
  {id:'tm-legacy',memberId:legacyPm.id,teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:true,version:1,createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z',source:'MANUAL'},
  {id:'tm-admin',memberId:explicitAdmin.id,teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_PM',active:true,version:1,createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z',source:'MANUAL'}
 ],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:'2026-09-19T00:00:00.000Z',updatedBy:explicitAdmin.id}};
 const legacyRows=searchWorkspace(state,legacyPm,'private',50);assert.equal(legacyRows.some(row=>row.id==='private-scope-plan'),false);assert.equal(legacyRows.some(row=>row.id==='pending-scope'),false);
 assert.equal(searchWorkspace(state,legacyPm,'explicit-admin',50).some(row=>row.id===explicitAdmin.id),false);
 const adminRows=searchWorkspace(state,explicitAdmin,'private',50);assert.equal(adminRows.some(row=>row.id==='private-scope-plan'),true);assert.equal(adminRows.some(row=>row.id==='pending-scope'),true);
 assert.equal(searchWorkspace(state,explicitAdmin,'explicit-admin',50).some(row=>row.id===explicitAdmin.id),true);
});

test('search emits authorized entity kinds with stable deep links and respects limit',()=>{
 const state=fixture();
 state.projects.push({id:'project-alpha',title:'Alpha project',description:'',ownerId:'pm',startDate:'2026-09-01',dueDate:'2026-09-30',archived:false,version:1,createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z'});
 state.current=[
  {id:'workstream:alpha-ws',kind:'workstream',entityId:'alpha-ws',body:{id:'alpha-ws',teamId:'MASTER_ORDER_ALLOCATION',name:'Alpha stream',description:'',version:1,active:true}},
  {id:'governance:alpha-gov',kind:'governance',entityId:'alpha-gov',body:{id:'alpha-gov',kind:'RISK',projectId:'project-alpha',title:'Alpha risk',ownerId:'pm',description:'',mitigation:'Watch',likelihood:1,impact:1,dueDate:'2026-09-30',status:'OPEN',version:1,createdBy:'pm',createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z',outcome:'PROPOSED',rationale:'',decidedBy:'',decidedAt:''}},
  {id:'planning:alpha-template',kind:'planning',entityId:'alpha-template',body:{id:'alpha-template',document:{kind:'template',id:'alpha-template',familyId:'alpha-template',version:1,revision:1,status:'PUBLISHED',title:'Alpha template',description:'',teamId:'MASTER_ORDER_ALLOCATION',workstream:'alpha-ws',roles:[],tasks:[],createdBy:'alice',createdAt:'2026-09-01T00:00:00.000Z',updatedAt:'2026-09-01T00:00:00.000Z',decisionNote:''}}}
 ];
 const rows=searchWorkspace(state,state.members[0],'alpha',50);
 for(const kind of ['project','workstream','governance','planning'] as const)assert.ok(rows.some(r=>r.kind===kind),kind);
 assert.equal(rows.find(r=>r.id==='project-alpha')?.href,'/tasks?project=project-alpha');
 assert.equal(rows.find(r=>r.id==='alpha-template')?.href,'/projects?section=templates&template=alpha-template');
 assert.equal(searchWorkspace(state,state.members[0],'alpha',2).length,2);
});

test('search trims and lowercases input and returns no results for blank query',()=>{
 const state=fixture();state.tasks.push(task('case-id','alice',{title:'Alpha Case'}));
 assert.equal(searchWorkspace(state,state.members[0],'  ALPHA  ',20).some(r=>r.id==='case-id'),true);
 assert.deepEqual(searchWorkspace(state,state.members[0],'   ',20),[]);
});
