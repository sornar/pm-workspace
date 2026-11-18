import {applyAutomationCommand,isAutomationCommand} from './automation.ts';
import {actorScope as deriveActorScope,accessEnforced,can,canManageProject,canManageTask,canReadMember,canReadProject,canReadTask,canWriteVisibleTask,emptyAccessState,taskTeamId,workspaceAdmin} from './access.ts';
import {accessCutoverPreflight,projectTeamIds,validateProjectTaskTeam} from './project-scope.ts';
import type {AutomationCommandContext} from './automation-model.ts';
import {applyOutcomeCommand,isOutcomeCommand,type OutcomeCommandContext} from './outcomes.ts';
import {hiddenPlanningIds} from './planning-visibility.ts';
import {isHumanActivity} from './activity-visibility.ts';
import {applyPreferenceCommand,isPreferenceCommand} from './preferences.ts';
import {projectEvent} from './current-state.ts';
import {applyPlanningCommand,isPlanningCommand} from './planning-engine.ts';
import {planningData} from './planning-selectors.ts';
import {getCalendar} from './work-calendar.ts';
import {applyCalendarCommand} from './work-calendar-command.ts';
import {canTransition,linkedTaskIds} from './transitions.ts';
import {isOpen} from './selectors.ts';
import {taskParents} from './task-hierarchy.ts';
import {getGovernance,applyGovernance} from './governance.ts';
import { createHash, randomUUID } from 'node:crypto';
import {DEFAULT_TEAMS,type State,type Envelope,type CommandResult,type Member,type Task,type Project,type WorkspaceData,type TeamDefinition} from './model.ts';
import { fail, parseEnvelope } from './validation.ts';
import {signupStatus} from './registration.ts';
import {getWorkstreams,workstreamNameKey} from './workstreams.ts';
import {lastLoginTimes} from './member-history.ts';
import {applyFteCommand,isFteCommand} from './fte-engine.ts';
import {emptyProvisioningState,setProvisioningMode} from './provisioning.ts';
import {applyTaskScheduleCommand,captureTaskDelivery,closeTaskDelivery,isTaskScheduleCommand,recordFirstInProgress,returnTaskDelivery,taskHasStarted,taskScheduleViews} from './task-schedule.ts';
const uid=(prefix:string)=>`${prefix}_${randomUUID()}`;
function canonical(value: unknown): string {
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}';
 return JSON.stringify(value);
}
export function activeActor(state: State, actorId: string): Member { const a=state.members.find(m=>m.id===actorId&&m.active);if(!a)fail('FORBIDDEN','บัญชีไม่มีสิทธิ์ใช้งาน',403);return a; }
export function commandHash(command:Envelope['command']):string{return createHash('sha256').update(canonical(command)).digest('hex');}
export function publicData(s: State,includeSignups=false,teams:TeamDefinition[]=DEFAULT_TEAMS,actorId=''): WorkspaceData {
 const hidden=new Set(s.members.filter(m=>['pending','rejected'].includes(signupStatus(s,m.id)??'')).map(m=>m.id));
 const loginTimes=lastLoginTimes(s),parents=taskParents(s);const hiddenPlanning=new Set(hiddenPlanningIds(s,actorId,includeSignups));
 const actor=actorId?s.members.find(member=>member.id===actorId&&member.active):undefined,scope=actor?deriveActorScope(s.access,actor):undefined,admin=!!scope&&workspaceAdmin(scope),enforced=!!scope&&accessEnforced(s);
 const visibleTasks=scope&&enforced&&!admin?s.tasks.filter(task=>canReadTask(s,scope,task)):s.tasks;
 const visibleTaskIds=new Set(visibleTasks.map(task=>task.id));
 const visibleProjects=scope&&enforced&&!admin?s.projects.filter(project=>canReadProject(s,scope,project)):s.projects;
 const visibleProjectIds=new Set(visibleProjects.map(project=>project.id));
 const visibleWorkstreams=getWorkstreams(s).filter(workstream=>!scope||!enforced||admin||scope.visibleTeamIds.has(workstream.teamId));
 const visibleWorkstreamIds=new Set(visibleWorkstreams.map(workstream=>workstream.id));
 const visibleMembers=s.members.filter(member=>(includeSignups||!hidden.has(member.id))&&(!scope||!enforced||admin||canReadMember(s,scope,member.id)));
 const visibleMemberIds=new Set(visibleMembers.map(member=>member.id));
 const visibleGovernance=getGovernance(s).filter(item=>!scope||!enforced||admin||canReadProject(s,scope,item.projectId));
 const visibleGovernanceIds=new Set(visibleGovernance.map(item=>item.id));
 const visibleLinks=s.links.filter(link=>link.active&&visibleTaskIds.has(link.sourceId)&&visibleTaskIds.has(link.targetId));
 const visibleUpdates=s.updates.filter(update=>visibleTaskIds.has(update.taskId));
 const manageableTeamIds:string[]=scope?(admin?teams.filter(team=>team.active).map(team=>team.id).sort():enforced?[...scope.teamRoles.entries()].filter(([,role])=>role==='TEAM_PM').map(([teamId])=>teamId).sort():[]):[];
 const manageable=new Set(manageableTeamIds),accessView=s.access&&scope?{
  mode:s.access.cutover?.mode??'COMPATIBILITY' as const,version:s.access.cutover?.version??0,workspaceAdmin:admin,manageableTeamIds,
  workspaceAdminMemberIds:s.access.workspaceRoles.filter(row=>row.role==='WORKSPACE_ADMIN'&&visibleMemberIds.has(row.memberId)).map(row=>row.memberId).sort(),
  memberships:s.access.teamMemberships.filter(row=>(admin||manageable.has(row.teamId))&&(!enforced||admin||visibleMemberIds.has(row.memberId))).map(({id,memberId,teamId,role,active,version,source})=>({id,memberId,teamId,role,active,version,source})),
  projectTeams:s.access.projectTeams.filter(row=>admin||visibleProjectIds.has(row.projectId)).map(({id,projectId,teamId,version})=>({id,projectId,teamId,version})),
  ...(admin?{preflight:accessCutoverPreflight(s)}:{})
 }:undefined;
 const visibleEntityIds=new Set<string>([actorId,...visibleMemberIds,...visibleProjectIds,...visibleTaskIds,...visibleWorkstreamIds,...visibleGovernanceIds]);
 const visibleActivity=s.activity.filter(event=>isHumanActivity(event.action)&&!hiddenPlanning.has(event.entityId)&&(includeSignups||!hidden.has(event.entityId))&&(!scope||!enforced||admin||visibleEntityIds.has(event.entityId))).slice(-100).map(({id,actorId,action,entityId,detail,createdAt})=>({id,actorId,action,entityId,detail,createdAt}));
 const allTaskSchedules=taskScheduleViews(s);
 const warnings=admin||!enforced?Object.entries(s).filter(([key,rows])=>!(key==='activity'&&s.current)&&rows&&rows.length>=16000).map(([key,rows])=>`${key}: ${rows!.length.toLocaleString()} of 20,000 records. Contact the workspace operator before reaching capacity.`):[];
 return {...(accessView?{access:accessView}:{}),planning:planningData(s,actorId,includeSignups,scope),taskSchedules:Object.fromEntries(visibleTasks.map(task=>[task.id,allTaskSchedules[task.id]])),calendar:getCalendar(s),calendarOverrideCount:admin||!enforced?s.fte.capacityOverrides.length:s.fte.capacityOverrides.filter(row=>visibleMemberIds.has(row.memberId)).length,capacity:{warnings,materialized:!!s.current,auditWindow:admin||!enforced?s.activity.length:visibleActivity.length},governance:visibleGovernance,teams:structuredClone(teams.filter(team=>!scope||!enforced||admin||scope.visibleTeamIds.has(team.id))),workstreams:visibleWorkstreams,members:visibleMembers.map(({googleSub:_,...member})=>({...member,lastLoginAt:loginTimes.get(member.id),...(includeSignups?{signupStatus:signupStatus(s,member.id)}:{})})),projects:visibleProjects,tasks:visibleTasks.map(task=>({...task,...(parents.has(task.id)?{parentTaskId:parents.get(task.id)}:{})})),links:visibleLinks,updates:visibleUpdates,activity:visibleActivity};
}
/** `syntheticReplan` is injected only by isolated tests; the HTTP handler never reads it from a request. */
export interface CommandContext extends OutcomeCommandContext,AutomationCommandContext {preparedScimTokens?:ReadonlyMap<string,string>;syntheticReplan?:{allowProjectReplan:true}}
export function applyCommand(input: State, actorId: string, raw: Envelope, now = new Date().toISOString(), teams:TeamDefinition[]=DEFAULT_TEAMS, context:CommandContext={}): {state: State; result: CommandResult} {
 const actor=activeActor(input,actorId),scope=context.actorScope??deriveActorScope(input.access,actor),enforced=accessEnforced(input),envelope=parseEnvelope(raw),c=envelope.command;
 const requestHash=commandHash(c);
 const replay=input.activity.find(a=>a.actorId===actorId&&a.requestId===envelope.requestId);
 if(replay){if(replay.requestHash!==requestHash)fail('IDEMPOTENCY_CONFLICT','รหัสคำขอนี้ถูกใช้กับข้อมูลอื่นแล้ว',409);return {state:input,result:replay.result};}
 const s=structuredClone(input);let result: CommandResult={id:'',version:0};let detail='';let changes: Record<string,unknown>={};
 const pm=()=>{if(!workspaceAdmin(scope))fail('FORBIDDEN','เฉพาะ Workspace Admin ที่ดำเนินการนี้ได้',403);};
 const owns=(t:Task)=>{if(!canWriteVisibleTask(s,scope,t))fail('FORBIDDEN','คุณไม่มีสิทธิ์จัดการงานนี้',403);if(t.ownerId===actorId)return;if(enforced?!canManageTask(s,scope,t,'task.manage'):!workspaceAdmin(scope))fail('FORBIDDEN','คุณไม่มีสิทธิ์จัดการงานนี้',403);};
 const owner=(id:string)=>{if(!s.members.some(m=>m.id===id&&m.active))fail('VALIDATION','ผู้รับผิดชอบไม่พบหรือถูกระงับ');};
 const task=(id:string)=>{const t=s.tasks.find(t=>t.id===id);if(!t)fail('NOT_FOUND','ไม่พบงาน',404);return t;};
 const project=(id:string)=>{const p=s.projects.find(p=>p.id===id);if(!p)fail('NOT_FOUND','ไม่พบโปรเจกต์',404);return p;};
 const revision=(item:{version:number},v:number)=>{if(item.version!==v)fail('CONFLICT','ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณารีเฟรชและตรวจสอบก่อนบันทึกใหม่',409);};
 const touch=(item:Task|Project)=>{item.version++;item.updatedAt=now;result={id:item.id,version:item.version};};
 const validProject=(id:string)=>{if(id&&project(id).archived)fail('VALIDATION','ไม่สามารถเพิ่มงานในโปรเจกต์ที่เก็บเข้าคลัง');};
 const workstreams=getWorkstreams(s);
 const validTeam=(id:string)=>{if(!teams.some(t=>t.id===id&&t.active))fail('VALIDATION','ทีมไม่พร้อมใช้งาน กรุณาเลือกทีมที่เปิดใช้งาน');};
 const validWorkstream=(id:string)=>{if(!workstreams.some(w=>w.id===id&&w.active!==false))fail('VALIDATION','กลุ่มงานไม่พร้อมใช้งาน กรุณาเลือกกลุ่มงานที่เปิดใช้งาน');};
 const managesWorkstream=(id:string)=>{const teamId=workstreams.find(row=>row.id===id)?.teamId??'';return enforced?Boolean(teamId&&can(scope,'task.manage',teamId)):workspaceAdmin(scope);};
 const accessState=()=>s.access??=(emptyAccessState());
 const provisioningState=()=>s.provisioning??=(emptyProvisioningState());
 const teamAdmin=(teamId:string)=>{if(workspaceAdmin(scope))return;if(!enforced||!can(scope,'team.manage',teamId))fail('FORBIDDEN','คุณไม่มีสิทธิ์จัดการสมาชิกของทีมนี้',403);};
 const managedSeeds=new Set((s.current??[]).filter(r=>r.kind==='planning').flatMap(r=>{const d=r.body.document as {kind?:string;status?:string;generatedTaskIds?:Record<string,string>};return d.kind==='plan'&&d.status==='APPROVED'?Object.values(d.generatedTaskIds??{}):[];}));
 const existingParents=taskParents(s);const managed=(id:string)=>{let current:string|undefined=id;while(current){if(managedSeeds.has(current))return true;current=existingParents.get(current);}return false;};
 const dates=(p:Project)=>{if(p.startDate&&p.dueDate&&p.startDate>p.dueDate)fail('VALIDATION','วันเริ่มต้องไม่อยู่หลังวันเป้าหมาย');};
 if(c.type==='SAVE_WORK_CALENDAR'){const applied=applyCalendarCommand(s,actor,c,now,scope);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isPlanningCommand(c)){const applied=applyPlanningCommand(s,actor,c,now,teams,scope,context.syntheticReplan);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isTaskScheduleCommand(c)){const applied=applyTaskScheduleCommand(s,actor,c,now,scope);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isFteCommand(c)){const applied=applyFteCommand(s,actor,c,now,scope);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isAutomationCommand(c)){const applied=applyAutomationCommand(s,actor,c,now,context);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isOutcomeCommand(c)){const applied=applyOutcomeCommand(s,actor,c,now,context);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else if(isPreferenceCommand(c)){const applied=applyPreferenceCommand(s,actor,c,now);result=applied.result;detail=applied.detail;changes=applied.changes;}
 else switch(c.type){
  case 'CREATE_GOVERNANCE':case 'UPDATE_GOVERNANCE':case 'DECIDE_GOVERNANCE':{
   const applied=applyGovernance(s,actor,c,now,scope);result=applied.result;detail=applied.detail;changes=applied.changes;break;
  }
  case 'SET_PROVISIONING_MODE':{
   pm();const p=provisioningState();if(p.version!==c.version||p.mode!==c.expectedMode)fail('CONFLICT','Provisioning source changed; reload before saving.',409);
   if(p.mode!==c.mode&&!c.confirmed)fail('PROVISIONING_CONFIRMATION','Source switch requires explicit confirmation.',409);
   const before=structuredClone(p),outgoing=p.mode;
   if(outgoing!=='MANUAL'&&outgoing!==c.mode){
    const access=accessState(),prefix=`wr_${outgoing.toLowerCase()}_`;
    for(const row of access.teamMemberships.filter(row=>row.source===outgoing&&row.active)){row.active=false;row.version++;row.updatedAt=now;}
    for(const row of access.workspaceRoles.filter(row=>row.id.startsWith(prefix)&&row.role==='WORKSPACE_ADMIN')){row.role='USER';row.version++;row.updatedAt=now;}
    const activeAdmins=access.workspaceRoles.filter(row=>row.role==='WORKSPACE_ADMIN'&&s.members.some(member=>member.id===row.memberId&&member.active));
    if(!activeAdmins.length)fail('LAST_WORKSPACE_ADMIN','Keep one manual break-glass Workspace Admin before switching provisioning source.',409);
   }
   s.provisioning=setProvisioningMode(p,c.mode,actorId,now);result={id:'provisioning-config',version:s.provisioning.version};detail=`ปรับ provisioning source เป็น ${c.mode}`;changes={before:{mode:before.mode,version:before.version},after:{mode:s.provisioning.mode,version:s.provisioning.version}};break;
  }
  case 'UPSERT_PROVISIONING_GROUP_MAPPING':{
   pm();const p=provisioningState(),mappings=p.groupMappings??=([]),existing=c.id?mappings.find(row=>row.id===c.id):undefined;
   if(c.id&&!existing)fail('NOT_FOUND','Provisioning Group mapping was not found.',404);
   if(existing){if(c.expectedVersion===null||existing.version!==c.expectedVersion)fail('CONFLICT','Provisioning Group mapping changed; reload before saving.',409);}else if(c.expectedVersion!==null)fail('CONFLICT','Provisioning Group mapping changed; reload before saving.',409);
   if(c.teamId)validTeam(c.teamId);
   if(mappings.some(row=>row.id!==existing?.id&&row.source===c.source&&row.externalId.toLowerCase()===c.externalId.toLowerCase()))fail('DUPLICATE','This external Group is already mapped for the provisioning source.',409);
   if(existing){const before=structuredClone(existing);Object.assign(existing,{source:c.source,externalId:c.externalId,displayName:c.displayName,role:c.role,teamId:c.teamId,version:existing.version+1,updatedAt:now});result={id:existing.id,version:existing.version};detail='แก้ไข provisioning Group mapping';changes={before,after:structuredClone(existing)};}
   else{const row={id:uid('pgm'),source:c.source,externalId:c.externalId,displayName:c.displayName,role:c.role,teamId:c.teamId,version:1,createdAt:now,updatedAt:now};mappings.push(row);mappings.sort((a,b)=>a.source.localeCompare(b.source)||a.displayName.localeCompare(b.displayName)||a.id.localeCompare(b.id));result={id:row.id,version:1};detail='สร้าง provisioning Group mapping';changes={created:row};}
   p.version++;p.updatedAt=now;p.updatedBy=actorId;break;
  }
  case 'ROTATE_SCIM_TOKEN':{
   pm();const p=provisioningState();if(p.version!==c.version)fail('CONFLICT','Provisioning configuration changed; reload before rotating the token.',409);const raw=context.preparedScimTokens?.get(c.tokenIntentId);if(!raw||raw.length<24||raw.length>1024)fail('SCIM_TOKEN_REQUIRED','Provide the new SCIM bearer only for this request.',400);
   p.scimTokenHashes=[createHash('sha256').update(raw).digest('hex')];p.version++;p.updatedAt=now;p.updatedBy=actorId;result={id:'provisioning-config',version:p.version};detail='หมุนเวียน SCIM bearer token';changes={scimTokenRotated:true};break;
  }
  case 'SET_MEMBER_TEAM_ROLE':{
   teamAdmin(c.teamId);validTeam(c.teamId);const target=s.members.find(member=>member.id===c.memberId);if(!target)fail('NOT_FOUND','ไม่พบสมาชิก',404);
   const access=accessState(),existing=access.teamMemberships.find(row=>row.memberId===c.memberId&&row.teamId===c.teamId);
   if(existing){if(existing.source!=='MANUAL'&&provisioningState().mode===existing.source)fail('SOURCE_MANAGED','This Team membership is source-managed. Update the authoritative provisioning source instead.',409);if(c.expectedVersion===null||existing.version!==c.expectedVersion)fail('CONFLICT','Team membership changed; reload before saving.',409);const before=structuredClone(existing);existing.role=c.role;existing.active=c.active;existing.version++;existing.updatedAt=now;result={id:existing.id,version:existing.version};detail='ปรับสิทธิ์สมาชิกในทีม';changes={before,after:structuredClone(existing)};}
   else{if(c.expectedVersion!==null)fail('CONFLICT','Team membership changed; reload before saving.',409);const membership={id:uid('tm'),memberId:c.memberId,teamId:c.teamId,role:c.role,active:c.active,version:1,createdAt:now,updatedAt:now,source:'MANUAL' as const};access.teamMemberships.push(membership);result={id:membership.id,version:1};detail='กำหนดสิทธิ์สมาชิกในทีม';changes={created:membership};}
   break;
  }
  case 'SET_PROJECT_TEAMS':{
   pm();const p=project(c.projectId),access=accessState(),beforeIds=projectTeamIds(s,p.id);if(JSON.stringify(beforeIds)!==JSON.stringify(c.expectedTeamIds))fail('CONFLICT','Project Team scope changed; reload before saving.',409);
   for(const teamId of c.teamIds)validTeam(teamId);if(enforced&&!c.teamIds.length)fail('PROJECT_TEAM_SCOPE','An enforced Project must have at least one Team.',409);
   for(const t of s.tasks.filter(row=>row.projectId===p.id)){const teamId=taskTeamId(s,t);if(!teamId||!c.teamIds.includes(teamId))fail('PROJECT_TEAM_SCOPE','Project Team scope must include every existing Project Task Team.',409);}
   const wanted=new Set(c.teamIds),before=access.projectTeams.filter(row=>row.projectId===p.id);access.projectTeams=access.projectTeams.filter(row=>row.projectId!==p.id||wanted.has(row.teamId));
   for(const teamId of c.teamIds)if(!before.some(row=>row.teamId===teamId))access.projectTeams.push({id:uid('pt'),projectId:p.id,teamId,version:1,createdAt:now});
   result={id:p.id,version:p.version};detail='ปรับขอบเขตทีมของโปรเจกต์';changes={beforeTeamIds:beforeIds,afterTeamIds:c.teamIds};break;
  }
  case 'SET_ACCESS_CUTOVER_MODE':{
   pm();const access=accessState(),current=access.cutover,currentVersion=current?.version??0;if(currentVersion!==c.version)fail('CONFLICT','Access cutover state changed; reload before saving.',409);
   if(c.mode==='ENFORCED'){const report=accessCutoverPreflight(s);if(report.unresolvedMembers.length||report.unscopedProjects.length||report.invalidProjectTasks.length||!report.lastAdminSafe)fail('ACCESS_PREFLIGHT','Resolve access scope gaps before enforcement.',409);}
   if(current?.mode===c.mode){result={id:'access-cutover',version:current.version};detail='ขอบเขตสิทธิ์ไม่เปลี่ยนแปลง';changes={mode:c.mode};break;}
   access.cutover={mode:c.mode,version:currentVersion+1,updatedAt:now,updatedBy:actorId};result={id:'access-cutover',version:access.cutover.version};detail=`ปรับโหมดสิทธิ์เป็น ${c.mode}`;changes={before:current??null,after:access.cutover};break;
  }
  case 'CREATE_TASK':case 'CREATE_SUBTASK':{
   const f=c.fields,ownerId=f.ownerId??actorId;
   if(!managesWorkstream(f.workstream)&&(ownerId!==actorId||f.requiresReview===true))fail('FORBIDDEN','สมาชิกสร้างงานของตนเองได้ แต่เปลี่ยนผู้รับผิดชอบหรือเงื่อนไขการตรวจไม่ได้',403);
   let parent:Task|undefined;if(c.type==='CREATE_SUBTASK'){parent=task(c.parentId);owns(parent);revision(parent,c.parentVersion);if(!isOpen(parent))fail('VALIDATION','เปิดงานหลักก่อนเพิ่มงานย่อย');if(f.projectId!==undefined&&f.projectId!==parent.projectId)fail('VALIDATION','งานย่อยต้องอยู่ในโปรเจกต์เดียวกับงานหลัก');f.projectId=parent.projectId;if(managed(parent.id)&&![...existingParents.values()].includes(parent.id)&&(s.fte.planAllocations.some(a=>a.taskId===parent!.id)||s.fte.actualEntries.some(a=>a.taskId===parent!.id)))fail('VALIDATION','This planned leaf has effort history. Keep it as a leaf and add a sibling under its parent.');}
   owner(ownerId);validProject(f.projectId??'');validWorkstream(f.workstream);if(f.projectId)validateProjectTaskTeam(s,f.projectId,f.workstream);
   if(f.estimatedHours==null)fail('VALIDATION','Estimated hours are required for new tasks.');
   if(f.workType==='PROJECT'&&!f.projectId)fail('VALIDATION','PROJECT work requires a project.');
   if(f.plannedStartDate&&f.dueDate&&f.plannedStartDate>f.dueDate)fail('VALIDATION','Planned Start cannot be after Due.');
   const t:Task={id:uid('tsk'),title:f.title,description:f.description??'',workstream:f.workstream,projectId:f.projectId??'',ownerId,priority:f.priority??'NORMAL',plannedStartDate:f.plannedStartDate??'',dueDate:f.dueDate??'',status:'NOT_STARTED',requiresReview:f.requiresReview??false,workType:f.workType,estimatedHours:f.estimatedHours,version:1,createdBy:actorId,createdAt:now,updatedAt:now};
   s.tasks.push(t);result={id:t.id,version:1};detail=`สร้างงาน: ${t.title}`;changes={created:t,...(parent?{parentId:parent.id}:{})};break;
  }
  case 'UPDATE_TASK':{
   const t=task(c.id);owns(t);revision(t,c.version);const before=structuredClone(t);
   if(taskHasStarted(s,t)&&(Object.hasOwn(c.patch,'plannedStartDate')||Object.hasOwn(c.patch,'dueDate')))fail('SCHEDULE_LOCKED','Planned Start and Due cannot be edited directly after work starts. Use the audited Due workflow.',409);
   if(Object.hasOwn(c.patch,'estimatedHours')&&managed(t.id)&&[...existingParents.values()].includes(t.id))fail('VALIDATION','Planned parent estimates are calculated from leaf tasks. Edit the leaf estimates instead.');
   if((enforced?!canManageTask(s,scope,t,'task.manage'):!workspaceAdmin(scope))&&(Object.hasOwn(c.patch,'ownerId')||Object.hasOwn(c.patch,'requiresReview')))fail('FORBIDDEN','สมาชิกเปลี่ยนผู้รับผิดชอบหรือข้อกำหนดการตรวจไม่ได้',403);
   const contentKeys=Object.keys(c.patch).filter(k=>k!=='requiresReview');
   if(['DONE','CANCELLED'].includes(t.status)&&contentKeys.length)fail('REOPEN_REQUIRED','เปิดงานกลับไปกำลังทำก่อนแก้ไขรายละเอียด',409);
   if(c.patch.ownerId!==undefined)owner(c.patch.ownerId);
   if(c.patch.workstream!==undefined&&c.patch.workstream!==t.workstream)validWorkstream(c.patch.workstream);
   if(c.patch.projectId!==undefined&&c.patch.projectId!==t.projectId){const parents=taskParents(s);if(parents.has(t.id)||[...parents.values()].includes(t.id))fail('VALIDATION','ไม่สามารถย้ายโปรเจกต์ของงานที่มีโครงสร้างงานย่อย');validProject(c.patch.projectId);}
   if(Object.hasOwn(c.patch,'estimatedHours')&&c.patch.estimatedHours===null&&t.estimatedHours!==null)fail('VALIDATION','Estimated hours cannot be cleared once set.');
   const candidate={...t,...c.patch};if(candidate.workType==='PROJECT'&&!candidate.projectId)fail('VALIDATION','PROJECT work requires a project.');if(candidate.projectId)validateProjectTaskTeam(s,candidate.projectId,candidate.workstream);if(candidate.plannedStartDate&&candidate.dueDate&&candidate.plannedStartDate>candidate.dueDate)fail('VALIDATION','Planned Start cannot be after Due.');
   Object.assign(t,c.patch);
   if(before.status==='IN_REVIEW'&&contentKeys.length)t.status='IN_PROGRESS';
   if(!before.requiresReview&&t.requiresReview&&before.status==='DONE')t.status='IN_REVIEW';
   if(before.status==='IN_REVIEW'&&!t.requiresReview)t.status='IN_PROGRESS';
   touch(t);detail=`แก้ไขงาน: ${t.title}`;changes={before,after:t};break;
  }
  case 'TRANSITION_TASK':{
   const t=task(c.id);owns(t);revision(t,c.version);const before=t.status;
   if(c.status==='DONE'&&t.requiresReview)fail('REVIEW_REQUIRED','งานนี้ต้องส่งตรวจและให้ PM อนุมัติก่อน',409);
   if(c.status==='IN_REVIEW'&&!t.requiresReview)fail('REVIEW_NOT_REQUIRED','งานนี้ไม่ต้องส่งตรวจ',409);
   if(['DONE','CANCELLED'].includes(t.status)&&!['NOT_STARTED','IN_PROGRESS'].includes(c.status))fail('REOPEN_REQUIRED','เปิดงานกลับมาก่อนเปลี่ยนสถานะอื่น',409);
   const transitionRole=enforced&&canManageTask(s,scope,t,'task.manage')?'PM':actor.role;
   if(!canTransition(t.status,c.status,t.requiresReview,transitionRole))fail('FORBIDDEN','Only a task manager can cancel review-required tasks.',403);
   if(c.status==='IN_PROGRESS')recordFirstInProgress(s,t.id,now);
   const delivery=c.status!==before&&c.status==='IN_REVIEW'?captureTaskDelivery(s,t,actorId,now,false):c.status!==before&&c.status==='DONE'?captureTaskDelivery(s,t,actorId,now,true):undefined;
   t.status=c.status;touch(t);detail=`เปลี่ยนสถานะ ${before} → ${t.status}`;changes={status:{before,after:t.status},...(delivery?{delivery}:{})};break;
  }
  case 'APPROVE_TASK':case 'RETURN_TASK':{
   const t=task(c.id);if(enforced?!canManageTask(s,scope,t,'task.review'):!workspaceAdmin(scope))fail('FORBIDDEN','คุณไม่มีสิทธิ์ตรวจงานนี้',403);revision(t,c.version);
   if(!t.requiresReview||t.status!=='IN_REVIEW')fail('INVALID_STATE','งานนี้ไม่ได้อยู่ระหว่างรอตรวจ',409);
   t.status=c.type==='APPROVE_TASK'?'DONE':'IN_PROGRESS';touch(t);if(c.type==='RETURN_TASK')recordFirstInProgress(s,t.id,now);
   const delivery=c.type==='APPROVE_TASK'?closeTaskDelivery(s,t.id,actorId,now):returnTaskDelivery(s,t.id,now);
   const message=c.type==='APPROVE_TASK'?(c.feedback||'อนุมัติงานแล้ว'):c.feedback;
   s.updates.push({id:uid('upd'),taskId:t.id,authorId:actorId,kind:'REVIEW',message,createdAt:now});
   detail=c.type==='APPROVE_TASK'?'PM อนุมัติงาน':'PM ส่งกลับให้แก้ไข';changes={status:t.status,feedback:message,...(delivery?{delivery}:{})};break;
  }
  case 'ADD_UPDATE':{
   const t=task(c.id);owns(t);s.updates.push({id:uid('upd'),taskId:t.id,authorId:actorId,kind:c.kind,message:c.message,createdAt:now});
   result={id:t.id,version:t.version};detail='เพิ่มบันทึกความคืบหน้า';changes={kind:c.kind,message:c.message};break;
  }
  case 'SET_LINKS':{
   const t=task(c.id);owns(t);revision(t,c.version);const scopedLinks=enforced&&!workspaceAdmin(scope);
   const peers=scopedLinks?new Map(s.tasks.map(row=>[row.id,row])):null,visibleWorkstreams=new Map<string,boolean>();
   const peerVisible=(id:string)=>{const peer=peers?.get(id);if(!peer)return false;const known=visibleWorkstreams.get(peer.workstream);if(known!==undefined)return known;const visible=canWriteVisibleTask(s,scope,peer);visibleWorkstreams.set(peer.workstream,visible);return visible;};
   const expected=[...(c.expectedTaskIds??[])].sort();
   if(scopedLinks&&[...expected,...c.taskIds].some(id=>!peerVisible(id)))fail('CONFLICT','Linked tasks changed or are unavailable; reload links before saving.',409);
   const actualLinks=linkedTaskIds(s.links,t.id).filter(id=>!scopedLinks||peerVisible(id));if(JSON.stringify(actualLinks)!==JSON.stringify(expected))fail('CONFLICT','Linked tasks changed; reload links before saving.',409);const wanted=new Set(c.taskIds);const changedPeers=new Set<string>();
   if(wanted.has(t.id))fail('VALIDATION','ไม่สามารถเชื่อมโยงงานกับตัวเอง');c.taskIds.forEach(id=>task(id));
   for(const l of s.links.filter(l=>l.sourceId===t.id||l.targetId===t.id)){
    const other=l.sourceId===t.id?l.targetId:l.sourceId;if(scopedLinks&&!peerVisible(other))continue;const active=wanted.has(other);
    if(l.active!==active)changedPeers.add(other);l.active=active;wanted.delete(other);
   }
   for(const other of wanted){const [sourceId,targetId]=[t.id,other].sort();s.links.push({id:uid('lnk'),sourceId,targetId,active:true,createdAt:now});changedPeers.add(other);}
   // Relationship conflicts compare the original peer set; task content versions stay independent.
   result={id:t.id,version:t.version};detail='ปรับงานที่เชื่อมโยง';changes={taskIds:c.taskIds};break;
  }
  case 'CREATE_PROJECT':{
   const teamId=c.teamId??'';if(enforced){if(!teamId)fail('PROJECT_TEAM_SCOPE','Choose a Team scope for the new Project.',409);validTeam(teamId);if(!can(scope,'project.manage',teamId))fail('FORBIDDEN','You cannot create a Project for this Team.',403);}else pm();owner(c.fields.ownerId);const f=c.fields;
   const p:Project={id:uid('prj'),title:f.title,description:f.description??'',ownerId:f.ownerId,startDate:f.startDate??'',dueDate:f.dueDate??'',archived:false,version:1,createdAt:now,updatedAt:now};dates(p);
   s.projects.push(p);if(teamId)accessState().projectTeams.push({id:uid('pt'),projectId:p.id,teamId,version:1,createdAt:now});result={id:p.id,version:1};detail=`สร้างโปรเจกต์: ${p.title}`;changes={created:p,...(teamId?{teamId}:{})};break;
  }
  case 'UPDATE_PROJECT':{
   const p=project(c.id);if(enforced&&!canManageProject(s,scope,p))fail('FORBIDDEN','You cannot manage this Project.',403);if(!enforced)pm();revision(p,c.version);const before=structuredClone(p);if(c.patch.ownerId!==undefined)owner(c.patch.ownerId);
   Object.assign(p,c.patch);dates(p);touch(p);detail=`แก้ไขโปรเจกต์: ${p.title}`;changes={before,after:p};break;
  }
  case 'ARCHIVE_PROJECT':{
   const p=project(c.id);if(enforced&&!canManageProject(s,scope,p))fail('FORBIDDEN','You cannot manage this Project.',403);if(!enforced)pm();revision(p,c.version);if(c.archived&&s.tasks.some(t=>t.projectId===p.id&&isOpen(t)))fail('OPEN_WORK','Close or move the project’s open tasks before archiving.',409);p.archived=c.archived;touch(p);detail=p.archived?'เก็บโปรเจกต์เข้าคลัง':'นำโปรเจกต์ออกจากคลัง';changes={archived:p.archived};break;
  }
  case 'SET_WORKSTREAM_ACTIVE':{
   const previous=workstreams.find(w=>w.id===c.id);if(!previous)fail('NOT_FOUND','ไม่พบกลุ่มงาน',404);teamAdmin(previous.teamId);revision(previous,c.version);
   if(!c.active&&!workstreams.some(w=>w.id!==c.id&&w.active!==false))fail('LAST_WORKSTREAM','At least one workstream must remain active.',409);
   const workstream={...previous,active:c.active,version:previous.version+1};result={id:workstream.id,version:workstream.version};detail=`${c.active?'เปิด':'ปิด'}ใช้งานกลุ่มงาน: ${workstream.name}`;changes={workstream};break;
  }
  case 'CREATE_WORKSTREAM':case 'UPDATE_WORKSTREAM':{
   const previous=c.type==='UPDATE_WORKSTREAM'?workstreams.find(w=>w.id===c.id):undefined;
   if(c.type==='UPDATE_WORKSTREAM'){if(!previous)fail('NOT_FOUND','ไม่พบกลุ่มงาน',404);revision(previous,c.version);}else validTeam(c.teamId);
   const teamId=c.type==='CREATE_WORKSTREAM'?c.teamId:previous!.teamId;teamAdmin(teamId);
   if(workstreams.some(w=>w.id!==previous?.id&&w.teamId===teamId&&workstreamNameKey(w.name)===workstreamNameKey(c.name)))fail('DUPLICATE','มีกลุ่มงานชื่อนี้ในทีมแล้ว กรุณาใช้ชื่ออื่น',409);
   const workstream={...previous,id:previous?.id??uid('ws'),teamId,name:c.name,description:c.description??previous?.description??'',version:previous?previous.version+1:1};
   result={id:workstream.id,version:workstream.version};detail=`${previous?'แก้ไข':'สร้าง'}กลุ่มงาน: ${workstream.name}`;changes={workstream};break;
  }
  case 'INVITE_MEMBER':{
   pm();if(s.members.some(m=>m.email.toLowerCase()===c.email))fail('DUPLICATE','อีเมลนี้มีอยู่แล้ว โปรดใช้รายการเดิม',409);
   const m:Member={id:uid('usr'),name:c.name,email:c.email,role:c.role,active:true,googleSub:'',version:1,createdAt:now,defaultWeeklyCapacityHours:null};s.members.push(m);result={id:m.id,version:1};detail='เพิ่มบัญชีในรายชื่อที่อนุญาต';changes={name:m.name,email:m.email,role:m.role};break;
  }
  case 'REVIEW_SIGNUP':{
   pm();const m=s.members.find(x=>x.id===c.id);if(!m)fail('NOT_FOUND','ไม่พบคำขอสมัคร',404);revision(m,c.version);
   if(signupStatus(s,m.id)!=='pending'||m.active)fail('INVALID_STATE','คำขอนี้ไม่ได้รออนุมัติแล้ว',409);
   m.active=c.approved;m.role='MEMBER';m.version++;result={id:m.id,version:m.version};
   detail=c.approved?'PM อนุมัติสมาชิกใหม่':'PM ปฏิเสธคำขอสมัคร';changes={approved:c.approved};break;
  }
  case 'UPDATE_MEMBER':{
   pm();const m=s.members.find(x=>x.id===c.id);if(!m)fail('NOT_FOUND','ไม่พบสมาชิก',404);revision(m,c.version);
   if(['pending','rejected'].includes(signupStatus(s,m.id)??''))fail('INVALID_STATE','ต้องดำเนินการผ่านคำขอสมัครสมาชิก',409);
   if(c.active===false){const tasks=s.tasks.filter(t=>t.ownerId===m.id&&isOpen(t)).length,projects=s.projects.filter(p=>p.ownerId===m.id&&!p.archived).length;if(tasks||projects)fail('OPEN_WORK',`Reassign or close ${tasks} open tasks and ${projects} active projects before suspending this member.`,409);}
   const before={name:m.name,role:m.role,active:m.active};
   if(c.name!==undefined)m.name=c.name;if(c.role!==undefined)m.role=c.role;if(c.active!==undefined)m.active=c.active;
   if(enforced){const activeAdmin=(s.access?.workspaceRoles??[]).some(row=>row.role==='WORKSPACE_ADMIN'&&s.members.some(member=>member.id===row.memberId&&member.active));if(!activeAdmin)fail('LAST_WORKSPACE_ADMIN','ต้องมี Workspace Admin ที่เปิดใช้งานอย่างน้อยหนึ่งคน',409);}
   else if(!s.members.some(member=>member.role==='PM'&&member.active))fail('LAST_PM','ต้องมี PM ที่เปิดใช้งานอย่างน้อยหนึ่งคน',409);
   m.version++;result={id:m.id,version:m.version};detail='ปรับสิทธิ์หรือข้อมูลสมาชิก';changes={before,after:{name:m.name,role:m.role,active:m.active}};break;
  }
 }
 if(c.type==='CREATE_SUBTASK'||(c.type==='UPDATE_TASK'&&Object.hasOwn(c.patch,'estimatedHours'))){
  const parents=new Map(existingParents);if(c.type==='CREATE_SUBTASK')parents.set(result.id,c.parentId);
  const children=new Map<string,Task[]>();for(const [childId,parentId] of parents){const child=s.tasks.find(t=>t.id===childId)!;children.set(parentId,[...(children.get(parentId)??[]),child]);}
  const leafEstimate=(t:Task):number=>{const nested=children.get(t.id);if(nested?.length)return nested.reduce((n,x)=>n+leafEstimate(x),0);if(t.estimatedHours===null)fail('VALIDATION','Set every leaf estimate before recalculating this planned parent.');return t.estimatedHours;};
  const rollups:{id:string;before:Task;after:Task}[]=[];let parentId=parents.get(result.id);
  while(parentId){const parent=task(parentId);if(managed(parent.id)){const hours=leafEstimate(parent);if(parent.estimatedHours!==hours){if(!canWriteVisibleTask(s,scope,parent))fail('FORBIDDEN','คุณไม่มีสิทธิ์ปรับงานหลักที่ได้รับผลกระทบ',403);const before=structuredClone(parent);parent.estimatedHours=hours;parent.version++;parent.updatedAt=now;if(parent.status==='IN_REVIEW')parent.status='IN_PROGRESS';rollups.push({id:parent.id,before,after:structuredClone(parent)});}}parentId=parents.get(parent.id);}
  if(rollups.length)changes={...changes,estimateRollups:rollups};
 }
 s.activity.push({id:uid('evt'),actorId,action:c.type,entityId:result.id,detail,createdAt:now,requestId:envelope.requestId,requestHash,result,changes:structuredClone(changes)});
 projectEvent(s,s.activity.at(-1)!);return {state:s,result};
}
