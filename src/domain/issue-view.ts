import {issueAccess,teamPm,type IssueAccess} from './issue-access.ts';
import {projectClock,thresholdTime,reminderTime} from './issue-clock.ts';
import type {Issue,IssueAttachment,IssueHistory,IssueNotification,IssueView} from './issue-model.ts';
import {issueStore,type IssueOptions,type StoredFile,type StoredIssue} from './issue-records.ts';
import {getCalendar,type CalendarData} from './work-calendar.ts';
import type {Member,State} from './model.ts';

function fileMetadata(file:StoredFile,access:IssueAccess):IssueAttachment {
 const {id,name,bytes,mime,commentId,authorId,createdAt,url}=file;
 return {id,name,bytes,mime,commentId,authorId:access.visibleId(authorId),createdAt,url};
}
function historyFor(row:StoredIssue,access:IssueAccess):IssueHistory[]{
 const internal=access.internal(row);
 return row.history.filter(h=>!h.internal||internal).map(h=>{
  const {id,actorId,action,at,reason,internal,mentions,version}=h;
  return {id,actorId:access.visibleId(actorId),action,at,reason,internal,version,
   mentions:mentions.filter(id=>access.memberIds.includes(id)),recipients:[]};
 });
}
function notices(row:StoredIssue,access:IssueAccess,sla:Issue['sla'],read:Set<string>,now:string,calendar:CalendarData){
 const result:IssueNotification[]=[];
 function push(id:string,action:string,at:string){
  result.push({id,issueId:row.id,action,at,read:read.has(id)});
 }
 const id=access.me.memberId;
 for(const h of row.history){
  if(h.internal&&!access.internal(row))continue;
  if(h.action==='ASSIGNED'&&!access.assigned(row))continue;
  if(h.mentions.includes(id))push(h.id+'-mention','MENTION',h.at);
  else if(h.recipients.includes(id))push(h.id,h.action,h.at);
 }
 const manager=access.manager(row),worker=access.internal(row);
 const clock=row.clock;
 if(worker&&!clock.stopped){
  for(const [name,elapsed,limit] of [
   ['ACK',sla.ackElapsed,clock.ackMinutes],
   ['RESOLUTION',sla.resolutionElapsed,clock.resolutionMinutes]
  ] as const){
   if(name==='ACK'&&clock.ackStopped)continue;
   for(const level of [75,90,100]){
    const minutes=limit*level/100;
    if(level===100?elapsed<=minutes:elapsed<minutes)continue;
    const action='SLA_'+name+'_'+(level===100?'OVERDUE':level);
    push([row.id,row.reopenCount,action,limit].join('-'),action,thresholdTime(clock,minutes,calendar));
   }
  }
 }
 if(row.status==='RESOLVED'){
  for(const days of [3,5,7]){
   if(sla.reminderDays<days||(days===7?!manager:id!==row.reporterId))continue;
   const action=days===7?'ESCALATION_7':'REMINDER_'+days;
   const at=reminderTime(row.resolvedAt,days,calendar);
   if(Date.parse(at)<=Date.parse(now))push([row.id,row.reopenCount,action].join('-'),action,at);
  }
 }
 return result;
}

export function issueView(state:State,actor:Member,now:string,options:IssueOptions={}):IssueView{
 const store=issueStore(state),access=issueAccess(state,actor,options);
 const personal=store.personal(actor.id);
 const read=new Set(personal.readIds);
 const {version,limits,defaultTeamId}=store.config();
 const issues:Issue[]=[],notifications:IssueNotification[]=[],transfers:IssueView['transfers']=[];
 const calendar=getCalendar(state);
 for(const core of store.all()){
  // Receiving PM sees only a handoff request until acceptance. No issue contents or links.
  if(core.transferTeamId&&teamPm(access.me,core.transferTeamId)){
   transfers.push({id:core.id,version:core.version,fromTeamId:core.teamId,toTeamId:core.transferTeamId});
  }
  if(!access.canRead(core))continue;
  const row=store.full(core);
  const permissions=access.permissions(core);
  const comments=row.comments.filter(c=>!c.internal||permissions.internal).map(c=>({
   ...c,authorId:access.visibleId(c.authorId),mentions:c.mentions.filter(id=>access.memberIds.includes(id))
  }));
  const visible=new Set(comments.map(c=>c.id));
  const attachments=row.attachments.filter(f=>!f.redacted&&(!f.commentId||visible.has(f.commentId))).map(f=>fileMetadata(f,access));
  const sla=projectClock(row.clock,now,core.status==='RESOLVED'?core.resolvedAt:'',calendar);
  const assignee=access.activeAssignee(core);
  const awaitingMe=core.status==='RESOLVED'?core.reporterId===actor.id:
   !['CLOSED','REJECTED','CANCELLED'].includes(core.status)&&(assignee===actor.id||(!assignee&&permissions.manage));
  issues.push({...core,reporterId:access.visibleId(core.reporterId),assigneeId:access.visibleId(assignee),
   permissions,comments,attachments,history:historyFor(row,access),rca:row.rca,sla,
   participantIds:permissions.manage?core.participantIds.filter(id=>access.memberIds.includes(id)):[],relations:access.relations(row,store),
   duplicate:Boolean(row.relations.duplicateOf),watching:row.watchers.includes(actor.id),awaitingMe});
  notifications.push(...notices(row,access,sla,read,now,calendar));
 }
 const members=state.members.filter(m=>access.memberIds.includes(m.id)).map(({id,name})=>({id,name}));
 const reportTeamIds=access.reportTeamIds(defaultTeamId);
 const allowedTeams=new Set([...reportTeamIds,...issues.map(i=>i.teamId)]);
 const canTransfer=access.admin||[...access.me.teamRoles.values()].includes('TEAM_PM');
 const teams=access.teams.filter(t=>canTransfer||allowedTeams.has(t.id));
 return {issues,notifications:notifications.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)),
  teams,members,reportTeamIds,kpiIds:[...options.kpiIds??[]],
  config:{version,limits,defaultTeamId:allowedTeams.has(defaultTeamId)||access.admin?defaultTeamId:''},
  canConfigure:access.admin,transfers,filters:personal.filters,filtersVersion:personal.filtersVersion??0,now};
}
