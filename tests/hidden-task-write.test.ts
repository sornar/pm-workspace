import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {actorScope,canReadTask} from '../src/domain/access.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {DomainError} from '../src/domain/validation.ts';
import type {Command,State} from '../src/domain/model.ts';
import {envelope,fixture,member,NOW,task} from './fixtures.ts';

const TEAM_A='MASTER_ORDER_ALLOCATION',TEAM_B='DATA_REPORT',WEEK='2026-09-14';
const membership=(id:string,memberId:string,teamId:string,role:'TEAM_MEMBER'|'TEAM_PM'='TEAM_MEMBER')=>({
 id,memberId,teamId,role,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL' as const
});
function scoped():State {
 const s=fixture();
 s.members.push(member('lead'));
 s.tasks=[
  task('visible','alice',{estimatedHours:2,status:'IN_PROGRESS'}),
  task('hidden','alice',{estimatedHours:2,status:'IN_PROGRESS',workstream:'WS_B'}),
  task('visible-peer','alice',{estimatedHours:2,status:'IN_PROGRESS'}),
  task('hidden-peer','bob',{estimatedHours:2,status:'IN_PROGRESS',workstream:'WS_B'}),
  task('lead-hidden','lead',{estimatedHours:2,status:'IN_PROGRESS',workstream:'WS_B'})
 ];
 s.current=[
  {id:'workstream:MASTER_DATA',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:TEAM_A,name:'A',description:'',version:1}},
  {id:'workstream:WS_B',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:TEAM_B,name:'B',description:'',version:1}}
 ];
 s.access={
  workspaceRoles:[{id:'role-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[membership('alice-a','alice',TEAM_A),membership('bob-a','bob',TEAM_A),membership('lead-a','lead',TEAM_A,'TEAM_PM')],
  projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}
 };
 s.fte.supporters.push({taskId:'hidden',memberId:'bob',active:true,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 return s;
}
function run(s:State,actor:string,command:Command,id=crypto.randomUUID()) {
 return applyCommand(s,actor,envelope(command,id),NOW,undefined,{validatedKpiIds:new Set([101])});
}
function denied(s:State,actor:string,command:Command,code='FORBIDDEN') {
 const before=structuredClone(s);
 assert.throws(()=>run(s,actor,command),(error:unknown)=>error instanceof DomainError&&error.code===code);
 assert.deepEqual(s,before,'a rejected command must not mutate its input');
}
function addTeam(s:State,actor='alice') {s.access!.teamMemberships.push(membership(actor+'-b',actor,TEAM_B));}
function actual(memberId:string,taskId:string,id?:string):Command {
 return {type:'SAVE_FTE_ACTUAL',...(id?{id}:{}),expectedVersion:id?1:null,memberId,workDate:'2026-09-12',workType:taskId?'BAU':'ADHOC',taskId,entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:'Synthetic work'};
}
function existingActual(s:State,memberId:string,taskId:string) {
 s.fte.actualEntries.push({id:'actual-1',memberId,workDate:'2026-09-12',workType:taskId?'BAU':'ADHOC',taskId,entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,actualHours:1,note:'Synthetic work',version:1,createdBy:memberId,createdAt:NOW,updatedAt:NOW});
}
function activeLink(s:State,peer:string,active=true) {
 s.links.push({id:'link-'+peer,sourceId:'visible',targetId:peer,active,createdAt:NOW});
}

test('new task edits and subtask creation require visibility even for an owner',()=>{
 const commands:Command[]=[
  {type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}},
  {type:'ADD_UPDATE',id:'hidden',kind:'PROGRESS',message:'Progress'},
  {type:'TRANSITION_TASK',id:'hidden',version:1,status:'BLOCKED'},
  {type:'SET_LINKS',id:'hidden',version:1,expectedTaskIds:[],taskIds:['visible']},
  {type:'CREATE_SUBTASK',parentId:'hidden',parentVersion:1,fields:{title:'Child',workstream:'WS_B',workType:'BAU',estimatedHours:1}}
 ];
 for(const command of commands)denied(scoped(),'alice',command);
 denied(scoped(),'lead',{type:'UPDATE_TASK',id:'lead-hidden',version:1,patch:{title:'Changed'}});
 const visible=run(scoped(),'alice',{type:'UPDATE_TASK',id:'visible',version:1,patch:{title:'Changed'}});
 assert.equal(visible.state.tasks.find(row=>row.id==='visible')?.title,'Changed');
 const restored=scoped();addTeam(restored);
 assert.equal(run(restored,'alice',commands[0]).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
 const compat=scoped();compat.access!.cutover!.mode='COMPATIBILITY';
 assert.equal(run(compat,'alice',commands[0]).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
 assert.equal(run(scoped(),'pm',commands[0]).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
});

test('task outcome links and unlinks require task visibility but preserve committed replay',()=>{
 const link:Command={type:'LINK_OUTCOME',targetKind:'task',targetId:'hidden',kpiId:101};
 denied(scoped(),'alice',link);
 const existing=scoped();existing.outcomeLinks=[{id:'out-1',kpiId:101,targetKind:'task',targetId:'hidden',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW}];
 denied(existing,'alice',{type:'UNLINK_OUTCOME',id:'out-1',version:1});
 const visible=scoped();addTeam(visible);
 const committed=run(visible,'alice',link,'same-outcome-request');
 committed.state.access!.teamMemberships=committed.state.access!.teamMemberships.filter(row=>row.id!=='alice-b');
 const replay=run(committed.state,'alice',link,'same-outcome-request');
 assert.deepEqual(replay.result,committed.result);
 assert.equal(replay.state.outcomeLinks?.length,1);
});

test('visible link edits preserve hidden active and inactive peers and compare visible baselines',()=>{
 const s=scoped();activeLink(s,'hidden');activeLink(s,'hidden-peer',false);
 const changed=run(s,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['visible-peer']});
 assert.equal(changed.state.links.find(row=>row.id==='link-hidden')?.active,true);
 assert.equal(changed.state.links.find(row=>row.id==='link-hidden-peer')?.active,false);
 assert.ok(changed.state.links.some(row=>row.active&&[row.sourceId,row.targetId].includes('visible-peer')));
 assert.equal(publicData(changed.state,false,undefined,'alice').links.some(row=>row.id==='link-hidden'),false);
 denied(scoped(),'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['hidden']},'CONFLICT');
 denied(scoped(),'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['missing']},'CONFLICT');
 denied(s,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:['hidden'],taskIds:[]},'CONFLICT');
 const stale=scoped();activeLink(stale,'visible-peer');
 denied(stale,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:[]},'CONFLICT');
 const admin=scoped();activeLink(admin,'hidden');
 assert.equal(run(admin,'pm',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:['hidden'],taskIds:[]}).state.links[0].active,false);
 const compat=scoped();compat.access!.cutover!.mode='COMPATIBILITY';activeLink(compat,'hidden');
 assert.equal(run(compat,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:['hidden'],taskIds:[]}).state.links[0].active,false);
});

test('link baselines handle scope gain, old clients, inactive links and the submitted-list limit',()=>{
 const oldClient=scoped();activeLink(oldClient,'hidden');activeLink(oldClient,'visible-peer',false);
 const updated=run(oldClient,'alice',{type:'SET_LINKS',id:'visible',version:1,taskIds:['visible-peer','visible-peer']});
 assert.equal(updated.state.links.find(row=>row.id==='link-hidden')?.active,true);
 assert.equal(updated.state.links.filter(row=>[row.sourceId,row.targetId].includes('visible-peer')).length,1);
 assert.equal(updated.state.links.find(row=>row.id==='link-visible-peer')?.active,true);
 const gained=scoped();activeLink(gained,'hidden');addTeam(gained);
 denied(gained,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:[]},'CONFLICT');
 const many=scoped();activeLink(many,'hidden');
 const peers=Array.from({length:31},(_,i)=>'new-peer-'+i);
 for(const id of peers)many.tasks.push(task(id,'alice',{estimatedHours:1}));
 denied(many,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:peers},'VALIDATION');
 const thirty=run(many,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:peers.slice(0,30)});
 assert.equal(thirty.state.links.find(row=>row.id==='link-hidden')?.active,true);
 assert.equal(thirty.state.links.filter(row=>row.active).length,31);
 const compat=scoped();compat.access!.cutover!.mode='COMPATIBILITY';
 denied(compat,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['missing']},'NOT_FOUND');
 denied(scoped(),'pm',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['missing']},'NOT_FOUND');
});

test('a committed link request replays without applying it twice after a peer becomes hidden',()=>{
 const s=scoped();addTeam(s);
 const command:Command={type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['hidden']};
 const committed=run(s,'alice',command,'same-link-request');
 committed.state.access!.teamMemberships=committed.state.access!.teamMemberships.filter(row=>row.id!=='alice-b');
 const replay=run(committed.state,'alice',command,'same-link-request');
 assert.deepEqual(replay.result,committed.result);
 assert.equal(replay.state.links.filter(row=>row.active).length,1);
 assert.equal(replay.state.activity.filter(row=>row.requestId==='same-link-request').length,1);
});

test('owner task supporters, plans and due requests require visible tasks',()=>{
 denied(scoped(),'alice',{type:'SET_TASK_SUPPORTERS',taskId:'hidden',expectedMemberIds:['bob'],memberIds:[]});
 denied(scoped(),'alice',{type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:WEEK,workType:'BAU',taskId:'hidden',plannedHours:2});
 const plan=scoped();
 plan.fte.planAllocations.push({id:'plan-1',memberId:'alice',weekStart:WEEK,workType:'BAU',taskId:'hidden',plannedHours:2,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 denied(plan,'alice',{type:'DELETE_FTE_PLAN',id:'plan-1',version:1});
 denied(plan,'alice',{type:'REQUEST_FTE_PLAN_ADJUSTMENT',allocationId:'plan-1',allocationVersion:1,requestedHours:3,reason:'More time'});
 const decision=scoped();
 decision.fte.planAllocations.push({id:'bob-plan',memberId:'bob',weekStart:WEEK,workType:'BAU',taskId:'hidden',plannedHours:2,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 decision.fte.planRequests.push({id:'bob-request',allocationId:'bob-plan',memberId:'bob',taskId:'hidden',weekStart:WEEK,currentHours:2,requestedHours:3,reason:'More time',status:'REQUESTED',requestedBy:'bob',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 denied(decision,'alice',{type:'DECIDE_FTE_PLAN_ADJUSTMENT',id:'bob-request',version:1,approved:true,decisionNote:''});
 denied(scoped(),'alice',{type:'REQUEST_TASK_DUE_CHANGE',taskId:'hidden',taskVersion:1,toDueDate:'2026-09-25',reasonCategory:'OTHER',reasonDetail:'Synthetic reason'});
 assert.ok(run(scoped(),'alice',{type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:WEEK,workType:'BAU',taskId:'visible',plannedHours:2}).result.id);
 assert.ok(run(scoped(),'lead',{type:'SET_TASK_SUPPORTERS',taskId:'visible',expectedMemberIds:[],memberIds:['bob']}).result.id);
 const restored=structuredClone(decision);addTeam(restored);
 assert.equal(run(restored,'alice',{type:'DECIDE_FTE_PLAN_ADJUSTMENT',id:'bob-request',version:1,approved:true,decisionNote:''}).state.fte.planAllocations[0].plannedHours,3);
});

test('personal Actual checks both old and new Task for owner and supporter',()=>{
 for(const actor of ['alice','bob']){
  denied(scoped(),actor,actual(actor,'hidden'));
  for(const destination of ['hidden','visible','']){
   const s=scoped();existingActual(s,actor,'hidden');
   denied(s,actor,actual(actor,destination,'actual-1'));
   denied(s,actor,{type:'DELETE_FTE_ACTUAL',id:'actual-1',version:1});
  }
 }
 for(const from of ['visible','']){
  const s=scoped();existingActual(s,'alice',from);
  denied(s,'alice',actual('alice','hidden','actual-1'));
 }
 const restored=scoped();addTeam(restored);
 assert.ok(run(restored,'alice',actual('alice','hidden')).result.id);
 assert.ok(run(scoped(),'alice',actual('alice','visible')).result.id);
 assert.ok(run(scoped(),'alice',actual('alice','')).result.id);
 const admin=scoped();assert.ok(run(admin,'pm',actual('alice','hidden')).result.id);
 const compat=scoped();compat.access!.cutover!.mode='COMPATIBILITY';assert.ok(run(compat,'bob',actual('bob','hidden')).result.id);
});

function approvedPlan() {
 let s=fixture();s.members.forEach(row=>row.defaultWeeklyCapacityHours=40);
 const asPm=(state:State,command:Command)=>run(state,'pm',command);
 let r=asPm(s,{type:'CREATE_PROJECT_PLAN',title:'Rollups',startDate:'2026-09-14',ownerId:'pm',teamId:TEAM_A,workstream:'MASTER_DATA'});
 let plan=planningData(r.state,'pm',true).plans[0];
 const base={description:'',role:'Owner',offsetDays:0,durationDays:1,priority:'NORMAL' as const,requiresReview:true,workstream:'MASTER_DATA',startDate:'2026-09-14',dueDate:'2026-09-14'};
 r=asPm(r.state,{type:'SAVE_PROJECT_PLAN',id:plan.id,version:plan.version,fields:{title:plan.title,startDate:plan.startDate,dueDate:plan.dueDate,ownerId:plan.ownerId,roleMembers:plan.roleMembers,tasks:[{...base,id:'root',parentId:'',title:'Root',estimatedHours:8},{...base,id:'branch',parentId:'root',title:'Branch',estimatedHours:8},{...base,id:'leaf',parentId:'branch',title:'Leaf',estimatedHours:8}],allocations:[{taskId:'leaf',memberId:'pm',weekStart:WEEK,hours:8}]}});
 plan=planningData(r.state,'pm',true).plans[0];
 r=asPm(r.state,{type:'SUBMIT_PROJECT_PLAN',id:plan.id,version:plan.version});
 plan=planningData(r.state,'pm',true).plans[0];
 r=asPm(r.state,{type:'DECIDE_PROJECT_PLAN',id:plan.id,version:plan.version,approved:true,reason:''});
 plan=planningData(r.state,'pm',true).plans[0];s=r.state;
 const ids=plan.generatedTaskIds!;
 const root=s.tasks.find(row=>row.id===ids.root)!,branch=s.tasks.find(row=>row.id===ids.branch)!,leaf=s.tasks.find(row=>row.id===ids.leaf)!;
 root.ownerId='alice';root.workstream='WS_B';root.status='IN_REVIEW';
 branch.ownerId='alice';leaf.ownerId='alice';
 s.fte.supporters.push({taskId:leaf.id,memberId:'pm',active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW});
 s.current!.push({id:'workstream:WS_B',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:TEAM_B,name:'B',description:'',version:1}});
 s.access={workspaceRoles:[{id:'role-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[membership('alice-a','alice',TEAM_A)],projectTeams:[{id:'project-a',projectId:root.projectId,teamId:TEAM_A,version:1,createdAt:NOW},{id:'project-b',projectId:root.projectId,teamId:TEAM_B,version:1,createdAt:NOW}],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 validateState(s);
 const actor=s.members.find(row=>row.id==='alice')!,scope=actorScope(s.access,actor);
 assert.equal(canReadTask(s,scope,root),false);assert.equal(canReadTask(s,scope,branch),true);assert.equal(canReadTask(s,scope,leaf),true);
 return {s,ids};
}

test('rollup rejects a visible child edit or subtask when an affected managed ancestor is hidden',()=>{
 const {s,ids}=approvedPlan();
 denied(s,'alice',{type:'UPDATE_TASK',id:ids.leaf,version:1,patch:{estimatedHours:12}});
 denied(s,'alice',{type:'CREATE_SUBTASK',parentId:ids.branch,parentVersion:1,fields:{title:'Sibling',workstream:'MASTER_DATA',workType:'PROJECT',estimatedHours:4}});
 const unchanged=run(s,'alice',{type:'UPDATE_TASK',id:ids.leaf,version:1,patch:{estimatedHours:8}});
 assert.equal(unchanged.state.tasks.find(row=>row.id===ids.root)?.version,1);
 const restored=structuredClone(s);addTeam(restored);
 const changed=run(restored,'alice',{type:'UPDATE_TASK',id:ids.leaf,version:1,patch:{estimatedHours:12}});
 const root=changed.state.tasks.find(row=>row.id===ids.root)!;
 assert.equal(root.estimatedHours,12);assert.equal(root.status,'IN_PROGRESS');assert.equal(root.version,2);
 validateState(changed.state);
 const otherOwner=structuredClone(s);otherOwner.tasks.find(row=>row.id===ids.root)!.ownerId='bob';validateState(otherOwner);
 denied(otherOwner,'alice',{type:'UPDATE_TASK',id:ids.leaf,version:1,patch:{estimatedHours:12}});
});

function unresolvedTeam(value:unknown):State {
 const s=scoped(),row=s.current!.find(item=>item.kind==='workstream'&&item.entityId==='WS_B')!;
 if(value===undefined)delete row.body.teamId;else row.body.teamId=value;
 validateState(s);
 return s;
}

test('a missing, blank or non-string current Team cannot authorize a new task edit',()=>{
 for(const value of [undefined,null,'','  ',17]){
  const s=unresolvedTeam(value),scope=actorScope(s.access,s.members.find(row=>row.id==='alice')!);
  assert.equal(canReadTask(s,scope,s.tasks.find(row=>row.id==='hidden')!),true,'existing reads retain legacy normalization');
  denied(s,'alice',{type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}});
 }
 const missing=scoped();missing.current=missing.current!.filter(row=>row.entityId!=='WS_B');
 denied(missing,'alice',{type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}});
});

test('an unresolved current Team blocks task outcomes, schedules, supporters and plans',()=>{
 const commands:Command[]=[
  {type:'LINK_OUTCOME',targetKind:'task',targetId:'hidden',kpiId:101},
  {type:'REQUEST_TASK_DUE_CHANGE',taskId:'hidden',taskVersion:1,toDueDate:'2026-09-25',reasonCategory:'OTHER',reasonDetail:'Synthetic reason'},
  {type:'SET_TASK_SUPPORTERS',taskId:'hidden',expectedMemberIds:['bob'],memberIds:[]},
  {type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:WEEK,workType:'BAU',taskId:'hidden',plannedHours:2}
 ];
 for(const command of commands)denied(unresolvedTeam(undefined),'alice',command);
});

test('an unresolved current Team blocks both ends of a personal Actual change',()=>{
 denied(unresolvedTeam(undefined),'alice',actual('alice','hidden'));
 const old=unresolvedTeam('');existingActual(old,'alice','hidden');
 denied(old,'alice',actual('alice','visible','actual-1'));
 denied(old,'alice',{type:'DELETE_FTE_ACTUAL',id:'actual-1',version:1});
 const next=unresolvedTeam(null);existingActual(next,'alice','visible');
 denied(next,'alice',actual('alice','hidden','actual-1'));
});

test('an unresolved current Team cannot grant a non-owner Team PM a Plan decision',()=>{
 const s=unresolvedTeam(undefined);
 s.fte.planAllocations.push({id:'bob-plan',memberId:'bob',weekStart:WEEK,workType:'BAU',taskId:'hidden',plannedHours:2,version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW});
 s.fte.planRequests.push({id:'bob-request',allocationId:'bob-plan',memberId:'bob',taskId:'hidden',weekStart:WEEK,currentHours:2,requestedHours:3,reason:'More time',status:'REQUESTED',requestedBy:'bob',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'',version:1});
 validateState(s);
 const command:Command={type:'DECIDE_FTE_PLAN_ADJUSTMENT',id:'bob-request',version:1,approved:true,decisionNote:''};
 denied(s,'lead',command);
 const explicit=structuredClone(s);explicit.current!.find(row=>row.entityId==='WS_B')!.body.teamId=TEAM_A;validateState(explicit);
 assert.equal(run(explicit,'lead',command).state.fte.planAllocations[0].plannedHours,3);
});

test('an unresolved linked peer is preserved and cannot be submitted as visible',()=>{
 const s=unresolvedTeam(undefined);activeLink(s,'hidden-peer');
 const changed=run(s,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['visible-peer']});
 assert.equal(changed.state.links.find(row=>row.id==='link-hidden-peer')?.active,true);
 denied(s,'alice',{type:'SET_LINKS',id:'visible',version:1,expectedTaskIds:[],taskIds:['hidden-peer']},'CONFLICT');
});

test('an unresolved affected ancestor blocks a managed estimate rollup',()=>{
 const {s,ids}=approvedPlan();delete s.current!.find(row=>row.kind==='workstream'&&row.entityId==='WS_B')!.body.teamId;
 validateState(s);
 denied(s,'alice',{type:'UPDATE_TASK',id:ids.leaf,version:1,patch:{estimatedHours:12}});
});

test('an explicitly stored default Team, Admin, COMPATIBILITY and legacy catalogs remain usable',()=>{
 const explicit=unresolvedTeam(TEAM_A);
 assert.equal(run(explicit,'alice',{type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}}).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
 assert.equal(run(unresolvedTeam(undefined),'pm',{type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}}).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
 const compat=unresolvedTeam(undefined);compat.access!.cutover!.mode='COMPATIBILITY';
 assert.equal(run(compat,'alice',{type:'UPDATE_TASK',id:'hidden',version:1,patch:{title:'Changed'}}).state.tasks.find(row=>row.id==='hidden')?.title,'Changed');
 const legacy=fixture();legacy.members.push(member('lead'));legacy.access=scoped().access;validateState(legacy);
 assert.equal(run(legacy,'alice',{type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Changed'}}).state.tasks.find(row=>row.id==='task1')?.title,'Changed');
});
