import {accessEnforced,actorScope,canReadMember,canReadProject,canReadTask,workspaceAdmin,type ActorScope} from './access.ts';
import {DEFAULT_TEAMS,type Member,type State} from './model.ts';
import {fail} from './validation.ts';
import type {FeatureStage,IssuePermissions,IssueRelations,IssueStatus} from './issue-model.ts';
import type {IssueCore,IssueOptions,IssueStore,StoredIssue} from './issue-records.ts';

export const terminal=(issue:IssueCore)=>['CLOSED','CANCELLED','REJECTED'].includes(issue.status);
export const teamPm=(scope:ActorScope,team:string)=>scope.teamRoles.get(team)==='TEAM_PM';

const stages:Record<FeatureStage,FeatureStage[]>={
 SUBMITTED:['UNDER_REVIEW'],UNDER_REVIEW:['REJECTED','DEFERRED','APPROVED'],
 REJECTED:[],DEFERRED:['UNDER_REVIEW'],APPROVED:['BACKLOG'],BACKLOG:['IN_DEVELOPMENT'],
 IN_DEVELOPMENT:['TESTING'],TESTING:['IN_DEVELOPMENT'],RELEASED:[]
};
function transitions(issue:IssueCore,actorId:string,manage:boolean,work:boolean){
 const next:IssueStatus[]=[];
 const reporter=issue.reporterId===actorId;
 if(issue.status==='CANCELLED'||issue.status==='REJECTED')return next;
 if(issue.status==='RESOLVED'||issue.status==='CLOSED'){
  if(reporter||manage){
   if(issue.status==='RESOLVED')next.push('CLOSED');
   next.push('REOPENED');
  }
  return next;
 }
 if(work){
  if(issue.status==='OPEN')next.push('ACKNOWLEDGED');
  else {
   if(issue.status!=='IN_PROGRESS')next.push('IN_PROGRESS');
   if(issue.status!=='PENDING')next.push('PENDING');
   if(!issue.feature&&!(issue.type==='BUG'&&issue.targetVersion))next.push('RESOLVED');
  }
 }
 if(manage&&!issue.feature)next.push('REJECTED');
 if(manage||(reporter&&!issue.acknowledgedAt))next.push('CANCELLED');
 return next;
}

export function issueAccess(state:State,actor:Member,options:IssueOptions={}){
 const active=state.members.filter(m=>m.active);
 const scopes=new Map(active.map(m=>[m.id,actorScope(state.access,m)]));
 const scope=scopes.get(actor.id);
 if(!scope||!actor.active)fail('FORBIDDEN','Active membership required.',403);
 const me=scope;
 const admin=workspaceAdmin(me);
 const teams=(options.teams??DEFAULT_TEAMS).filter(team=>team.active);
 const memberIds=active.filter(m=>canReadMember(state,me,m.id)).map(m=>m.id);
 const canJoin=(s:ActorScope,t:string)=>s.visibleTeamIds.has(t)||workspaceAdmin(s);
 const teamIds=teams.filter(t=>canJoin(me,t.id)).map(t=>t.id);
 function reportTeamIds(defaultTeamId:string){
  if(teamIds.length)return teamIds;
  return [teams.find(t=>t.id===defaultTeamId)?.id??teams[0]?.id].filter((v):v is string=>Boolean(v));
 }
 function assigned(issue:IssueCore,s:ActorScope=me){
  return issue.assigneeId===s.memberId&&(!accessEnforced(state)||canJoin(s,issue.teamId));
 }
 function activeAssignee(issue:IssueCore){
  const s=scopes.get(issue.assigneeId);
  return s&&assigned(issue,s)?s.memberId:'';
 }
 function canRead(issue:IssueCore,s:ActorScope=me){
  if(issue.reporterId===s.memberId||teamPm(s,issue.teamId))return true;
  if(assigned(issue,s))return true;
  if(issue.confidential)return issue.participantIds.includes(s.memberId);
  return canJoin(s,issue.teamId);
 }
 function manager(issue:IssueCore,s:ActorScope=me){
  return canRead(issue,s)&&(workspaceAdmin(s)||teamPm(s,issue.teamId));
 }
 function internal(issue:IssueCore,s:ActorScope=me){
  return assigned(issue,s)||manager(issue,s);
 }
 function recipients(issue:IssueCore,privateNote=false){
  return [...scopes.values()].filter(s=>canRead(issue,s)&&(!privateNote||internal(issue,s))).map(s=>s.memberId);
 }
 function candidateIds(issue:IssueCore){
  return memberIds.filter(id=>{
   const s=scopes.get(id)!;
   return canJoin(s,issue.teamId)||(!accessEnforced(state)&&!s.visibleTeamIds.size);
  });
 }
 function dispatch(issue:Pick<IssueCore,'type'|'teamId'|'confidential'>){
  const all=[...scopes.values()].sort((a,b)=>a.memberId.localeCompare(b.memberId));
  const pm=all.find(s=>teamPm(s,issue.teamId));
  const administrator=all.find(workspaceAdmin);
  // A confidential report must never grant access solely on a global role.
  if(issue.confidential)return pm?.memberId??'';
  return ((issue.type==='OPERATION'?pm:administrator)??pm??administrator)?.memberId??'';
 }
 function permissions(issue:IssueCore):IssuePermissions{
  if(!canRead(issue))return {manage:false,work:false,edit:false,comment:false,attach:false,internal:false,redact:false,
   transitions:[],featureStages:[],assigneeIds:[],mentionIds:[],internalMentionIds:[]};
  const manage=manager(issue),work=internal(issue);
  const comment=!terminal(issue)&&!issue.redacted&&(work||me.memberId===issue.reporterId||
   (issue.confidential&&issue.participantIds.includes(me.memberId)));
  return {manage,work,edit:me.memberId===issue.reporterId&&!issue.acknowledgedAt&&!terminal(issue)&&!issue.redacted,
   comment,attach:comment,internal:work,redact:admin&&canRead(issue),
   transitions:transitions(issue,me.memberId,manage,work),
   featureStages:manage&&issue.feature&&!terminal(issue)?[...stages[issue.feature.stage]]:[],
   assigneeIds:manage?candidateIds(issue):[],mentionIds:recipients(issue).filter(id=>memberIds.includes(id)),
   internalMentionIds:work?recipients(issue,true).filter(id=>memberIds.includes(id)):[]};
 }
 const readableProject=(id:string)=>state.projects.some(p=>p.id===id&&canReadProject(state,me,p));
 const readableTask=(id:string)=>state.tasks.some(t=>t.id===id&&canReadTask(state,me,t));
 const readableKpi=(id:number)=>options.kpiIds?.includes(id)===true;
 function relations(row:StoredIssue,store:IssueStore):IssueRelations{
  const {projectId,taskIds,kpiIds,duplicateOf}=row.relations;
  const master=store.byId(duplicateOf);
  return {projectId:readableProject(projectId)?projectId:'',taskIds:taskIds.filter(readableTask),
   kpiIds:kpiIds.filter(readableKpi),duplicateOf:master&&canRead(master)?duplicateOf:''};
 }
 const visibleMembers=new Set(memberIds);
 const visibleId=(id:string)=>visibleMembers.has(id)?id:'';
 return {me,admin,teams,reportTeamIds,memberIds,scopes,canRead,manager,internal,recipients,dispatch,permissions,
  assigned,activeAssignee,visibleId,
  relations,readableProject,readableTask,readableKpi};
}
export type IssueAccess=ReturnType<typeof issueAccess>;
