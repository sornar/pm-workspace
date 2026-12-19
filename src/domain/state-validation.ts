import {isPrivateKind} from './private-records.ts';
import {validateAutomationState} from './automation.ts';
import {validateProvisioningState} from './provisioning.ts';
import {validateOutcomeLinks} from './outcomes.ts';
import {validatePlanningDocuments} from './planning-validation.ts';
import {validateTaskScheduleDocuments} from './task-schedule.ts';
import {validateUserPreferencesDocument} from './preferences.ts';
import {validateCalendarDocument} from './work-calendar.ts';
import {DESCRIPTION_MAX_LENGTH} from './limits.ts';
import type {State} from './model.ts';
import {STATUSES,PRIORITIES} from './model.ts';
import {WORK_TYPES,CAPACITY_REASONS,BACKFILL_REASONS,FTE_WEEK_STATUSES} from './fte-model.ts';
import {getWorkstreams} from './workstreams.ts';
import {getGovernance,parseGovernanceFields,itemFields} from './governance.ts';
import {taskParents} from './task-hierarchy.ts';
import {fail} from './validation.ts';
const bad=(field:string):never=>fail('STATE_DATA',`Invalid persisted state: ${field}`,503);
const text=(v:unknown,max:number,field:string,empty=false)=>{if(typeof v!=='string'||v.length>max||(!empty&&!v.trim()))bad(field);};
const integer=(v:unknown,field:string)=>{if(!Number.isSafeInteger(v)||Number(v)<1)bad(field);};
const finite=(v:unknown,field:string,min=0,strict=false)=>{if(typeof v!=='number'||!Number.isFinite(v)||(strict?v<=min:v<min))bad(field);};
const object=(v:unknown)=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validMonday=(value:unknown)=>validDate(value)&&new Date(String(value)+'T00:00:00Z').getUTCDay()===1;
export function validDate(value:unknown,optional=false):boolean {
 if(value===''&&optional)return true;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const parsed=new Date(value+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
export function validTimestamp(value:unknown,optional=false):boolean {
 return value===''&&optional||typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&validDate(value.slice(0,10))&&Number.isFinite(Date.parse(value));
}
/** Shared persistence boundary. Never repair or discard corrupted records silently. */
export function validateState(value:unknown):asserts value is State {
 if(!object(value))bad('root');const s=value as State;
 for(const key of ['members','projects','tasks','links','updates','activity','current'] as const){
  if(key==='current'&&s.current===undefined)continue;
  const rows=s[key];if(!Array.isArray(rows))bad(key);const ids=new Set<string>();
  for(const row of rows!){if(!object(row))bad(key);text(row.id,250,key+'.id');if(ids.has(row.id))bad(key+'.duplicateId');ids.add(row.id);}
 }
 const members=new Set(s.members.map(m=>m.id)),tasks=new Set(s.tasks.map(t=>t.id)),projects=new Set(s.projects.map(p=>p.id));
 const refs=(id:string,set:Set<string>,field:string,optional=false)=>{if(!(optional&&id==='')&&!set.has(id))bad(field);};
 const emails=new Set<string>(),subjects=new Set<string>();
 for(const m of s.members){text(m.name,100,'member.name');text(m.email,254,'member.email');text(m.googleSub,250,'member.googleSub',true);integer(m.version,'member.version');
  if(m.defaultWeeklyCapacityHours!==null)finite(m.defaultWeeklyCapacityHours,'member.defaultWeeklyCapacityHours');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m.email)||emails.has(m.email.toLowerCase())||m.googleSub&&subjects.has(m.googleSub)||!['PM','MEMBER'].includes(m.role)||typeof m.active!=='boolean'||!validTimestamp(m.createdAt))bad('member');emails.add(m.email.toLowerCase());if(m.googleSub)subjects.add(m.googleSub);
 }
 const enforcedAccess=s.access?.cutover?.mode==='ENFORCED';
 if(s.members.length){
  if(enforcedAccess){const roles=Array.isArray(s.access?.workspaceRoles)?s.access!.workspaceRoles:[];if(!roles.some(row=>row.role==='WORKSPACE_ADMIN'&&s.members.some(member=>member.id===row.memberId&&member.active)))bad('last Workspace Admin');}
  else if(!s.members.some(m=>m.role==='PM'&&m.active))bad('last PM');
 }
 if(s.access!==undefined){
  if(!object(s.access)||!Array.isArray(s.access.workspaceRoles)||!Array.isArray(s.access.teamMemberships)||!Array.isArray(s.access.projectTeams))bad('access');
  const accessIds=new Set<string>(),roleMembers=new Set<string>(),membershipKeys=new Set<string>(),projectTeamKeys=new Set<string>();
  const accessId=(id:string,field:string)=>{text(id,250,field);if(accessIds.has(id))bad(field+'.duplicate');accessIds.add(id);};
  for(const row of s.access.workspaceRoles){accessId(row.id,'access.workspaceRole.id');refs(row.memberId,members,'access.workspaceRole.member');if(roleMembers.has(row.memberId))bad('access.workspaceRole.duplicateMember');roleMembers.add(row.memberId);if(!['WORKSPACE_ADMIN','USER'].includes(row.role))bad('access.workspaceRole.role');integer(row.version,'access.workspaceRole.version');if(!validTimestamp(row.createdAt)||!validTimestamp(row.updatedAt)||row.updatedAt<row.createdAt)bad('access.workspaceRole.time');}
  for(const row of s.access.teamMemberships){accessId(row.id,'access.teamMembership.id');refs(row.memberId,members,'access.teamMembership.member');text(row.teamId,250,'access.teamMembership.teamId');const key=row.memberId+'\0'+row.teamId;if(membershipKeys.has(key))bad('access.teamMembership.duplicate');membershipKeys.add(key);if(!['TEAM_PM','TEAM_MEMBER'].includes(row.role)||!['MANUAL','SCIM','GOOGLE_GROUP'].includes(row.source)||typeof row.active!=='boolean')bad('access.teamMembership');integer(row.version,'access.teamMembership.version');if(!validTimestamp(row.createdAt)||!validTimestamp(row.updatedAt)||row.updatedAt<row.createdAt)bad('access.teamMembership.time');}
  for(const row of s.access.projectTeams){accessId(row.id,'access.projectTeam.id');refs(row.projectId,projects,'access.projectTeam.project');text(row.teamId,250,'access.projectTeam.teamId');const key=row.projectId+'\0'+row.teamId;if(projectTeamKeys.has(key))bad('access.projectTeam.duplicate');projectTeamKeys.add(key);integer(row.version,'access.projectTeam.version');if(!validTimestamp(row.createdAt))bad('access.projectTeam.createdAt');}
  if(s.access.cutover!==undefined){if(!['COMPATIBILITY','ENFORCED'].includes(s.access.cutover.mode))bad('access.cutover.mode');integer(s.access.cutover.version,'access.cutover.version');refs(s.access.cutover.updatedBy,members,'access.cutover.updatedBy');if(!validTimestamp(s.access.cutover.updatedAt))bad('access.cutover.updatedAt');}
 }
 for(const p of s.projects){text(p.title,180,'project.title');text(p.description,DESCRIPTION_MAX_LENGTH,'project.description',true);refs(p.ownerId,members,'project.owner');integer(p.version,'project.version');if(typeof p.archived!=='boolean'||!validDate(p.startDate,true)||!validDate(p.dueDate,true)||p.startDate&&p.dueDate&&p.startDate>p.dueDate||!validTimestamp(p.createdAt)||!validTimestamp(p.updatedAt))bad('project dates');}
 for(const r of s.current??[]){
  if(isPrivateKind(r.kind)&&(!object(r.body?.document)||Object.keys(r.body).length!==1||!r.entityId||r.entityId.length>210))bad('private document');
  if((!isPrivateKind(r.kind)&&!['workstream','hierarchy','governance','registration','login','planning','schedule','preferences'].includes(r.kind))||r.id!==r.kind+':'+r.entityId||!object(r.body))bad('current row');
  if(r.kind==='workstream'||r.kind==='governance'){if(r.body.id!==r.entityId)bad('current identity');integer(r.body.version,'current.version');}
  if(r.kind==='planning'){if(r.body.id!==r.entityId||!object(r.body.document))bad('planning document');}
  if(r.kind==='registration'){refs(r.entityId,members,'registration.member');if(!['pending','approved','rejected'].includes(String(r.body.status)))bad('registration status');const m=s.members.find(m=>m.id===r.entityId)!;if(['pending','rejected'].includes(String(r.body.status))&&(m.active||m.role!=='MEMBER'))bad('registration access');}
  if(r.kind==='login'){refs(r.entityId,members,'login.member');if(!validTimestamp(r.body.at))bad('login time');}
  if(r.kind==='preferences'){refs(r.entityId,members,'preferences.member');if(Object.keys(r.body).length!==1||!validateUserPreferencesDocument(r.body.document))bad('preferences document');}
 }
 validateAutomationState(s);
 validateProvisioningState(s);
 validateOutcomeLinks(s);
 validateCalendarDocument(s);validatePlanningDocuments(s);validateTaskScheduleDocuments(s);
 const workstreams=getWorkstreams(s),workstreamIds=new Set(workstreams.map(w=>w.id));
 for(const w of workstreams){text(w.teamId,250,'workstream.teamId');text(w.name,100,'workstream.name');text(w.description,1000,'workstream.description',true);integer(w.version,'workstream.version');if(w.active!==undefined&&typeof w.active!=='boolean')bad('workstream active');}
 for(const t of s.tasks){text(t.title,180,'task.title');text(t.description,DESCRIPTION_MAX_LENGTH,'task.description',true);refs(t.ownerId,members,'task.owner');refs(t.createdBy,members,'task.creator');refs(t.projectId,projects,'task.project',true);refs(t.workstream,workstreamIds,'task.workstream');integer(t.version,'task.version');if(t.estimatedHours!==null)finite(t.estimatedHours,'task.estimatedHours',0,true);if(!WORK_TYPES.includes(t.workType)||!STATUSES.includes(t.status)||!PRIORITIES.includes(t.priority)||typeof t.requiresReview!=='boolean'||!validDate(t.plannedStartDate,true)||!validDate(t.dueDate,true)||t.plannedStartDate&&t.dueDate&&t.plannedStartDate>t.dueDate||!validTimestamp(t.createdAt)||!validTimestamp(t.updatedAt))bad('task');}
 const logicalLinks=new Set<string>();
 for(const l of s.links){refs(l.sourceId,tasks,'link.source');refs(l.targetId,tasks,'link.target');const pair=JSON.stringify([l.sourceId,l.targetId].sort());if(l.sourceId===l.targetId||logicalLinks.has(pair)||typeof l.active!=='boolean'||!validTimestamp(l.createdAt))bad('logical link');logicalLinks.add(pair);}
 for(const u of s.updates){refs(u.taskId,tasks,'update.task');refs(u.authorId,members,'update.author');text(u.message,4000,'update.message');if(!['PROGRESS','BLOCKER','FOLLOW_UP','REVIEW'].includes(u.kind)||!validTimestamp(u.createdAt))bad('update');}
 if(!object(s.fte))bad('fte');
 for(const key of ['supporters','capacityOverrides','capacityRequests','planAllocations','planRequests','actualEntries','weekSheets','ownerReviews','reopenWindows'] as const)if(!Array.isArray(s.fte[key]))bad('fte.'+key);
 const supporterKeys=new Set<string>();
 for(const r of s.fte.supporters){refs(r.taskId,tasks,'fte.supporter.task');refs(r.memberId,members,'fte.supporter.member');refs(r.createdBy,members,'fte.supporter.creator');const t=s.tasks.find(t=>t.id===r.taskId)!;const key=r.taskId+'\0'+r.memberId;if(supporterKeys.has(key)||t.ownerId===r.memberId||typeof r.active!=='boolean'||!validTimestamp(r.createdAt)||!validTimestamp(r.updatedAt))bad('fte.supporter');supporterKeys.add(key);integer(r.version,'fte.supporter.version');}
 // Historical Plan/Actual remains valid after supporter deactivation; write commands separately require an active supporter.
 const participant=(taskId:string,memberId:string)=>{const task=s.tasks.find(t=>t.id===taskId);return !!task&&(task.ownerId===memberId||supporterKeys.has(taskId+'\0'+memberId));};
 const fteIds=new Set<string>(),rowId=(id:string,field:string)=>{text(id,250,field);if(fteIds.has(id))bad(field+'.duplicate');fteIds.add(id);};
 for(const r of s.fte.capacityOverrides){rowId(r.id,'fte.capacityOverride.id');refs(r.memberId,members,'fte.capacityOverride.member');refs(r.createdBy,members,'fte.capacityOverride.creator');if(!validMonday(r.weekStart)||!CAPACITY_REASONS.includes(r.reasonCategory)||!validTimestamp(r.createdAt)||!validTimestamp(r.updatedAt))bad('fte.capacityOverride');finite(r.capacityHours,'fte.capacityOverride.hours');integer(r.version,'fte.capacityOverride.version');text(r.note,4000,'fte.capacityOverride.note',true);}
 for(const r of s.fte.capacityRequests){rowId(r.id,'fte.capacityRequest.id');refs(r.memberId,members,'fte.capacityRequest.member');refs(r.requestedBy,members,'fte.capacityRequest.requestedBy');refs(r.decidedBy,members,'fte.capacityRequest.decidedBy',true);if(r.currentCapacityHours!==null)finite(r.currentCapacityHours,'fte.capacityRequest.current');finite(r.requestedCapacityHours,'fte.capacityRequest.requested');if(!validMonday(r.weekStart)||!CAPACITY_REASONS.includes(r.reasonCategory)||!['REQUESTED','APPROVED','REJECTED','CANCELLED'].includes(r.status)||!validTimestamp(r.requestedAt)||!validTimestamp(r.decidedAt,true))bad('fte.capacityRequest');text(r.reasonDetail,4000,'fte.capacityRequest.reason',true);text(r.decisionNote,4000,'fte.capacityRequest.decision',true);integer(r.version,'fte.capacityRequest.version');}
 const planIds=new Set<string>(),unallocatedPlan=new Set<string>(),taskPlan=new Set<string>();
 for(const r of s.fte.planAllocations){rowId(r.id,'fte.plan.id');planIds.add(r.id);refs(r.memberId,members,'fte.plan.member');refs(r.createdBy,members,'fte.plan.creator');if(!validMonday(r.weekStart)||!WORK_TYPES.includes(r.workType))bad('fte.plan');finite(r.plannedHours,'fte.plan.hours',0,true);integer(r.version,'fte.plan.version');if(r.taskId){refs(r.taskId,tasks,'fte.plan.task');const task=s.tasks.find(t=>t.id===r.taskId)!;if(task.workType!==r.workType||!participant(r.taskId,r.memberId))bad('fte.plan.taskRelationship');const key=r.memberId+'\0'+r.weekStart+'\0'+r.taskId;if(taskPlan.has(key))bad('fte.plan.duplicateTask');taskPlan.add(key);}else{if(r.workType==='PROJECT')bad('fte.plan.projectTaskRequired');const key=r.memberId+'\0'+r.weekStart+'\0'+r.workType;if(unallocatedPlan.has(key))bad('fte.plan.duplicateUnallocated');unallocatedPlan.add(key);}if(!validTimestamp(r.createdAt)||!validTimestamp(r.updatedAt))bad('fte.plan.time');}
 for(const r of s.fte.planRequests){rowId(r.id,'fte.planRequest.id');refs(r.memberId,members,'fte.planRequest.member');refs(r.requestedBy,members,'fte.planRequest.requestedBy');refs(r.decidedBy,members,'fte.planRequest.decidedBy',true);if(!planIds.has(r.allocationId)||r.taskId&&!tasks.has(r.taskId)||!validMonday(r.weekStart)||!['REQUESTED','APPROVED','REJECTED','CANCELLED'].includes(r.status)||!validTimestamp(r.requestedAt)||!validTimestamp(r.decidedAt,true))bad('fte.planRequest');finite(r.currentHours,'fte.planRequest.current',0,true);finite(r.requestedHours,'fte.planRequest.requested',0,true);text(r.reason,4000,'fte.planRequest.reason');text(r.decisionNote,4000,'fte.planRequest.decision',true);integer(r.version,'fte.planRequest.version');}
 const dayTotals=new Map<string,number>();
 for(const r of s.fte.actualEntries){rowId(r.id,'fte.actual.id');refs(r.memberId,members,'fte.actual.member');refs(r.createdBy,members,'fte.actual.creator');if(!validDate(r.workDate)||!WORK_TYPES.includes(r.workType)||!['DURATION','CLOCK'].includes(r.entryMode))bad('fte.actual');finite(r.actualHours,'fte.actual.hours',0,true);integer(r.version,'fte.actual.version');text(r.note,4000,'fte.actual.note',true);if(r.taskId){refs(r.taskId,tasks,'fte.actual.task');const task=s.tasks.find(t=>t.id===r.taskId)!;if(task.workType!==r.workType||!participant(r.taskId,r.memberId))bad('fte.actual.taskRelationship');}else if(r.workType!=='ADHOC'||!r.note.trim())bad('fte.actual.taskRequired');if(r.entryMode==='DURATION'){if(r.startTime||r.endTime||r.elapsedHours!==null)bad('fte.actual.durationShape');}else{const elapsed=Number(r.elapsedHours);if(!/^\d{2}:\d{2}$/.test(r.startTime)||!/^\d{2}:\d{2}$/.test(r.endTime)||r.elapsedHours===null||!Number.isFinite(elapsed)||elapsed<=0)bad('fte.actual.clockShape');if(r.actualHours>elapsed+1e-9)bad('fte.actual.clockCredit');}if(!validTimestamp(r.createdAt)||!validTimestamp(r.updatedAt))bad('fte.actual.time');const key=r.memberId+'\0'+r.workDate,day=(dayTotals.get(key)??0)+r.actualHours;if(day>24+1e-9)bad('fte.actual.dailyTotal');dayTotals.set(key,day);}
 for(const r of s.fte.weekSheets){refs(r.memberId,members,'fte.week.member');if(!validMonday(r.weekStart)||!FTE_WEEK_STATUSES.includes(r.status)||!validTimestamp(r.submittedAt,true)||!validTimestamp(r.closedAt,true))bad('fte.week');refs(r.closedBy,members,'fte.week.closedBy',true);integer(r.version,'fte.week.version');fteIds.add('fte-week:'+r.memberId+':'+r.weekStart);}
 for(const r of s.fte.ownerReviews){rowId(r.id,'fte.ownerReview.id');refs(r.memberId,members,'fte.ownerReview.member');refs(r.taskId,tasks,'fte.ownerReview.task');refs(r.ownerId,members,'fte.ownerReview.owner');if(!validMonday(r.weekStart)||!['PENDING','APPROVED','RETURNED','OVERRIDDEN'].includes(r.status)||!validTimestamp(r.decidedAt,true))bad('fte.ownerReview');integer(r.reviewedSubmissionVersion,'fte.ownerReview.submissionVersion');integer(r.version,'fte.ownerReview.version');text(r.reviewedActualHash,128,'fte.ownerReview.hash',true);text(r.comment,4000,'fte.ownerReview.comment',true);}
 for(const r of s.fte.reopenWindows){rowId(r.id,'fte.reopen.id');refs(r.memberId,members,'fte.reopen.member');refs(r.openedBy,members,'fte.reopen.openedBy');if(!validMonday(r.weekStart)||!BACKFILL_REASONS.includes(r.reasonCategory)||!validTimestamp(r.openedAt)||!validTimestamp(r.expiresAt)||!validTimestamp(r.closedAt,true)||r.expiresAt<=r.openedAt)bad('fte.reopen');text(r.reasonDetail,4000,'fte.reopen.reason');integer(r.version,'fte.reopen.version');}
 const governance=getGovernance(s),historicalFteIds=s.activity.filter(event=>['SAVE_FTE_PLAN','SAVE_FTE_ACTUAL'].includes(event.action)).map(event=>event.entityId),accessEntityIds=[...(s.access?.workspaceRoles??[]).map(row=>row.id),...(s.access?.teamMemberships??[]).map(row=>row.id),...(s.access?.projectTeams??[]).map(row=>row.id),...(s.access?.cutover?['access-cutover']:[])],provisioningEntityIds=[...(s.provisioning?['provisioning-config']:[]),...(s.provisioning?.groupMappings??[]).map(row=>row.id)],entities=new Set([...Object.values(s.automation??{}).flatMap(rows=>(rows as Array<{id:string}>).map(row=>row.id)),...(s.outcomeLinks??[]).map(row=>row.id),...s.activity.filter(event=>event.action==='LINK_OUTCOME'||event.action==='UNLINK_OUTCOME').map(event=>event.entityId),...members,...tasks,...projects,...workstreamIds,...governance.map(g=>g.id),...fteIds,...historicalFteIds,...accessEntityIds,...provisioningEntityIds,...(s.current??[]).filter(r=>r.kind==='planning').map(r=>r.entityId)]);
 for(const g of governance){parseGovernanceFields(itemFields(g));refs(g.projectId,projects,'governance.project');refs(g.ownerId,members,'governance.owner');refs(g.createdBy,members,'governance.creator');refs(g.decidedBy,members,'governance.decider',true);if(!validTimestamp(g.createdAt)||!validTimestamp(g.updatedAt)||!validTimestamp(g.decidedAt,true)||!['PROPOSED','APPROVED','REJECTED'].includes(g.outcome))bad('governance');}
 for(const a of s.activity){refs(a.actorId,members,'activity.actor');refs(a.entityId,entities,'activity.entity');text(a.action,100,'activity.action');text(a.detail,8000,'activity.detail',true);text(a.requestId,250,'activity.request',true);text(a.requestHash,128,'activity.hash',true);if(!validTimestamp(a.createdAt)||!object(a.result)||!object(a.changes)||a.result.id!==a.entityId)bad('activity');integer(a.result.version,'activity.version');}
 taskParents(s);
}
