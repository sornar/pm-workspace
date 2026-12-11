import {PRIORITIES,STATUSES,WORK_TYPES} from './model.ts';
import type {Command,CommandResult,Member,Priority,State,Status,WorkType} from './model.ts';
import {materializeCurrent,setCurrent} from './current-state.ts';
import {fail} from './validation.ts';
import {TASK_QUEUES} from './task-query.ts';

export type SavedViewSurface='tasks'|'fte';
export const isPreferenceCommand=(command:Command):command is Extract<Command,{type:'SAVE_VIEW'|'DELETE_VIEW'}>=>command.type==='SAVE_VIEW'||command.type==='DELETE_VIEW';
export interface SavedView {
 id:string;
 name:string;
 surface:SavedViewSurface;
 params:Record<string,string>;
 createdAt:string;
 updatedAt:string;
}
export interface UserPreferencesDocument {
 kind:'user_preferences';
 version:number;
 savedViews:SavedView[];
}

export const TASK_VIEW_KEYS=[
 'queue','search','team','workstream','owner','status','priority','project','workType','from','to','view'
] as const;
export const FTE_VIEW_KEYS=['section','week','team','workstream','member','workType'] as const;

const identifier=/^[A-Za-z0-9_-]{1,128}$/;
const date=/^\d{4}-\d{2}-\d{2}$/;
const timestamp=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

const isObject=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const validTimestamp=(value:unknown)=>typeof value==='string'&&timestamp.test(value)&&Number.isFinite(Date.parse(value));

export function sanitizeViewParams(surface:SavedViewSurface,input:Record<string,string>):Record<string,string>{
 const allowed=new Set<string>(surface==='tasks'?TASK_VIEW_KEYS:FTE_VIEW_KEYS),result:Record<string,string>={};
 for(const [key,value] of Object.entries(input)){
  if(!allowed.has(key)||typeof value!=='string'||!value||value.length>500)continue;
  if(key==='view'&&!['board','gantt','roadmap'].includes(value))continue;
  if(key==='queue'&&!TASK_QUEUES.some(queue=>queue===value))continue;
  if(key==='status'&&!STATUSES.includes(value as Status))continue;
  if(key==='priority'&&!PRIORITIES.includes(value as Priority))continue;
  if(key==='workType'&&!WORK_TYPES.includes(value as WorkType))continue;
  if(key==='section'&&!['plan','actual','requests','reviews'].includes(value))continue;
  if(['from','to','week'].includes(key)&&(!date.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value))continue;
  if(['team','workstream','owner','project','member'].includes(key)&&!identifier.test(value))continue;
  result[key]=value;
 }
 return result;
}

export function validateUserPreferencesDocument(value:unknown):value is UserPreferencesDocument {
 if(!isObject(value)||value.kind!=='user_preferences'||!Number.isSafeInteger(value.version)||Number(value.version)<0||!Array.isArray(value.savedViews)||value.savedViews.length>20)return false;
 const ids=new Set<string>();
 for(const raw of value.savedViews){
  if(!isObject(raw))return false;
  const keys=Object.keys(raw);
  if(keys.some(key=>!['id','name','surface','params','createdAt','updatedAt'].includes(key)))return false;
  if(typeof raw.id!=='string'||!identifier.test(raw.id)||ids.has(raw.id))return false;
  ids.add(raw.id);
  if(typeof raw.name!=='string'||!raw.name.trim()||raw.name.length>80)return false;
  if(raw.surface!=='tasks'&&raw.surface!=='fte')return false;
  if(!isObject(raw.params)||Object.values(raw.params).some(item=>typeof item!=='string'||item.length>500))return false;
  // Obsolete URL keys/values are preferences, not corrupt business state.
  // Reads strip them; the next successful preference command persists the clean document.
  const params=raw.params as Record<string,string>;
  if(new TextEncoder().encode(JSON.stringify(params)).byteLength>4096)return false;
  if(!validTimestamp(raw.createdAt)||!validTimestamp(raw.updatedAt)||String(raw.updatedAt)<String(raw.createdAt))return false;
 }
 return true;
}

export function getUserPreferences(state:Pick<State,'current'>,memberId:string):UserPreferencesDocument {
 const row=state.current?.find(record=>record.kind==='preferences'&&record.entityId===memberId);
 if(!row)return {kind:'user_preferences',version:0,savedViews:[]};
 const document=row.body.document;
 if(!validateUserPreferencesDocument(document))fail('STATE_DATA','Invalid persisted state: preferences document',503);
 const clean=structuredClone(document);
 clean.savedViews=clean.savedViews.map(view=>({...view,params:sanitizeViewParams(view.surface,view.params)}));
 return clean;
}

function validateCommandName(value:string):string {
 const name=typeof value==='string'?value.trim():'';
 if(!name||name.length>80)fail('VALIDATION','View name is invalid.');
 return name;
}
function validateCommandId(value:string):string {
 if(typeof value!=='string'||!identifier.test(value))fail('VALIDATION','Saved-view ID is invalid.');
 return value;
}
function validateCommandSurface(value:unknown):SavedViewSurface {
 if(value!=='tasks'&&value!=='fte')fail('VALIDATION','Saved-view surface is invalid.');
 return value;
}
function serializedSize(params:Record<string,string>):number {
 return new TextEncoder().encode(JSON.stringify(params)).byteLength;
}

export function applyPreferenceCommand(
 state:State,
 actor:Member,
 command:Extract<Command,{type:'SAVE_VIEW'|'DELETE_VIEW'}>,
 now:string
):{result:CommandResult;detail:string;changes:Record<string,unknown>}{
 const before=getUserPreferences(state,actor.id);
 if(before.version!==command.documentVersion)fail('CONFLICT','Saved views changed. Reload before saving.',409);
 if(!state.current)state.current=materializeCurrent(state).current;
 let after:UserPreferencesDocument;
 let detail:string;
 let changedView:SavedView|undefined;

 if(command.type==='SAVE_VIEW'){
  const name=validateCommandName(command.name),surface=validateCommandSurface(command.surface);
  const params=sanitizeViewParams(surface,command.params);
  if(serializedSize(params)>4096)fail('VALIDATION','Saved-view parameters are too large.');
  if(command.id===undefined){
   if(before.savedViews.length>=20)fail('VALIDATION','A member can save at most 20 views.');
   const view:SavedView={id:`view_${crypto.randomUUID()}`,name,surface,params,createdAt:now,updatedAt:now};
   after={...before,version:before.version+1,savedViews:[...before.savedViews,view]};
   changedView=view;detail=`Saved view: ${name}`;
  }else{
   const id=validateCommandId(command.id),index=before.savedViews.findIndex(view=>view.id===id);
   if(index<0)fail('NOT_FOUND','Saved view not found.',404);
   const previous=before.savedViews[index];
   if(previous.surface!==surface)fail('VALIDATION','Saved-view surface cannot be changed.');
   const view:SavedView={...previous,name,params,updatedAt:now};
   const savedViews=[...before.savedViews];savedViews[index]=view;
   after={...before,version:before.version+1,savedViews};
   changedView=view;detail=`Updated saved view: ${name}`;
  }
 }else{
  const id=validateCommandId(command.id),index=before.savedViews.findIndex(view=>view.id===id);
  if(index<0)fail('NOT_FOUND','Saved view not found.',404);
  changedView=before.savedViews[index];
  after={...before,version:before.version+1,savedViews:before.savedViews.filter(view=>view.id!==id)};
  detail=`Deleted saved view: ${changedView.name}`;
 }

 if(!validateUserPreferencesDocument(after))fail('VALIDATION','Saved-view document is invalid.');
 setCurrent(state,'preferences',actor.id,{document:after});
 return {
  result:{id:actor.id,version:after.version},
  detail,
  changes:{preferences:structuredClone(after),savedView:structuredClone(changedView)}
 };
}
