import type {CurrentRecord,State,TeamDefinition} from './model.ts';
import type {Issue,IssueAttachment,IssueConfig,IssueFilter,IssueHistory} from './issue-model.ts';
import {defaultIssueConfig,type IssueClock} from './issue-clock.ts';
import {fail} from './validation.ts';

export interface IssueOptions {version?:string;kpiIds?:number[];teams?:TeamDefinition[]}
export interface StoredFile extends IssueAttachment {objectKey?:string;redacted?:boolean}
export type StoredHistory=IssueHistory & {releaseKey?:string};
type Core=Omit<Issue,'duplicate'|'watching'|'awaitingMe'|'permissions'|'history'|'comments'|'attachments'|'rca'|'relations'|'sla'>;
export interface StoredIssue extends Core {
 comments:Issue['comments'];attachments:StoredFile[];history:StoredHistory[];
 relations:Issue['relations'];rca:Issue['rca'];clock:IssueClock;watchers:string[]
}
export interface ReadState {version:number;filtersVersion?:number;readIds:string[];filters:IssueFilter[]}
export interface ConfigState extends IssueConfig {audit:{at:string;actorId:string;reason:string;limits:IssueConfig['limits'];defaultTeamId:string}[]}
type Group={
 issue:Core;
 'issue-comment':StoredIssue['comments'];
 'issue-attachment':StoredFile[];
 'issue-history':StoredHistory[];
 'issue-relation':Issue['relations'];
 'issue-rca':Issue['rca'];
 'issue-sla':IssueClock;
 'issue-watch':string[];
 'issue-config':ConfigState;
 'issue-read':ReadState;
};

// Current records stay separate from public activity and command replay receipts.
export function issueStore(state:State){
 const index=new Map<string,CurrentRecord>();
 for(const row of state.current??[])if(row.kind.startsWith('issue'))index.set(row.id,row);
 function get<K extends keyof Group>(kind:K,id:string):Group[K]{
  const value=index.get(kind+':'+id)?.body.document;
  if(value==null)fail('STATE_DATA','Incomplete issue record.',503);
  if(['issue-attachment','issue-watch','issue-history','issue-comment'].includes(kind)){
   const items=(value as {items:unknown}).items;
   if(!Array.isArray(items))fail('STATE_DATA','Incomplete issue record.',503);
   return structuredClone(items) as Group[K];
  }
  return structuredClone(value) as Group[K];
 }
 function put<K extends keyof Group>(kind:K,entityId:string,data:Group[K]){
  const document=Array.isArray(data)?{items:data}:data;
  const id=kind+':'+entityId;
  const prior=index.get(id);
  if(prior)prior.body={document};
  else {
   const record:CurrentRecord={id,kind,entityId,body:{document}};
   (state.current??=[]).push(record);
   index.set(id,record);
  }
 }
 function config():ConfigState {
  return index.has('issue-config:default')?get('issue-config','default'):{...structuredClone(defaultIssueConfig),audit:[]};
 }
 function personal(id:string):ReadState{
  return index.has('issue-read:'+id)?get('issue-read',id):{version:0,readIds:[],filters:[]};
 }
 function byId(id:string):Core|undefined{return index.has('issue:'+id)?get('issue',id):undefined;}
 function all():Core[]{
  return [...index.values()].filter(r=>r.kind==='issue').map(r=>get('issue',r.entityId));
 }
 function full(core:Core):StoredIssue {
  const {id}=core;
  return {...core,comments:get('issue-comment',id),attachments:get('issue-attachment',id),
   history:get('issue-history',id),relations:get('issue-relation',id),rca:get('issue-rca',id),
   clock:get('issue-sla',id),watchers:get('issue-watch',id)};
 }
 function save(row:StoredIssue){
  const {comments,attachments,history,relations,rca,clock,watchers,...core}=row;
  const id=core.id;
  put('issue',id,core);
  put('issue-comment',id,comments);
  put('issue-attachment',id,attachments);
  put('issue-history',id,history);
  put('issue-relation',id,relations);
  put('issue-rca',id,rca);
  put('issue-sla',id,clock);
  put('issue-watch',id,watchers);
 }
 return {get,put,config,personal,byId,all,full,save};
}
export type IssueStore=ReturnType<typeof issueStore>;
export type IssueCore=Core;
