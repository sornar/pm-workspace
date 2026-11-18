import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope,type AccessState} from '../src/domain/access.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {fteMemberDetail,fteSummary,fteTaskDetail} from '../src/domain/fte-view.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {applyGovernance,type GovernanceRecord} from '../src/domain/governance.ts';
import {outcomePortfolio} from '../src/domain/outcome-view.ts';
import {applyAutomationCommand} from '../src/domain/automation.ts';
import {actionCenter} from '../src/domain/action-center.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {fixture,envelope,NOW,member} from './fixtures.ts';
import type {CurrentRecord,State} from '../src/domain/model.ts';

const TEAM_A='TEAM_A',TEAM_B='TEAM_B';
const TEAMS=[{id:TEAM_A,name:'A',sortOrder:1,active:true},{id:TEAM_B,name:'B',sortOrder:2,active:true}];
const workstream=(id:string,teamId:string):CurrentRecord=>({id:'cur_'+id,kind:'workstream',entityId:id,body:{id,teamId,name:id,description:'',version:1}});
const membership=(id:string,memberId:string,teamId:string,role:'TEAM_PM'|'TEAM_MEMBER')=>({id,memberId,teamId,role,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL' as const});

function enforcedState():State{
 const state=fixture();
 state.members.push(member('teamPm'),member('teamMember'));
 state.current=[workstream('WS_A',TEAM_A),workstream('WS_B',TEAM_B)];
 state.tasks[0]={...state.tasks[0],id:'taskA',workstream:'WS_A',ownerId:'alice',requiresReview:true,status:'IN_REVIEW',version:1};
 state.tasks[1]={...state.tasks[1],id:'taskB',workstream:'WS_B',ownerId:'bob',requiresReview:true,status:'IN_REVIEW',version:1};
 state.projects=[
  {id:'projectA',title:'A',description:'',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW},
  {id:'projectAB',title:'AB',description:'',ownerId:'alice',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}
 ];
 const governance:GovernanceRecord={kind:'DECISION',projectId:'projectA',title:'Decision A',ownerId:'alice',description:'Choose',mitigation:'',likelihood:1,impact:1,dueDate:'',status:'OPEN',id:'govA',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,outcome:'PROPOSED',rationale:'',decidedBy:'',decidedAt:''};
 state.current.push({id:'cur_govA',kind:'governance',entityId:'govA',body:governance as unknown as Record<string,unknown>});
 state.current.push(
  {id:'cur_tpl_a',kind:'planning',entityId:'tplA',body:{document:{kind:'template',id:'tplA',familyId:'familyA',version:1,revision:1,status:'PUBLISHED',title:'Template A',description:'',teamId:TEAM_A,workstream:'WS_A',roles:['Owner'],tasks:[],createdBy:'pm',createdAt:NOW,updatedAt:NOW,decisionNote:''}}},
  {id:'cur_tpl_b',kind:'planning',entityId:'tplB',body:{document:{kind:'template',id:'tplB',familyId:'familyB',version:1,revision:1,status:'PUBLISHED',title:'Template B',description:'',teamId:TEAM_B,workstream:'WS_B',roles:['Owner'],tasks:[],createdBy:'pm',createdAt:NOW,updatedAt:NOW,decisionNote:''}}}
 );
 const access:AccessState={
  workspaceRoles:[{id:'wr_pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],
  teamMemberships:[membership('tm_a','teamPm',TEAM_A,'TEAM_PM'),membership('tm_m','teamMember',TEAM_A,'TEAM_MEMBER')],
  projectTeams:[
   {id:'pt_a',projectId:'projectA',teamId:TEAM_A,version:1,createdAt:NOW},
   {id:'pt_ab_a',projectId:'projectAB',teamId:TEAM_A,version:1,createdAt:NOW},
   {id:'pt_ab_b',projectId:'projectAB',teamId:TEAM_B,version:1,createdAt:NOW}
  ],
  cutover:{mode:'ENFORCED',version:2,updatedAt:NOW,updatedBy:'pm'}
 };
 state.access=access;
 state.automation=emptyAutomationState();
 return state;
}

test('Team PM reviews only tasks in assigned Teams while Workspace Admin remains workspace-wide',()=>{
 const base=enforcedState(),teamPm=base.members.find(row=>row.id==='teamPm')!,admin=base.members.find(row=>row.id==='pm')!;
 const pmScope=actorScope(base.access,teamPm),adminScope=actorScope(base.access,admin);
 const same=applyCommand(base,'teamPm',envelope({type:'APPROVE_TASK',id:'taskA',version:1},'same-team-review'),new Date(NOW).toISOString(),undefined,{actorScope:pmScope} as any);
 assert.equal(same.state.tasks.find(row=>row.id==='taskA')?.status,'DONE');
 assert.throws(()=>applyCommand(base,'teamPm',envelope({type:'APPROVE_TASK',id:'taskB',version:1},'other-team-review'),NOW,undefined,{actorScope:pmScope} as any),/FORBIDDEN/);
 assert.doesNotThrow(()=>applyCommand(base,'pm',envelope({type:'APPROVE_TASK',id:'taskB',version:1},'admin-review'),NOW,undefined,{actorScope:adminScope} as any));
});

test('Team Member cannot use Team PM review capability',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamMember')!,scope=actorScope(state.access,actor);
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'APPROVE_TASK',id:'taskA',version:1},'member-review'),NOW,undefined,{actorScope:scope} as any),/FORBIDDEN/);
});

test('Team PM task management authority replaces legacy PM checks within the assigned Team',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 const updated=applyCommand(state,actor.id,envelope({type:'UPDATE_TASK',id:'taskA',version:1,patch:{ownerId:'teamMember',requiresReview:false}},'team-pm-manage'),NOW,undefined,{actorScope:scope} as any);
 assert.equal(updated.state.tasks.find(row=>row.id==='taskA')?.ownerId,'teamMember');
 const cancelledState=enforcedState();
 const cancelled=applyCommand(cancelledState,actor.id,envelope({type:'TRANSITION_TASK',id:'taskA',version:1,status:'CANCELLED'},'team-pm-cancel'),NOW,undefined,{actorScope:scope} as any);
 assert.equal(cancelled.state.tasks.find(row=>row.id==='taskA')?.status,'CANCELLED');
 const member=state.members.find(row=>row.id==='teamMember')!,memberScope=actorScope(state.access,member);
 assert.throws(()=>applyCommand(state,member.id,envelope({type:'UPDATE_TASK',id:'taskA',version:1,patch:{ownerId:'teamMember'}},'team-member-manage'),NOW,undefined,{actorScope:memberScope} as any),/FORBIDDEN/);
});

test('FTE review detail is visible to the assigned Team PM but not an unrelated Team',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 assert.equal(fteTaskDetail(state,actor,'taskA',scope as any).task.id,'taskA');
 assert.throws(()=>fteTaskDetail(state,actor,'taskB',scope as any),/FORBIDDEN/);
});

test('Team PM FTE reads and task-linked planning stay inside the assigned Team after enforcement',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 state.tasks.find(row=>row.id==='taskA')!.status='IN_PROGRESS';state.tasks.find(row=>row.id==='taskB')!.status='IN_PROGRESS';
 state.fte.planAllocations.push(
  {id:'planA',memberId:'alice',weekStart:'2026-09-07',workType:'BAU',taskId:'taskA',plannedHours:4,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW},
  {id:'planB',memberId:'bob',weekStart:'2026-09-07',workType:'BAU',taskId:'taskB',plannedHours:6,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}
 );
 const summary=fteSummary(state,actor,'2026-09-07',{},scope as any);
 assert.equal(summary.signals.plannedHours,4);assert.equal(summary.rows.some(row=>row.memberId==='bob'),false);
 assert.doesNotThrow(()=>fteMemberDetail(state,actor,'alice','2026-09-07',scope as any));
 assert.throws(()=>fteMemberDetail(state,actor,'bob','2026-09-07',scope as any),/FORBIDDEN/);
 const planned=applyCommand(state,actor.id,envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'BAU',taskId:'taskA',plannedHours:2},'team-pm-fte-plan'),NOW,TEAMS,{actorScope:scope} as any);
 assert.equal(planned.state.fte.planAllocations.some(row=>row.taskId==='taskA'&&row.weekStart==='2026-09-14'),true);
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'bob',weekStart:'2026-09-14',workType:'BAU',taskId:'taskB',plannedHours:2},'team-pm-fte-other'),NOW,TEAMS,{actorScope:scope} as any),/FORBIDDEN/);
});

test('enforced Due and calendar workflows use ActorScope instead of legacy PM role',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 const taskA=state.tasks.find(row=>row.id==='taskA')!;taskA.status='IN_PROGRESS';taskA.dueDate='2026-09-20';taskA.version=1;
 const changed=applyCommand(state,actor.id,envelope({type:'CHANGE_TASK_DUE',taskId:'taskA',taskVersion:1,toDueDate:'2026-09-22',reasonCategory:'OTHER',reasonDetail:'Scoped manager update'},'team-pm-due'),NOW,TEAMS,{actorScope:scope} as any);
 assert.equal(changed.state.tasks.find(row=>row.id==='taskA')?.dueDate,'2026-09-22');
 const legacy=member('legacyPm','PM');state.members.push(legacy);const legacyScope=actorScope(state.access,legacy);
 assert.throws(()=>applyCommand(state,legacy.id,envelope({type:'CHANGE_TASK_DUE',taskId:'taskA',taskVersion:1,toDueDate:'2026-09-23',reasonCategory:'OTHER',reasonDetail:'Legacy role must not grant authority'},'legacy-pm-due'),NOW,TEAMS,{actorScope:legacyScope} as any),/FORBIDDEN/);
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'SAVE_WORK_CALENDAR',version:0,exceptions:[]},'team-pm-calendar'),NOW,TEAMS,{actorScope:scope} as any),/FORBIDDEN/);
 assert.doesNotThrow(()=>applyCommand(state,'pm',envelope({type:'SAVE_WORK_CALENDAR',version:0,exceptions:[]},'admin-calendar'),NOW,TEAMS,{actorScope:actorScope(state.access,state.members.find(row=>row.id==='pm')!)} as any));
});

test('planning visibility is restricted to visible Teams after enforcement',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 const view=planningData(state,actor.id,false,scope as any);
 assert.deepEqual(view.templates.map(row=>row.id),['tplA']);
});

test('Team PM can approve same-Team planning while an unassigned legacy PM cannot',()=>{
 let state=enforcedState();state.current=state.current!.filter(row=>!['tplA','tplB'].includes(row.entityId));
 const teamMember=state.members.find(row=>row.id==='teamMember')!,memberScope=actorScope(state.access,teamMember);
 const fields={title:'Team A Template',description:'',teamId:TEAM_A,workstream:'WS_A',roles:['Owner'],tasks:[{id:'root',parentId:'',title:'Root',description:'',role:'Owner',estimatedHours:2,offsetDays:0,durationDays:1,priority:'NORMAL' as const,requiresReview:false,workstream:'WS_A'}]};
 let outcome=applyCommand(state,teamMember.id,envelope({type:'SAVE_PROJECT_TEMPLATE',fields},'team-template-save'),NOW,TEAMS,{actorScope:memberScope} as any);state=outcome.state;
 outcome=applyCommand(state,teamMember.id,envelope({type:'SUBMIT_PROJECT_TEMPLATE',id:outcome.result.id,version:1},'team-template-submit'),NOW,TEAMS,{actorScope:actorScope(state.access,teamMember)} as any);state=outcome.state;
 const teamPm=state.members.find(row=>row.id==='teamPm')!,teamPmScope=actorScope(state.access,teamPm),templateId=outcome.result.id;
 const approved=applyCommand(state,teamPm.id,envelope({type:'DECIDE_PROJECT_TEMPLATE',id:templateId,version:2,approved:true,reason:''},'team-template-approve'),NOW,TEAMS,{actorScope:teamPmScope} as any);
 assert.equal(planningData(approved.state,teamMember.id,false,memberScope).templates.find(row=>row.id===templateId)?.status,'PUBLISHED');
 const legacy=member('legacyPlanningPm','PM');state.members.push(legacy);const legacyScope=actorScope(state.access,legacy);
 assert.throws(()=>applyCommand(state,legacy.id,envelope({type:'DECIDE_PROJECT_TEMPLATE',id:templateId,version:2,approved:true,reason:''},'legacy-template-approve'),NOW,TEAMS,{actorScope:legacyScope} as any),/FORBIDDEN/);
});

test('CP1 Team Member may approve a same-Team existing-project replan while cross-Team scope stays hidden',()=>{
 let state=enforcedState();const actor=state.members.find(row=>row.id==='teamMember')!;actor.defaultWeeklyCapacityHours=40;const scope=actorScope(state.access,actor),taskA=state.tasks.find(row=>row.id==='taskA')!;
 Object.assign(taskA,{projectId:'projectA',ownerId:actor.id,status:'NOT_STARTED',workType:'PROJECT',estimatedHours:2,plannedStartDate:'2026-09-14',dueDate:'2026-09-14',version:1});
 state.fte.planAllocations.push({id:'cp1_alloc_a',memberId:actor.id,weekStart:'2026-09-14',workType:'PROJECT',taskId:taskA.id,plannedHours:2,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW});
 let outcome=applyCommand(state,actor.id,envelope({type:'CREATE_PROJECT_PLAN',projectId:'projectA',reviewedProjectVersion:state.projects.find(project=>project.id==='projectA')!.version,title:'Team member replan',startDate:'2026-09-14',ownerId:actor.id},'cp1-create'),NOW,TEAMS,{actorScope:scope,syntheticReplan:{allowProjectReplan:true}});state=outcome.state;const planId=outcome.result.id;
 outcome=applyCommand(state,actor.id,envelope({type:'SUBMIT_PROJECT_PLAN',id:planId,version:1},'cp1-submit'),NOW,TEAMS,{actorScope:scope} as any);state=outcome.state;
 outcome=applyCommand(state,actor.id,envelope({type:'DECIDE_PROJECT_PLAN',id:planId,version:2,approved:true,reason:''},'cp1-approve'),NOW,TEAMS,{actorScope:scope} as any);
 assert.equal(planningData(outcome.state,actor.id,false,actorScope(outcome.state.access,actor) as any).plans.find(row=>row.id===planId)?.status,'APPROVED');
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'CREATE_PROJECT_PLAN',projectId:'projectAB',title:'Hidden cross-team replan',startDate:'2026-09-14',ownerId:actor.id},'cp1-cross-team'),NOW,TEAMS,{actorScope:scope} as any),/FORBIDDEN/);
});

test('Team PM approval of a new same-Team Project plan materializes Project Team scope',()=>{
 const state=enforcedState(),teamPm=state.members.find(row=>row.id==='teamPm')!,teamMember=state.members.find(row=>row.id==='teamMember')!;teamMember.defaultWeeklyCapacityHours=40;
 state.current!.push({id:'planning:planA',kind:'planning',entityId:'planA',body:{id:'planA',document:{kind:'plan',id:'planA',version:1,status:'SUBMITTED',title:'Planned Team A Project',startDate:'2026-09-14',dueDate:'2026-09-14',ownerId:teamMember.id,roleMembers:{Owner:teamMember.id},tasks:[{id:'root',parentId:'',title:'Root',description:'',role:'Owner',estimatedHours:2,offsetDays:0,durationDays:1,priority:'NORMAL',requiresReview:false,workstream:'WS_A',startDate:'2026-09-14',dueDate:'2026-09-14'}],allocations:[{taskId:'root',memberId:teamMember.id,weekStart:'2026-09-14',hours:2}],templateId:'',templateRevision:0,calendarVersion:0,projectId:'',teamId:TEAM_A,workstream:'WS_A',createdBy:teamMember.id,createdAt:NOW,updatedAt:NOW,decisionNote:''}}});
 const teams=[{id:TEAM_A,name:'A',sortOrder:1,active:true},{id:TEAM_B,name:'B',sortOrder:2,active:true}],approved=applyCommand(state,teamPm.id,envelope({type:'DECIDE_PROJECT_PLAN',id:'planA',version:1,approved:true,reason:''},'approve-new-team-project'),NOW,teams,{actorScope:actorScope(state.access,teamPm)} as any);
 const projectId=(approved.state.current!.find(row=>row.kind==='planning'&&row.entityId==='planA')!.body.document as any).projectId;assert.ok(projectId);assert.equal(approved.state.access?.projectTeams.some(row=>row.projectId===projectId&&row.teamId===TEAM_A),true);
});

test('legacy aggregate data is scoped before it reaches an enforced Team actor',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!;
 const data=publicData(state,false,[{id:TEAM_A,name:'A',sortOrder:1,active:true},{id:TEAM_B,name:'B',sortOrder:2,active:true}],actor.id);
 assert.deepEqual(data.tasks.map(row=>row.id),['taskA']);
 assert.deepEqual(Object.keys(data.taskSchedules??{}),['taskA']);
 assert.equal(data.taskSchedules?.taskA.taskId,'taskA');
 assert.deepEqual(Object.keys(publicData(state,true,TEAMS,'pm').taskSchedules??{}).sort(),['taskA','taskB']);
 assert.deepEqual(data.workstreams.map(row=>row.id),['WS_A']);
 assert.deepEqual(data.governance.map(row=>row.id),['govA']);
 assert.deepEqual(data.planning?.templates.map(row=>row.id),['tplA']);
 assert.equal(data.members.some(row=>row.id==='bob'),false);
 assert.equal(data.teams.some(row=>row.id===TEAM_B),false);
});

test('enforced access view identifies admins for admins but hides admin identities from Team users',()=>{
 const state=enforcedState();state.access!.teamMemberships.push(membership('tm-admin-shared','pm',TEAM_A,'TEAM_PM'));
 const adminData=publicData(state,true,TEAMS,'pm');assert.deepEqual(adminData.access?.workspaceAdminMemberIds,['pm']);
 const teamData=publicData(state,false,TEAMS,'teamPm');
 assert.equal(teamData.members.some(row=>row.id==='pm'),false);
 assert.equal(teamData.access?.memberships.some(row=>row.memberId==='pm'),false);
});

test('Team PM creates and manages only single-Team Projects inside the assigned Team after enforcement',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor),teams=[{id:TEAM_A,name:'A',sortOrder:1,active:true},{id:TEAM_B,name:'B',sortOrder:2,active:true}];
 const created=applyCommand(state,actor.id,envelope({type:'CREATE_PROJECT',teamId:TEAM_A,fields:{title:'Scoped project',description:'',ownerId:'teamMember',startDate:'',dueDate:''}},'team-pm-project'),NOW,teams,{actorScope:scope} as any);
 const projectId=created.result.id;assert.equal(created.state.access?.projectTeams.some(row=>row.projectId===projectId&&row.teamId===TEAM_A),true);
 const updated=applyCommand(created.state,actor.id,envelope({type:'UPDATE_PROJECT',id:projectId,version:1,patch:{title:'Scoped project updated'}},'team-pm-project-update'),NOW,teams,{actorScope:scope} as any);assert.equal(updated.state.projects.find(row=>row.id===projectId)?.title,'Scoped project updated');
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'CREATE_PROJECT',teamId:TEAM_B,fields:{title:'Other project',description:'',ownerId:'teamMember',startDate:'',dueDate:''}},'team-pm-project-other'),NOW,teams,{actorScope:scope} as any),/FORBIDDEN/);
 assert.throws(()=>applyCommand(state,actor.id,envelope({type:'UPDATE_PROJECT',id:'projectAB',version:1,patch:{title:'Cross-team'}} as any,'team-pm-cross-project'),NOW,teams,{actorScope:scope} as any),/FORBIDDEN/);
});

test('Team PM can decide single-Team governance but cross-team management remains Workspace Admin-only',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 assert.doesNotThrow(()=>applyGovernance(state,actor,{type:'DECIDE_GOVERNANCE',id:'govA',version:1,outcome:'APPROVED',rationale:'Approved'},NOW,scope as any));
 const cross={...(state.current!.find(row=>row.entityId==='govA')!.body as any),id:'govAB',projectId:'projectAB'} as GovernanceRecord;
 state.current!.push({id:'cur_govAB',kind:'governance',entityId:'govAB',body:cross as unknown as Record<string,unknown>});
 assert.throws(()=>applyGovernance(state,actor,{type:'DECIDE_GOVERNANCE',id:'govAB',version:1,outcome:'APPROVED',rationale:'No'},NOW,scope as any),/FORBIDDEN/);
});

test('Action Center gives Team PM only actionable review work in visible Teams',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 const page=actionCenter(state,actor,NOW,{limit:20},scope as any);
 assert.deepEqual(page.items.filter(row=>row.kind==='TASK_REVIEW').map(row=>row.taskId),['taskA']);
});

test('outcome relationships require visibility to both KPI Team and linked target',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamPm')!,scope=actorScope(state.access,actor);
 state.outcomeLinks=[
  {id:'outA',kpiId:1,targetKind:'task',targetId:'taskA',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW},
  {id:'outB',kpiId:2,targetKind:'task',targetId:'taskB',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}
 ];
 const kpis=[
  {id:1,name:'KPI A',team:'A',team_id:TEAM_A,workstream_id:'WS_A',owner:'',unit:'%',target:1,actual:1,start_date:'',end_date:'',rating_grade:3,sort_order:1,smart:{},rating_criteria:{}},
  {id:2,name:'KPI B',team:'B',team_id:TEAM_B,workstream_id:'WS_B',owner:'',unit:'%',target:1,actual:1,start_date:'',end_date:'',rating_grade:3,sort_order:2,smart:{},rating_criteria:{}}
 ] as any;
 const view=outcomePortfolio(state,actor,kpis,{limit:30},new Date(NOW),scope as any);
 assert.deepEqual(view.items.map(row=>row.kpiId),[1]);
 assert.equal(view.total,1);
});

test('explicit Workspace Admin assignment authorizes workspace-level automation even when legacy role is MEMBER',()=>{
 const state=enforcedState(),actor=state.members.find(row=>row.id==='teamMember')!;
 state.access!.workspaceRoles.push({id:'wr_member',memberId:actor.id,role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW});
 const scope=actorScope(state.access,actor);
 assert.doesNotThrow(()=>applyAutomationCommand(state,actor,{type:'CREATE_AUTOMATION_RULE',name:'Admin rule',condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}]},NOW,{actorScope:scope} as any));
});

test('COMPATIBILITY mode preserves legacy PM/member behavior despite incomplete Team assignments',()=>{
 const state=enforcedState();state.access!.cutover!.mode='COMPATIBILITY';state.access!.teamMemberships=[];
 const actor=state.members.find(row=>row.id==='alice')!,scope=actorScope(state.access,actor);
 assert.equal(fteTaskDetail(state,actor,'taskA',scope as any).task.id,'taskA');
 const planning=planningData(state,actor.id,false,scope as any);
 assert.deepEqual(planning.templates.map(row=>row.id).sort(),['tplA','tplB']);
});
