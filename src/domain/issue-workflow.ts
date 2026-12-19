import {fail} from './validation.ts';
import {accrue} from './issue-clock.ts';
import type {IssueCommand,IssueLimits,IssuePermissions,IssueStatus} from './issue-model.ts';
import type {StoredIssue,StoredHistory} from './issue-records.ts';
import type {CalendarData} from './work-calendar.ts';

export function allow(condition:unknown):asserts condition {
 if(!condition)fail('FORBIDDEN','Not authorized for this issue action.',403);
}
export function required(value:unknown):asserts value {
 if(!value)fail('VALIDATION','Missing or invalid issue data.');
}
export function available<T>(value:T):asserts value is NonNullable<T>{
 if(!value)fail('NOT_FOUND','Issue or resource not found.',404);
}
export function checkVersion(expected:number,actual:number){
 if(expected!==actual)fail('CONFLICT','Issue changed. Refresh and try again.',409);
}
export function history(row:StoredIssue,actorId:string,at:string,action:string,reason='',notification:Partial<Pick<StoredHistory,'mentions'|'recipients'|'internal'|'releaseKey'>>={}){
 row.history.push({id:crypto.randomUUID(),actorId,action,at,reason,version:row.version,
  internal:false,mentions:[],recipients:[],...notification});
}
export function audience(row:StoredIssue,actorId:string){
 return [...new Set([row.reporterId,row.assigneeId,...row.watchers])].filter(id=>id&&id!==actorId);
}
function checkRca(row:StoredIssue){
 required(row.resolution);
 if(!['OPERATION','BUG'].includes(row.type))return;
 const {rootCause,corrective,preventive,whys}=row.rca;
 if(['CRITICAL','MAJOR'].includes(row.severity))required(rootCause&&corrective);
 if(row.severity==='CRITICAL')required(preventive&&whys.length===5&&whys.every(Boolean));
}
export function setLimits(row:StoredIssue,limits:IssueLimits,override:boolean){
 row.clock.ackMinutes=limits.ackMinutes;
 row.clock.resolutionMinutes=limits.resolutionMinutes;
 row.clock.override=override;
}

export function changeStatus(row:StoredIssue,status:IssueStatus,now:string,calendar:CalendarData,pause=false){
 const clock=row.clock;
 accrue(clock,now,calendar);
 row.status=status;
 if(!row.acknowledgedAt){
  row.acknowledgedAt=now;
  clock.ackStopped=true;
 }
 clock.paused=status==='PENDING'&&pause;
 if(status==='RESOLVED')row.resolvedAt=now;
 if(status==='CLOSED')row.closedAt=now;
 if(status==='REOPENED'){
  row.reopenCount++;
  row.closedAt='';
  row.resolvedAt='';
  row.resolution='';
  if(row.feature?.stage==='RELEASED')row.feature.stage='IN_DEVELOPMENT';
 }
 clock.stopped=['RESOLVED','CLOSED','REJECTED','CANCELLED'].includes(status)||
  Boolean(row.feature&&['REJECTED','DEFERRED','APPROVED','BACKLOG','IN_DEVELOPMENT','TESTING','RELEASED'].includes(row.feature.stage));
 if(['RESOLVED','CLOSED','REJECTED','CANCELLED'].includes(status))row.transferTeamId='';
}

export function transition(row:StoredIssue,c:Extract<IssueCommand,{type:'issue.status'}>,actorId:string,now:string,calendar:CalendarData,permissions:IssuePermissions){
 allow(permissions.transitions.includes(c.status));
 if(c.pause)required(c.status==='PENDING'&&c.reason);
 if(['REOPENED','REJECTED','CANCELLED'].includes(c.status)||(c.status==='CLOSED'&&actorId!==row.reporterId))required(c.reason);
 if(c.rca){
  required(c.status==='RESOLVED'||c.status==='CLOSED');
  row.rca=c.rca;
 }
 if(c.status==='RESOLVED'){
  required(c.resolution);
  row.resolution=c.resolution;
 }else required(!c.resolution);
 if(c.status==='CLOSED')checkRca(row);
 changeStatus(row,c.status,now,calendar,c.pause);
 history(row,actorId,now,c.status,c.reason||c.resolution,{recipients:audience(row,actorId)});
}
export function advanceFeature(row:StoredIssue,c:Extract<IssueCommand,{type:'issue.feature'}>,actorId:string,now:string,calendar:CalendarData,permissions:IssuePermissions){
 allow(permissions.featureStages.includes(c.stage));
 if(['REJECTED','DEFERRED'].includes(c.stage))required(c.reason);
 if(['APPROVED','BACKLOG','IN_DEVELOPMENT','TESTING'].includes(c.stage))required(c.value&&c.impact&&c.effort);
 if(['IN_DEVELOPMENT','TESTING'].includes(c.stage))required(c.targetVersion);
 const {stage,value,impact,effort,priority,targetVersion}=c;
 row.priority=priority;
 row.targetVersion=targetVersion;
 row.feature={stage,value,impact,effort};
 const status=stage==='REJECTED'?'REJECTED':stage==='DEFERRED'?'PENDING':stage==='UNDER_REVIEW'?'ACKNOWLEDGED':'IN_PROGRESS';
 changeStatus(row,status,now,calendar);
 history(row,actorId,now,'FEATURE_'+c.stage,c.reason,{recipients:audience(row,actorId)});
}
