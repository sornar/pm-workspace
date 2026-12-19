import {releaseMetadata,type ReleaseNote} from '../lib/release.ts';
import {issueAccess} from './issue-access.ts';
import {issueStore} from './issue-records.ts';
import {criticalReleaseBlockers,reconcileIssueRelease,releaseFixEligible} from './issues.ts';
import type {CommandResult,Member,State,TeamDefinition} from './model.ts';
import {fail} from './validation.ts';
import {validateReleaseCenterCommand,semanticVersion,issueList} from './release-validation.ts';
export {validateReleaseCenterCommand} from './release-validation.ts';

export type ReleaseCategory='FEATURE'|'IMPROVEMENT'|'FIX'|'SECURITY';
export interface LocalizedNote {title:string;description:string;highlight:string}
export interface ReleaseEdit {
 type:'release.edit';release:string;version:number;teamId:string;category:ReleaseCategory;
 th:LocalizedNote;en:LocalizedNote;image:string;issueIds:string[];
}
export type ReleaseCenterCommand=ReleaseEdit|{type:'release.dismiss';release:string};
export interface ReleaseTarget {version:string;commit:string;issueIds:string[]}
export interface TrustedReleaseEvent extends ReleaseTarget {
 eventId:string;kind:'PRODUCTION_VERIFIED'|'ROLLED_BACK';occurredAt:string;
}
interface Link {id:string;title:string}
export interface ReleaseEntry extends ReleaseNote {
 category:ReleaseCategory;status:TrustedReleaseEvent['kind']|'HISTORY'|'UNVERIFIED';
 commit:string;rollbackAt:string|null;notes:ReleaseEdit[];fixed:Link[];lost:Link[];
}
export interface ReleaseCenterView {
 releases:ReleaseEntry[];
 scopes:{id:string;name:string}[];
 linkable:(Link & {teamId:string})[];
}
export interface Announcement {version:string;en:string;th:string}

type Document=
 | {kind:'event';event:TrustedReleaseEvent;appliedIds:string[]}
 | {kind:'note';note:ReleaseEdit;editedBy:string;editedAt:string}
 | {kind:'links';parent:string;issueIds:string[]}
 | {kind:'dismissal';memberId:string;release:string;at:string};

function documents(state:State){
 const docs=new Map<string,Document>();
 for(const row of state.current??[])if(row.kind==='release')docs.set(row.entityId,row.body.document as Document);
 return docs;
}
function save(state:State,entityId:string,document:Document){
 const records=state.current??=[];
 const row=records.find(r=>r.kind==='release'&&r.entityId===entityId);
 if(row)row.body={document};
 else records.push({id:'release:'+entityId,kind:'release',entityId,body:{document}});
}
function requireMember(state:State,actor:Member){
 const member=state.members.find(m=>m.id===actor.id&&m.active);
 if(!member)fail('FORBIDDEN','Active member required',403);
 return member;
}
const versionKey=(value:string)=>value.replaceAll('.','_');
const noteKey=(release:string,team:string)=>'note_'+versionKey(release)+'_'+team;
const dismissalKey=(release:string,user:string)=>'seen_'+versionKey(release)+'_'+user;
function links(docs:Map<string,Document>,key:string){
 const doc=docs.get('links_'+key);
 return doc?.kind==='links'?doc.issueIds:[];
}
function releaseEvents(docs:Map<string,Document>,version:string){
 let fixed:string[]=[],lost:string[]=[];
 let verified:TrustedReleaseEvent|undefined,rolled:TrustedReleaseEvent|undefined;
 for(const doc of docs.values()){
  if(doc.kind!=='event'||doc.event.version!==version)continue;
  if(doc.event.kind==='PRODUCTION_VERIFIED'){verified=doc.event;fixed=doc.appliedIds;}
  else {rolled=doc.event;lost=doc.appliedIds;}
 }
 return {verified,rolled,fixed,lost};
}

export function applyReleaseCenterCommand(state:State,actor:Member,raw:ReleaseCenterCommand,now:string,catalog?:TeamDefinition[]):CommandResult {
 const member=requireMember(state,actor),cmd=validateReleaseCenterCommand(raw),docs=documents(state);
 if(!releaseMetadata.releases.some(note=>note.version===cmd.release))fail('NOT_FOUND','Release not found',404);
 if(cmd.type==='release.dismiss'){
  const id=dismissalKey(cmd.release,member.id);
  if(!docs.has(id)){
   if(releaseAnnouncement(state,member)?.version!==cmd.release)fail('CONFLICT','No active announcement',409);
   save(state,id,{kind:'dismissal',memberId:member.id,release:cmd.release,at:now});
  }
  return {id,version:1};
 }
 const {admin,me,teams,manager}=issueAccess(state,member,{teams:catalog});
 if(!admin&&(!cmd.teamId||me.teamRoles.get(cmd.teamId)!=='TEAM_PM'))fail('FORBIDDEN','Release editing requires a PM or administrator',403);
 if(cmd.teamId&&!teams.some(t=>t.id===cmd.teamId))fail('FORBIDDEN','Invalid editorial scope',403);
 const allowed=new Set(issueStore(state).all().filter(i=>manager(i)&&!i.redacted&&(!cmd.teamId||i.teamId===cmd.teamId)).map(i=>i.id));
 if(cmd.issueIds.some(id=>!allowed.has(id)))fail('FORBIDDEN','Issue link unavailable',403);
 const id=noteKey(cmd.release,cmd.teamId),previous=docs.get(id);
 if(cmd.version!==(previous?.kind==='note'?previous.note.version:0))fail('CONFLICT','Refresh before editing this release',409);
 const version=cmd.version+1;
 // An editor who cannot see a link cannot remove it, even by replacing a note.
 const retained=links(docs,id).filter(issueId=>!allowed.has(issueId));
 save(state,id,{kind:'note',note:{...cmd,issueIds:[],version},editedBy:member.id,editedAt:now});
 save(state,'links_'+id,{kind:'links',parent:id,issueIds:[...retained,...cmd.issueIds]});
 return {id,version};
}

export function releaseAnnouncement(state:State,actor:Member):Announcement|null{
 const member=requireMember(state,actor),docs=documents(state),latest=releaseMetadata.releases[0];
 const {verified,rolled}=releaseEvents(docs,latest.version);
 if(!verified||rolled||docs.has(dismissalKey(latest.version,member.id)))return null;
 if(releaseMetadata.commit!=='local'&&releaseMetadata.commit!==verified.commit)return null;
 const note=docs.get(noteKey(latest.version,''));
 return {version:latest.version,th:note?.kind==='note'?note.note.th.highlight||note.note.th.title:latest.th[0],
  en:note?.kind==='note'?note.note.en.highlight||note.note.en.title:latest.en[0]};
}

function category(version:string):ReleaseCategory{
 if(['2.9.1','2.8.2','2.8.1','2.7.1','2.6.2'].includes(version))return 'FIX';
 if(version==='2.0.1')return 'SECURITY';
 if(['2.8.0','2.7.2','2.6.1','2.6.0','2.4.1'].includes(version))return 'IMPROVEMENT';
 return 'FEATURE';
}
export function releaseCenterView(state:State,actor:Member,catalog?:TeamDefinition[]):ReleaseCenterView{
 const {admin,me:scope,teams,canRead,manager}=issueAccess(state,requireMember(state,actor),{teams:catalog}),docs=documents(state);
 const scopes=teams.filter(team=>admin||scope.teamRoles.get(team.id)==='TEAM_PM').map(({id,name})=>({id,name}));
 if(admin)scopes.unshift({id:'',name:''});
 const eligible=issueStore(state).all().filter(issue=>!issue.redacted&&canRead(issue));
 const visible=new Map(eligible.map(i=>[i.id,{id:i.id,title:i.title}]));
 const linkable=eligible.filter(i=>manager(i)).map(({id,title,teamId})=>({id,title,teamId}));
 const toLinks=(ids:string[])=>ids.flatMap(id=>visible.get(id)??[]);
 const releases=releaseMetadata.releases.map((base):ReleaseEntry=>{
  const row=releaseEvents(docs,base.version);
  const current=base.version===releaseMetadata.version;
  const matches=!current||releaseMetadata.commit==='local'||(row.verified??row.rolled)?.commit===releaseMetadata.commit;
  const {verified,rolled}=matches?row:{verified:undefined,rolled:undefined};
  const notes:ReleaseEdit[]=[];
  for(const [id,doc] of docs){
   if(doc.kind!=='note'||doc.note.release!==base.version)continue;
   if(doc.note.teamId&&!admin&&!scope.visibleTeamIds.has(doc.note.teamId))continue;
   notes.push({...doc.note,issueIds:links(docs,id).filter(issueId=>visible.has(issueId))});
  }
  return {...base,category:category(base.version),notes,
   status:rolled?'ROLLED_BACK':verified?'PRODUCTION_VERIFIED':base.version===releaseMetadata.version?'UNVERIFIED':'HISTORY',
   date:verified?.occurredAt??base.date,rollbackAt:rolled?.occurredAt??null,
   commit:verified?.commit??rolled?.commit??(base.version===releaseMetadata.version?releaseMetadata.commit:''),
   fixed:toLinks(matches?row.fixed:[]),lost:toLinks(matches?row.lost:[])};
 });
 return {releases,scopes,linkable:scopes.length?linkable:[]};
}

// Only the operator adapter calls these functions. Neither is a workspace command.
// The adapter verifies the host receipt and commits the event and issue transitions
// in the same transaction. A release ID cannot be moved to a different build.
function targetOf(target:ReleaseTarget):ReleaseTarget{
 const version=semanticVersion(target.version);
 if(typeof target.commit!=='string'||!/^[a-f0-9]{40}$/.test(target.commit))fail('VALIDATION','Exact release commit required');
 return {version,commit:target.commit,issueIds:issueList(target.issueIds).sort()};
}
export function releasePrecheck(state:State,target:ReleaseTarget){
 const candidate=targetOf(target);
 const {version,commit,issueIds}=candidate;
 const {verified,rolled}=releaseEvents(documents(state),version);
 if(rolled||verified&&(verified.commit!==commit||JSON.stringify(verified.issueIds)!==JSON.stringify(issueIds))){
  fail('CONFLICT','Release identity already used',409);
 }
 if(!verified&&issueIds.some(id=>!releaseFixEligible(state,id,version)))fail('VALIDATION','Ineligible issue for this release');
 return {...candidate,blockers:criticalReleaseBlockers(state,version,issueIds)};
}
export function reconcileRelease(state:State,raw:TrustedReleaseEvent,unpublishedFallback=false){
 const target=targetOf(raw);
 const {eventId,kind,occurredAt}=raw;
 if(typeof eventId!=='string'||!/^[a-zA-Z0-9_.:-]{1,128}$/.test(eventId)||
  (kind!=='PRODUCTION_VERIFIED'&&kind!=='ROLLED_BACK')||
  typeof occurredAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(occurredAt)||
  !Number.isFinite(Date.parse(occurredAt))||new Date(occurredAt).toISOString().slice(0,19)!==occurredAt.slice(0,19)){
  fail('VALIDATION','Invalid trusted release event');
 }
 const event={...target,eventId,kind,occurredAt},key='event_'+eventId;
 const docs=documents(state),existing=docs.get(key);
 if(existing){
  // JSONB does not preserve the order of object keys.
  if(existing.kind!=='event'||existing.event.kind!==kind||existing.event.occurredAt!==occurredAt||
    existing.event.version!==event.version||existing.event.commit!==event.commit||
    JSON.stringify(existing.event.issueIds)!==JSON.stringify(event.issueIds)){
   fail('CONFLICT','Release event identity conflict',409);
  }
  return {applied:false,version:event.version,issueIds:[] as string[]};
 }
 const {verified,rolled}=releaseEvents(docs,event.version),rollback=kind==='ROLLED_BACK';
 if(unpublishedFallback){
  if(!rollback||verified||rolled||event.issueIds.length)fail('CONFLICT','Expected a never-published candidate',409);
  save(state,key,{kind:'event',event,appliedIds:[]});
  return {applied:true,version:event.version,issueIds:[] as string[]};
 }
 if(rollback){
  if(!verified||rolled||verified.commit!==event.commit||Date.parse(occurredAt)<=Date.parse(verified.occurredAt)||
    event.issueIds.some(id=>!verified.issueIds.includes(id)))fail('CONFLICT','Rollback does not match the verified release',409);
 }else{
  if(verified||rolled)fail('CONFLICT','Release already reconciled',409);
  if(event.issueIds.some(id=>!releaseFixEligible(state,id,event.version)))fail('CONFLICT','Release links changed',409);
 }
 const issueIds=reconcileIssueRelease(state,{version:event.version,issueIds:event.issueIds,rollback,at:occurredAt,build:event.commit});
 save(state,key,{kind:'event',event,appliedIds:issueIds});
 return {applied:true,version:event.version,issueIds};
}
