import {actorScope} from './access.ts';
import {teamPm,terminal} from './issue-access.ts';
import {issueStore,type IssueCore,type IssueStore} from './issue-records.ts';
import {audience,changeStatus,history,required} from './issue-workflow.ts';
import {getCalendar} from './work-calendar.ts';
import type {State} from './model.ts';

function eligible(store:IssueStore,issue:IssueCore,version:string){
 return !terminal(issue)&&!store.get('issue-relation',issue.id).duplicateOf&&
  (!issue.targetVersion||issue.targetVersion===version)&&(!issue.feature||issue.feature.stage==='TESTING');
}
export function releaseFixEligible(state:State,id:string,version:string){
 const store=issueStore(state),issue=store.byId(id);
 return Boolean(issue&&eligible(store,issue,version));
}
export function criticalReleaseBlockers(state:State,version:string,fixIds:string[]){
 const fixes=new Set(fixIds),store=issueStore(state);
 return store.all().filter(i=>i.severity==='CRITICAL'&&!terminal(i)&&i.status!=='RESOLVED'&&
  (i.affectedVersion===version||i.targetVersion===version)&&!store.get('issue-relation',i.id).duplicateOf&&
  !(fixes.has(i.id)&&eligible(store,i,version))).map(i=>i.id);
}

export interface VerifiedIssueRelease {version:string;issueIds:string[];rollback:boolean;at:string;build:string}
// Only these actions leave the release decision and the service clock unchanged.
// A new or unrecognized action is treated as a potentially superseding decision.
const collaboration=new Set(['WATCH','UNWATCH','COMMENT','REVISE','ATTACH']);
// Server-only trusted outbox consumer. An issue command can never set Fixed Version or Released.
export function reconcileIssueRelease(state:State,event:VerifiedIssueRelease):string[]{
 const {version,build,rollback,at}=event;
 required(version&&build&&Number.isFinite(Date.parse(at)));
 const store=issueStore(state),calendar=getCalendar(state),changed:string[]=[];
 const releaseKey=JSON.stringify([version,build]);
 const action=rollback?'ROLLED_BACK':'RELEASE_FIXED';
 for(const id of new Set(event.issueIds)){
  const core=store.byId(id);
  if(!core)continue;
  const row=store.full(core);
  const occurred=Date.parse(at),updated=Date.parse(row.updatedAt);
  if(Date.parse(row.createdAt)>occurred)continue;
  const later=row.history.filter(h=>Date.parse(h.at)>occurred);
  if(later.some(h=>!collaboration.has(h.action)))continue;
  if(updated>occurred&&!later.some(h=>Date.parse(h.at)===updated))continue;
  if(row.history.some(h=>h.releaseKey===releaseKey&&h.action===action))continue;
  const last=row.history.filter(h=>h.action==='RELEASE_FIXED').at(-1);
  if(rollback){
   if(row.fixedVersion!==version||last?.releaseKey!==releaseKey||row.rolledBack)continue;
   if(!['RESOLVED','CLOSED','REOPENED'].includes(row.status))continue;
   row.rolledBack=true;
   if(row.status!=='REOPENED')changeStatus(row,'REOPENED',at,calendar);
  }else{
   if(!eligible(store,core,version))continue;
   row.fixedVersion=version;
   row.rolledBack=false;
   row.resolution=row.resolution||'Verified release '+version;
   if(row.feature)row.feature.stage='RELEASED';
   changeStatus(row,'RESOLVED',at,calendar);
  }
  const managers=state.members.filter(m=>m.active&&teamPm(actorScope(state.access,m),row.teamId)).map(m=>m.id);
  row.version++;
  if(updated<occurred)row.updatedAt=at;
  history(row,'release-host',at,action,version,{releaseKey,recipients:[...new Set([...audience(row,''),...managers])]});
  // Event time drives the timeline and SLA. Versions retain actual commit order.
  if(later.length)row.history.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  store.save(row);
  changed.push(row.id);
 }
 return changed;
}
