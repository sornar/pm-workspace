import type {CommandResult,Member,State} from './model.ts';
import type {IssueCommand,IssueRelations} from './issue-model.ts';
import {issueAccess,teamPm,terminal,type IssueAccess} from './issue-access.ts';
import {startClock} from './issue-clock.ts';
import {addLinks,comment,redact,revise} from './issue-collaboration.ts';
import {issueStore,type IssueOptions,type IssueStore,type StoredIssue} from './issue-records.ts';
import {issueView} from './issue-view.ts';
import {validateIssueCommand} from './issue-validation.ts';
import {advanceFeature,allow,audience,available,checkVersion,history,required,setLimits,transition} from './issue-workflow.ts';
import {getCalendar} from './work-calendar.ts';

export {issueView,validateIssueCommand};
export {issueFile,attachIssueFile,issueAttachmentTarget} from './issue-collaboration.ts';
export {criticalReleaseBlockers,reconcileIssueRelease,releaseFixEligible} from './issue-release.ts';
export type {IssueOptions} from './issue-records.ts';
export type {IssueView,IssueCommand} from './issue-model.ts';

// Internal candidates only. The HTTP layer authorizes their current KPI scope
// before passing visible IDs back in options, alongside any proposed additions.
export function existingIssueKpiIds(state:State,actor:Member,id:string):number[]{
 const store=issueStore(state),core=store.byId(id);
 if(!core||terminal(core))return [];
 const access=issueAccess(state,actor);
 if(!access.canRead(core))return [];
 const {work,edit}=access.permissions(core);
 return work||edit?store.get('issue-relation',id).kpiIds:[];
}

function relate(row:StoredIssue,input:Partial<IssueRelations>,access:IssueAccess,store:IssueStore){
 const links=row.relations;
 // A scoped replace never deletes links invisible to the current editor.
 if(input.projectId!==undefined){
  required(!input.projectId||access.readableProject(input.projectId));
  if(!links.projectId||access.readableProject(links.projectId))links.projectId=input.projectId;
  else required(!input.projectId);
 }
 if(input.taskIds){
  required(input.taskIds.every(access.readableTask));
  links.taskIds=[...new Set([...links.taskIds.filter(id=>!access.readableTask(id)),...input.taskIds])];
  required(links.taskIds.length<=100);
 }
 if(input.kpiIds){
  required(input.kpiIds.every(access.readableKpi));
  links.kpiIds=[...new Set([...links.kpiIds.filter(id=>!access.readableKpi(id)),...input.kpiIds])];
  required(links.kpiIds.length<=100);
 }
 if(input.duplicateOf!==undefined){
  allow(access.manager(row));
  const existing=store.byId(links.duplicateOf);
  if(existing&&!access.canRead(existing)){
   required(!input.duplicateOf);
   return;
  }
  if(input.duplicateOf){
   const master=store.byId(input.duplicateOf);
   required(master&&master.id!==row.id&&access.canRead(master)&&!store.get('issue-relation',master.id).duplicateOf);
   required(!store.all().some(i=>store.get('issue-relation',i.id).duplicateOf===row.id));
  }
  links.duplicateOf=input.duplicateOf;
 }
}

function create(store:IssueStore,access:IssueAccess,c:Extract<IssueCommand,{type:'issue.create'}>,now:string,options:IssueOptions){
 const config=store.config();
 const allowed=access.reportTeamIds(config.defaultTeamId);
 const teamId=c.teamId||(allowed.includes(config.defaultTeamId)?config.defaultTeamId:allowed[0]);
 required(teamId&&allowed.includes(teamId));
 const number=store.all().reduce((max,i)=>Math.max(max,Number(i.id.slice(4))),0)+1;
 required(Number.isSafeInteger(number));
 const id='ISS-'+String(number).padStart(6,'0');
 const reporterId=access.me.memberId;
 const row:StoredIssue={id,version:1,title:c.title,description:c.description,type:c.issueType,severity:c.severity,
  priority:'NORMAL',status:'OPEN',reporterId,teamId,assigneeId:'',confidential:Boolean(c.confidential),participantIds:[],
  createdAt:now,updatedAt:now,acknowledgedAt:'',resolvedAt:'',closedAt:'',reopenCount:0,
  affectedVersion:c.issueType==='BUG'?options.version??'':'',targetVersion:'',fixedVersion:'',rolledBack:false,resolution:'',
  transferTeamId:'',redacted:false,relations:{projectId:'',taskIds:[],kpiIds:[],duplicateOf:''},
  feature:c.issueType==='FEATURE_REQUEST'?{stage:'SUBMITTED',value:'',impact:'',effort:''}:null,
  rca:{rootCause:'',corrective:'',preventive:'',whys:[]},clock:startClock(config.limits[c.severity],now),
  watchers:[],comments:[],history:[],attachments:[]};
 row.assigneeId=access.dispatch(row);
 relate(row,c,access,store);
 addLinks(row,c.links??[],reporterId,now);
 history(row,reporterId,now,'OPEN');
 if(row.assigneeId)history(row,reporterId,now,'ASSIGNED','',{recipients:[row.assigneeId]});
 store.save(row);
 return {id,version:row.version};
}

function triage(store:IssueStore,row:StoredIssue,c:Extract<IssueCommand,{type:'issue.triage'}>,access:IssueAccess,now:string){
 const p=access.permissions(row);
 allow(p.manage&&!terminal(row));
 const actorId=access.me.memberId;
 required(!c.assigneeId||p.assigneeIds.includes(c.assigneeId));
 const hiddenAssignee=row.assigneeId&&!access.memberIds.includes(row.assigneeId);
 const assigneeId=c.assigneeId||(hiddenAssignee?row.assigneeId:'');
 if(c.participantIds){
  required(row.confidential&&c.participantIds.every(id=>access.memberIds.includes(id)));
  const hidden=row.participantIds.filter(id=>!access.memberIds.includes(id));
  row.participantIds=[...new Set([...hidden,...c.participantIds])];
  required(row.participantIds.length<=100);
 }
 if(c.targetVersion!==undefined)row.targetVersion=c.targetVersion;
 if(c.limits){
  required(c.reason);
  const {ackMinutes,resolutionMinutes}=c.limits;
  history(row,actorId,now,'SLA_OVERRIDE',row.clock.ackMinutes+'/'+row.clock.resolutionMinutes+' → '+ackMinutes+'/'+resolutionMinutes+' · '+c.reason);
  setLimits(row,c.limits,true);
 }else if(c.severity!==row.severity&&!row.clock.override)setLimits(row,store.config().limits[c.severity],false);
 row.severity=c.severity;
 row.priority=c.priority;
 if(row.assigneeId!==assigneeId){
  row.assigneeId=assigneeId;
  history(row,actorId,now,'ASSIGNED','',{recipients:row.assigneeId?[row.assigneeId]:[]});
 }
 history(row,actorId,now,'TRIAGE',[row.severity,row.priority,c.reason].filter(Boolean).join(' · '));
}

export function applyIssueCommand(state:State,actor:Member,command:IssueCommand,now:string,options:IssueOptions={}):CommandResult{
 const c=validateIssueCommand(command);
 const store=issueStore(state),access=issueAccess(state,actor,options);
 if(c.type==='issue.create')return create(store,access,c,now,options);
 if(c.type==='issue.config'){
  allow(access.admin);
  const config=store.config();
  checkVersion(c.version,config.version);
  const {limits,defaultTeamId,reason}=c;
  required(!defaultTeamId||access.teams.some(t=>t.id===defaultTeamId));
  config.audit.push({at:now,actorId:actor.id,reason,limits,defaultTeamId});
  store.put('issue-config','default',{version:config.version+1,limits,defaultTeamId,audit:config.audit});
  return {id:'CONFIG',version:config.version+1};
 }
 if(c.type==='issue.filters'||c.type==='issue.read'){
  const data=store.personal(actor.id);
  if(c.type==='issue.filters'){
   checkVersion(c.version,data.filtersVersion??0);
   data.filters=c.filters;
   data.filtersVersion=c.version+1;
  }
  else {
   const current=new Set(issueView(state,actor,now,options).notifications.map(n=>n.id));
   data.readIds=[...new Set([...data.readIds,...c.notificationIds.filter(id=>current.has(id))])];
  }
  data.version++;
  store.put('issue-read',actor.id,data);
  return {id:actor.id,version:data.version};
 }
 const core=store.byId(c.id);
 available(core);
 if(c.type==='issue.accept')available(core.transferTeamId&&teamPm(access.me,core.transferTeamId));
 else available(access.canRead(core));
 checkVersion(c.version,core.version);
 const row=store.full(core),p=access.permissions(row);
 row.version++;
 row.updatedAt=now;
 let resultId=row.id;
 switch(c.type){
  case 'issue.edit':
   allow(p.edit);
   row.title=c.title;
   row.description=c.description;
   if(!row.clock.override)setLimits(row,store.config().limits[c.severity],false);
   row.severity=c.severity;
   history(row,actor.id,now,'EDIT');
   break;
  case 'issue.triage':
   triage(store,row,c,access,now);
   break;
  case 'issue.status':
   transition(row,c,actor.id,now,getCalendar(state),p);
   break;
  case 'issue.feature':
   advanceFeature(row,c,actor.id,now,getCalendar(state),p);
   break;
  case 'issue.watch':
   row.watchers=[...new Set([...row.watchers.filter(id=>id!==actor.id),...(c.watching?[actor.id]:[])])];
   history(row,actor.id,now,c.watching?'WATCH':'UNWATCH');
   break;
  case 'issue.relate':
   allow((p.work||p.edit)&&!terminal(row));
   relate(row,c,access,store);
   history(row,actor.id,now,c.duplicateOf?'DUPLICATE':'RELATE');
   break;
  case 'issue.comment':
   resultId=comment(row,c,actor.id,now,p);
   break;
  case 'issue.revise':
   revise(row,c,actor.id,now,p);
   break;
  case 'issue.redact':
   redact(row,c,actor.id,now,p);
   break;
  case 'issue.link':
   allow(p.attach);
   addLinks(row,[c.url],actor.id,now);
   history(row,actor.id,now,'ATTACH');
   break;
  case 'issue.transfer':
   allow(p.manage&&!terminal(row)&&!row.transferTeamId);
   required(c.teamId!==row.teamId&&access.teams.some(t=>t.id===c.teamId));
   required([...access.scopes.values()].some(s=>teamPm(s,c.teamId)));
   row.transferTeamId=c.teamId;
   history(row,actor.id,now,'TRANSFER',c.reason,{recipients:audience(row,actor.id)});
   break;
  case 'issue.accept':
   if(c.accept){
    row.teamId=row.transferTeamId;
    row.assigneeId=actor.id;
    history(row,actor.id,now,'ASSIGNED','',{recipients:[actor.id]});
   }
   row.transferTeamId='';
   history(row,actor.id,now,c.accept?'ACCEPT':'DECLINE',c.reason,{recipients:audience(row,actor.id)});
   break;
 }
 store.save(row);
 return {id:resultId,version:row.version};
}
