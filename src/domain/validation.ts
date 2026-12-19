import {parseUpload} from './upload-command.ts';
import {validateIssueCommand} from './issue-validation.ts';
import {validateReleaseCenterCommand} from './release-validation.ts';
import {parseAutomationCommand} from './automation.ts';
import {DESCRIPTION_MAX_LENGTH} from './limits.ts';
import {parsePlanningCommand} from './planning-validation.ts';
import {parseCalendarCommand} from './work-calendar-command.ts';
import {parseGovernanceFields} from './governance.ts';
import { PRIORITIES, STATUSES, WORK_TYPES, CAPACITY_REASONS, BACKFILL_REASONS } from './model.ts';
import {DUE_CHANGE_REASONS} from './task-schedule-model.ts';
import type { Command, Envelope, TaskFields, ProjectFields } from './model.ts';
export class DomainError extends Error {
  code: string; status: number;
  constructor(code: string, message: string, status = 400) { super(`${code}: ${message}`); this.name='DomainError'; this.code=code; this.status=status; }
}
export function fail(code: string, message: string, status = 400): never { throw new DomainError(code,message,status); }
export function record(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('VALIDATION','รูปแบบข้อมูลไม่ถูกต้อง');
  return value as Record<string,unknown>;
}
function keys(value: Record<string,unknown>, allowed: string[], required: string[] = []) {
  if(Object.keys(value).some(k=>!allowed.includes(k)) || required.some(k=>!Object.hasOwn(value,k))) fail('VALIDATION','มีข้อมูลที่ไม่รองรับหรือข้อมูลจำเป็นไม่ครบ');
}
// Tabs and line breaks are the only C0 controls allowed inside text.
function hasInvalidControl(value:string):boolean {
  for(let i=0;i<value.length;i++){
    const code=value.charCodeAt(i);
    if(code<32 && code!==9 && code!==10 && code!==13)return true;
  }
  return false;
}
export function text(value: unknown, label: string, max = 180, empty = false): string {
  if(typeof value !== 'string') fail('VALIDATION',`กรุณาระบุ${label}`);
  const v=value.trim();
  if((!v && !empty) || v.length>max || hasInvalidControl(v)) fail('VALIDATION',`${label}ไม่ถูกต้องหรือยาวเกิน ${max} ตัวอักษร`);
  return v;
}
export function identifier(value: unknown): string { const v=text(value,'รหัส',128);if(!/^[A-Za-z0-9_-]+$/.test(v))fail('VALIDATION','รหัสไม่ถูกต้อง');return v; }
export function dateOnly(value: unknown): string {
 const v=text(value,'วันที่',10,true);if(!v)return '';
 const parsed=new Date(`${v}T00:00:00Z`);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==v)fail('VALIDATION','วันที่ไม่ถูกต้อง');return v;
}
function choice<T extends string>(value: unknown, options: readonly T[]): T { if(typeof value!=='string' || !options.includes(value as T))fail('VALIDATION','ค่าที่เลือกไม่ถูกต้อง');return value as T; }
function bool(value: unknown): boolean { if(typeof value!=='boolean')fail('VALIDATION','ค่าต้องเป็นจริงหรือเท็จ');return value; }
function version(value: unknown): number { if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)fail('VALIDATION','เวอร์ชันไม่ถูกต้อง');return value; }
function positiveHours(value:unknown,label:string,nullable=false):number|null {if(nullable&&value===null)return null;if(typeof value!=='number'||!Number.isFinite(value)||value<=0||value>100000)fail('VALIDATION',`${label} must be a positive number.`);return value;}
function nonNegativeHours(value:unknown,label:string):number {if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>100000)fail('VALIDATION',`${label} must be zero or a positive number.`);return value;}
function identifiers(value:unknown,label:string):string[]{if(!Array.isArray(value)||value.length>500)fail('VALIDATION',`${label} is invalid.`);return [...new Set(value.map(identifier))].sort();}
function nullableVersion(value:unknown):number|null{return value===null?null:version(value);}
function timestamp(value:unknown,label:string):string {const raw=text(value,label,80);const parsed=Date.parse(raw);if(!Number.isFinite(parsed)||!/(?:Z|[+-]\d{2}:\d{2})$/.test(raw))fail('VALIDATION',`${label} is not a valid timestamp.`);return new Date(parsed).toISOString();}
function taskFields(value: unknown, patch=false): Partial<TaskFields> {
 const o=record(value);keys(o,['title','description','workstream','projectId','ownerId','priority','plannedStartDate','dueDate','requiresReview','workType','estimatedHours'],patch?[]:['title','workstream','workType','estimatedHours']);
 if(patch&&!Object.keys(o).length)fail('VALIDATION','ไม่มีข้อมูลที่แก้ไข');
 const result: Partial<TaskFields>={};
 if(Object.hasOwn(o,'title'))result.title=text(o.title,'ชื่องาน');
 if(Object.hasOwn(o,'description'))result.description=text(o.description,'รายละเอียด',DESCRIPTION_MAX_LENGTH,true);
 if(Object.hasOwn(o,'workstream'))result.workstream=identifier(o.workstream);
 if(Object.hasOwn(o,'projectId'))result.projectId=o.projectId===''?'':identifier(o.projectId);
 if(Object.hasOwn(o,'ownerId'))result.ownerId=identifier(o.ownerId);
 if(Object.hasOwn(o,'priority'))result.priority=choice(o.priority,PRIORITIES);
 if(Object.hasOwn(o,'plannedStartDate'))result.plannedStartDate=dateOnly(o.plannedStartDate);
 if(Object.hasOwn(o,'dueDate'))result.dueDate=dateOnly(o.dueDate);
 if(Object.hasOwn(o,'requiresReview'))result.requiresReview=bool(o.requiresReview);
 if(Object.hasOwn(o,'workType'))result.workType=choice(o.workType,WORK_TYPES);
 if(Object.hasOwn(o,'estimatedHours'))result.estimatedHours=positiveHours(o.estimatedHours,'Estimated hours',patch);
 return result;
}
function projectFields(value: unknown,patch=false): Partial<ProjectFields> {
 const o=record(value);keys(o,['title','description','ownerId','startDate','dueDate'],patch?[]:['title','ownerId']);
 if(patch&&!Object.keys(o).length)fail('VALIDATION','ไม่มีข้อมูลที่แก้ไข');
 const result: Partial<ProjectFields>={};
 if(Object.hasOwn(o,'title'))result.title=text(o.title,'ชื่อโปรเจกต์');
 if(Object.hasOwn(o,'description'))result.description=text(o.description,'รายละเอียด',DESCRIPTION_MAX_LENGTH,true);
 if(Object.hasOwn(o,'ownerId'))result.ownerId=identifier(o.ownerId);
 if(Object.hasOwn(o,'startDate'))result.startDate=dateOnly(o.startDate);
 if(Object.hasOwn(o,'dueDate'))result.dueDate=dateOnly(o.dueDate);
 return result;
}
export function parseEnvelope(value: unknown): Envelope {
 const e=record(value);keys(e,['requestId','command'],['requestId','command']);
 const requestId=identifier(e.requestId),c=record(e.command);const type=text(c.type,'คำสั่ง',40);let command: Command;
 const base=()=>({id:identifier(c.id),version:version(c.version)});
 if(type.startsWith('file.'))return {requestId,command:parseUpload(c)};
 if(type.startsWith('issue.'))return {requestId,command:validateIssueCommand(c)};
 if(type.startsWith('release.'))return {requestId,command:validateReleaseCenterCommand(c)};
 if(type==='SAVE_WORK_CALENDAR')return {requestId,command:parseCalendarCommand(c)};
 const automation=parseAutomationCommand(c);if(automation)return {requestId,command:automation};
 const planning=parsePlanningCommand(c);if(planning)return {requestId,command:planning};
 switch(type){
  case 'LINK_OUTCOME':
   keys(c,['type','kpiId','targetKind','targetId'],['kpiId','targetKind','targetId']);
   if(typeof c.kpiId!=='number'||!Number.isSafeInteger(c.kpiId)||c.kpiId<1)fail('VALIDATION','Invalid KPI identifier.');
   command={type,kpiId:c.kpiId,targetKind:choice(c.targetKind,['project','task'] as const),targetId:identifier(c.targetId)};break;
  case 'UNLINK_OUTCOME':keys(c,['type','id','version'],['id','version']);command={type,...base()};break;
  case 'SAVE_VIEW':{
   keys(c,['type','documentVersion','id','name','surface','params'],['documentVersion','name','surface','params']);
   const rawParams=record(c.params);if(Object.values(rawParams).some(value=>typeof value!=='string'||value.length>500))fail('VALIDATION','Invalid saved-view parameters.');
   command={type,documentVersion:version(c.documentVersion),...(c.id===undefined?{}:{id:identifier(c.id)}),name:text(c.name,'View name',80),surface:choice(c.surface,['tasks','fte'] as const),params:Object.fromEntries(Object.entries(rawParams).map(([key,value])=>[key,value as string]))};break;
  }
  case 'DELETE_VIEW':keys(c,['type','documentVersion','id'],['documentVersion','id']);command={type,documentVersion:version(c.documentVersion),id:identifier(c.id)};break;
  case 'REQUEST_TASK_DUE_CHANGE':keys(c,['type','taskId','taskVersion','toDueDate','reasonCategory','reasonDetail'],['taskId','taskVersion','toDueDate','reasonCategory','reasonDetail']);command={type,taskId:identifier(c.taskId),taskVersion:version(c.taskVersion),toDueDate:dateOnly(c.toDueDate),reasonCategory:choice(c.reasonCategory,DUE_CHANGE_REASONS),reasonDetail:text(c.reasonDetail,'Due change reason',4000)};break;
  case 'DECIDE_TASK_DUE_CHANGE':keys(c,['type','taskId','taskVersion','requestId','requestVersion','approved','decisionNote'],['taskId','taskVersion','requestId','requestVersion','approved']);command={type,taskId:identifier(c.taskId),taskVersion:version(c.taskVersion),requestId:identifier(c.requestId),requestVersion:version(c.requestVersion),approved:bool(c.approved),decisionNote:c.decisionNote===undefined?'':text(c.decisionNote,'Decision note',4000,true)};break;
  case 'CHANGE_TASK_DUE':keys(c,['type','taskId','taskVersion','toDueDate','reasonCategory','reasonDetail'],['taskId','taskVersion','toDueDate','reasonCategory','reasonDetail']);command={type,taskId:identifier(c.taskId),taskVersion:version(c.taskVersion),toDueDate:dateOnly(c.toDueDate),reasonCategory:choice(c.reasonCategory,DUE_CHANGE_REASONS),reasonDetail:text(c.reasonDetail,'Due change reason',4000)};break;
  case 'SET_MEMBER_CAPACITY':keys(c,['type','memberId','memberVersion','hours'],['memberId','memberVersion','hours']);command={type,memberId:identifier(c.memberId),memberVersion:version(c.memberVersion),hours:nonNegativeHours(c.hours,'Capacity hours')};break;
  case 'SET_TASK_SUPPORTERS':keys(c,['type','taskId','expectedMemberIds','memberIds'],['taskId','expectedMemberIds','memberIds']);command={type,taskId:identifier(c.taskId),expectedMemberIds:identifiers(c.expectedMemberIds,'Expected supporters'),memberIds:identifiers(c.memberIds,'Supporters')};break;
  case 'SET_CAPACITY_OVERRIDE':keys(c,['type','memberId','weekStart','hours','reasonCategory','note'],['memberId','weekStart','hours','reasonCategory']);command={type,memberId:identifier(c.memberId),weekStart:dateOnly(c.weekStart),hours:nonNegativeHours(c.hours,'Capacity hours'),reasonCategory:choice(c.reasonCategory,CAPACITY_REASONS),note:c.note===undefined?'':text(c.note,'Note',4000,true)};break;
  case 'REQUEST_CAPACITY_ADJUSTMENT':keys(c,['type','weekStart','requestedHours','reasonCategory','reasonDetail'],['weekStart','requestedHours','reasonCategory']);command={type,weekStart:dateOnly(c.weekStart),requestedHours:nonNegativeHours(c.requestedHours,'Requested capacity hours'),reasonCategory:choice(c.reasonCategory,CAPACITY_REASONS),reasonDetail:c.reasonDetail===undefined?'':text(c.reasonDetail,'Reason',4000,true)};break;
  case 'DECIDE_CAPACITY_ADJUSTMENT':keys(c,['type','id','version','approved','decisionNote'],['id','version','approved']);command={type,id:identifier(c.id),version:version(c.version),approved:bool(c.approved),decisionNote:c.decisionNote===undefined?'':text(c.decisionNote,'Decision note',4000,true)};break;
  case 'CANCEL_CAPACITY_ADJUSTMENT':keys(c,['type','id','version'],['id','version']);command={type,id:identifier(c.id),version:version(c.version)};break;
  case 'SAVE_FTE_PLAN':keys(c,['type','id','expectedVersion','memberId','weekStart','workType','taskId','plannedHours'],['expectedVersion','memberId','weekStart','workType','taskId','plannedHours']);command={type,...(c.id===undefined?{}:{id:identifier(c.id)}),expectedVersion:nullableVersion(c.expectedVersion),memberId:identifier(c.memberId),weekStart:dateOnly(c.weekStart),workType:choice(c.workType,WORK_TYPES),taskId:c.taskId===''?'':identifier(c.taskId),plannedHours:positiveHours(c.plannedHours,'Planned hours')!};break;
  case 'DELETE_FTE_PLAN':keys(c,['type','id','version'],['id','version']);command={type,id:identifier(c.id),version:version(c.version)};break;
  case 'REQUEST_FTE_PLAN_ADJUSTMENT':keys(c,['type','allocationId','allocationVersion','requestedHours','reason'],['allocationId','allocationVersion','requestedHours','reason']);command={type,allocationId:identifier(c.allocationId),allocationVersion:version(c.allocationVersion),requestedHours:positiveHours(c.requestedHours,'Requested Plan hours')!,reason:text(c.reason,'Reason',4000)};break;
  case 'DECIDE_FTE_PLAN_ADJUSTMENT':keys(c,['type','id','version','approved','decisionNote'],['id','version','approved']);command={type,id:identifier(c.id),version:version(c.version),approved:bool(c.approved),decisionNote:c.decisionNote===undefined?'':text(c.decisionNote,'Decision note',4000,true)};break;
  case 'CANCEL_FTE_PLAN_ADJUSTMENT':keys(c,['type','id','version'],['id','version']);command={type,id:identifier(c.id),version:version(c.version)};break;
  case 'SAVE_FTE_ACTUAL':keys(c,['type','id','expectedVersion','memberId','workDate','workType','taskId','entryMode','startTime','endTime','actualHours','note'],['expectedVersion','memberId','workDate','workType','taskId','entryMode','startTime','endTime','actualHours']);command={type,...(c.id===undefined?{}:{id:identifier(c.id)}),expectedVersion:nullableVersion(c.expectedVersion),memberId:identifier(c.memberId),workDate:dateOnly(c.workDate),workType:choice(c.workType,WORK_TYPES),taskId:c.taskId===''?'':identifier(c.taskId),entryMode:choice(c.entryMode,['DURATION','CLOCK'] as const),startTime:text(c.startTime,'Start time',5,true),endTime:text(c.endTime,'End time',5,true),actualHours:positiveHours(c.actualHours,'Actual hours')!,note:c.note===undefined?'':text(c.note,'Note',4000,true)};break;
  case 'DELETE_FTE_ACTUAL':keys(c,['type','id','version'],['id','version']);command={type,id:identifier(c.id),version:version(c.version)};break;
  case 'OPEN_FTE_BACKFILL':keys(c,['type','memberId','weekStart','reasonCategory','reasonDetail','expiresAt'],['memberId','weekStart','reasonCategory','reasonDetail','expiresAt']);command={type,memberId:identifier(c.memberId),weekStart:dateOnly(c.weekStart),reasonCategory:choice(c.reasonCategory,BACKFILL_REASONS),reasonDetail:text(c.reasonDetail,'Reason',4000),expiresAt:timestamp(c.expiresAt,'Backfill expiry')};break;
  case 'SUBMIT_FTE_WEEK':keys(c,['type','weekStart'],['weekStart']);command={type,weekStart:dateOnly(c.weekStart)};break;
  case 'REVIEW_FTE_TASK':keys(c,['type','id','version','approved','comment'],['id','version','approved']);command={type,id:identifier(c.id),version:version(c.version),approved:bool(c.approved),comment:c.comment===undefined?'':text(c.comment,'Review comment',4000,true)};if(!command.approved&&!command.comment)fail('VALIDATION','Return comment is required.');break;
  case 'OVERRIDE_FTE_OWNER_REVIEW':keys(c,['type','id','version','reason'],['id','version','reason']);command={type,id:identifier(c.id),version:version(c.version),reason:text(c.reason,'Override reason',4000)};break;
  case 'FINALIZE_FTE_WEEK':keys(c,['type','memberId','weekStart','version','approved','comment'],['memberId','weekStart','version','approved']);command={type,memberId:identifier(c.memberId),weekStart:dateOnly(c.weekStart),version:version(c.version),approved:bool(c.approved),comment:c.comment===undefined?'':text(c.comment,'Final review comment',4000,true)};if(!command.approved&&!command.comment)fail('VALIDATION','Return comment is required.');break;
  case 'CREATE_GOVERNANCE':keys(c,['type','fields'],['fields']);command={type,fields:parseGovernanceFields(c.fields)};break;
  case 'UPDATE_GOVERNANCE':keys(c,['type','id','version','fields'],['id','version','fields']);command={type,...base(),fields:parseGovernanceFields(c.fields)};break;
  case 'DECIDE_GOVERNANCE':keys(c,['type','id','version','outcome','rationale'],['id','version','outcome','rationale']);command={type,...base(),outcome:choice(c.outcome,['APPROVED','REJECTED'] as const),rationale:text(c.rationale,'rationale',4000)};break;
  case 'CREATE_SUBTASK':keys(c,['type','parentId','parentVersion','fields'],['parentId','parentVersion','fields']);command={type,parentId:identifier(c.parentId),parentVersion:version(c.parentVersion),fields:taskFields(c.fields) as TaskFields};break;
  case 'CREATE_TASK':keys(c,['type','fields'],['fields']);command={type,fields:taskFields(c.fields) as TaskFields};break;
  case 'UPDATE_TASK':keys(c,['type','id','version','patch'],['id','version','patch']);command={type,...base(),patch:taskFields(c.patch,true)};break;
  case 'TRANSITION_TASK':keys(c,['type','id','version','status'],['id','version','status']);command={type,...base(),status:choice(c.status,STATUSES)};break;
  case 'APPROVE_TASK':keys(c,['type','id','version','feedback'],['id','version']);command={type,...base(),feedback:c.feedback===undefined?'':text(c.feedback,'ข้อเสนอแนะ',4000,true)};break;
  case 'RETURN_TASK':keys(c,['type','id','version','feedback'],['id','version','feedback']);command={type,...base(),feedback:text(c.feedback,'ข้อเสนอแนะ',4000)};break;
  case 'ADD_UPDATE':keys(c,['type','id','kind','message'],['id','kind','message']);command={type,id:identifier(c.id),kind:choice(c.kind,['PROGRESS','BLOCKER','FOLLOW_UP'] as const),message:text(c.message,'ข้อความ',4000)};break;
  case 'SET_LINKS':{
   keys(c,['type','id','version','taskIds','expectedTaskIds'],['id','version','taskIds']);
   if(c.expectedTaskIds!==undefined&&(!Array.isArray(c.expectedTaskIds)||c.expectedTaskIds.length>20000))fail('VALIDATION','Invalid original links');
   if(!Array.isArray(c.taskIds)||c.taskIds.length>30)fail('VALIDATION','เชื่อมโยงงานได้ไม่เกิน 30 งานต่อครั้ง');
   command={type,...base(),taskIds:[...new Set(c.taskIds.map(identifier))],...(c.expectedTaskIds!==undefined?{expectedTaskIds:[...new Set((c.expectedTaskIds as unknown[]).map(identifier))]}:{})};break;
  }
  case 'CREATE_PROJECT':keys(c,['type','fields','teamId'],['fields']);command={type,fields:projectFields(c.fields) as ProjectFields,...(c.teamId===undefined?{}:{teamId:identifier(c.teamId)})};break;
  case 'UPDATE_PROJECT':keys(c,['type','id','version','patch'],['id','version','patch']);command={type,...base(),patch:projectFields(c.patch,true)};break;
  case 'ARCHIVE_PROJECT':keys(c,['type','id','version','archived'],['id','version','archived']);command={type,...base(),archived:bool(c.archived)};break;
  case 'INVITE_MEMBER':{
   keys(c,['type','name','email','role'],['name','email','role']);const email=text(c.email,'อีเมล',254).toLowerCase();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('VALIDATION','อีเมลไม่ถูกต้อง');
   command={type,name:text(c.name,'ชื่อ',100),email,role:choice(c.role,['PM','MEMBER'] as const)};break;
  }
  case 'SET_WORKSTREAM_ACTIVE':keys(c,['type','id','version','active'],['id','version','active']);command={type,...base(),active:bool(c.active)};break;
  case 'CREATE_WORKSTREAM':keys(c,['type','teamId','name','description'],['teamId','name']);command={type,teamId:identifier(c.teamId),name:text(c.name,'ชื่อกลุ่มงาน',100),description:c.description===undefined?'':text(c.description,'คำอธิบาย',1000,true)};break;
  case 'UPDATE_WORKSTREAM':keys(c,['type','id','version','name','description'],['id','version','name']);command={type,...base(),name:text(c.name,'ชื่อกลุ่มงาน',100),description:c.description===undefined?undefined:text(c.description,'คำอธิบาย',1000,true)};break;
  case 'REVIEW_SIGNUP':keys(c,['type','id','version','approved'],['id','version','approved']);command={type,...base(),approved:bool(c.approved)};break;
  case 'SET_MEMBER_TEAM_ROLE':keys(c,['type','memberId','teamId','expectedVersion','role','active'],['memberId','teamId','expectedVersion','role','active']);command={type,memberId:identifier(c.memberId),teamId:identifier(c.teamId),expectedVersion:nullableVersion(c.expectedVersion),role:choice(c.role,['TEAM_PM','TEAM_MEMBER'] as const),active:bool(c.active)};break;
  case 'SET_PROJECT_TEAMS':keys(c,['type','projectId','expectedTeamIds','teamIds'],['projectId','expectedTeamIds','teamIds']);command={type,projectId:identifier(c.projectId),expectedTeamIds:identifiers(c.expectedTeamIds,'Expected Project Teams'),teamIds:identifiers(c.teamIds,'Project Teams')};break;
  case 'SET_ACCESS_CUTOVER_MODE':keys(c,['type','version','mode'],['version','mode']);command={type,version:version(c.version),mode:choice(c.mode,['COMPATIBILITY','ENFORCED'] as const)};break;
  case 'SET_PROVISIONING_MODE':keys(c,['type','version','expectedMode','mode','confirmed'],['version','expectedMode','mode','confirmed']);command={type,version:version(c.version),expectedMode:choice(c.expectedMode,['MANUAL','SCIM','GOOGLE_GROUP'] as const),mode:choice(c.mode,['MANUAL','SCIM','GOOGLE_GROUP'] as const),confirmed:bool(c.confirmed)};break;
  case 'UPSERT_PROVISIONING_GROUP_MAPPING':{
   keys(c,['type','id','expectedVersion','source','externalId','displayName','role','teamId'],['expectedVersion','source','externalId','displayName','role','teamId']);
   const role=choice(c.role,['WORKSPACE_ADMIN','TEAM_PM','TEAM_MEMBER'] as const),teamId=c.teamId===null?null:identifier(c.teamId);
   if(role==='WORKSPACE_ADMIN'&&teamId!==null||role!=='WORKSPACE_ADMIN'&&teamId===null)fail('VALIDATION','Provisioning role and Team scope do not match.');
   command={type,...(c.id===undefined?{}:{id:identifier(c.id)}),expectedVersion:nullableVersion(c.expectedVersion),source:choice(c.source,['SCIM','GOOGLE_GROUP'] as const),externalId:text(c.externalId,'External Group ID',128),displayName:text(c.displayName,'Group name',180),role,teamId};break;
  }
  case 'ROTATE_SCIM_TOKEN':keys(c,['type','version','tokenIntentId'],['version','tokenIntentId']);command={type,version:version(c.version),tokenIntentId:identifier(c.tokenIntentId)};break;
  case 'UPDATE_MEMBER':keys(c,['type','id','version','name','role','active'],['id','version']);command={type,...base()};
   if(Object.hasOwn(c,'name'))command.name=text(c.name,'ชื่อ',100);
   if(Object.hasOwn(c,'role'))command.role=choice(c.role,['PM','MEMBER'] as const);
   if(Object.hasOwn(c,'active'))command.active=bool(c.active);
   if(command.name===undefined&&command.role===undefined&&command.active===undefined)fail('VALIDATION','ไม่มีข้อมูลที่แก้ไข');break;
  default:fail('VALIDATION','ไม่รองรับคำสั่งนี้');
 }
 return {requestId,command};
}


