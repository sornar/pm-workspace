import {DomainError,fail,identifier,dateOnly,record} from '../src/domain/validation.ts';
import type {BauService} from './bau-service.ts';
import type {SessionClaims} from './auth.ts';

import {normalizeBauListQuery,type BauNormalizedListQuery,type BauPageOptions} from '../src/domain/bau-view.ts';

export type Route={kind:'list';query?:BauNormalizedListQuery}|{kind:'command'}|{kind:'outcome';id:string}
 |{kind:'context';teamId:string}|{kind:'detail';id:string}|{kind:'history';id:string;query:{limit:number;offset:number}}
 |{kind:'definition-preview'}|{kind:'future-preview';id:string}
 |{kind:'preview';id:string;window:{start:string;endExclusive:string};page?:BauPageOptions};
const exact=(input:Record<string,unknown>,fields:readonly string[])=>{
 if(Object.keys(input).some(key=>!fields.includes(key)))fail('VALIDATION','Unknown BAU preview field.');
};
function previewWindow(value:unknown){
 const input=record(value);exact(input,['start','endExclusive']);
 const start=dateOnly(input.start),endExclusive=dateOnly(input.endExclusive);
 const days=(Date.parse(endExclusive)-Date.parse(start))/86400000;
 if(!start||!endExclusive||!Number.isFinite(days)||days<1||days>366)fail('VALIDATION','BAU preview window must be 1–366 days.');
 return {start,endExclusive};
}
function previewPage(value:unknown={}):BauPageOptions {
 const input=record(value);exact(input,['limit','after']);
 const limit=input.limit??12;
 if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','BAU page limit must be 1–100.');
 const after=input.after===undefined?undefined:dateOnly(input.after);
 if(after==='')fail('VALIDATION','BAU page cursor is required.');
 return {limit,...(after?{after}:{})};
}
const commandFields:Record<string,readonly string[]>={
 SAVE_BAU_SCHEDULE:['definition'],
 SET_BAU_SCHEDULE_STATE:['scheduleId','version','status'],
 OVERRIDE_BAU_OCCURRENCE:['scheduleId','version','originalRecurrenceId','changes','reason'],
 SKIP_BAU_OCCURRENCE:['scheduleId','version','originalRecurrenceId','reason'],
 CHANGE_BAU_FUTURE:['scheduleId','version','effectiveFrom','changes','reason'],
 CONFIRM_BAU_OCCURRENCES:['scheduleId','expectedVersion','previewToken','selected','catchUpReason'],
};
export async function dispatchRecurringBau(service:BauService,claims:SessionClaims,route:Route,payload?:unknown):Promise<unknown> {
 try{
  const actor=claims.uid;
  service=service.forSession(actor,claims.sub);
  if(route.kind==='list')return await service.list(actor,route.query);
  if(route.kind==='preview')return await service.preview(actor,route.id,route.window,undefined,route.page??{limit:12});
  if(route.kind==='outcome')return await service.receipt(actor,route.id);
  if(route.kind==='context')return await service.editorContext(actor,route.teamId);
  if(route.kind==='detail')return await service.detail(actor,route.id);
  if(route.kind==='history')return await service.history(actor,route.id,route.query);
  if(route.kind==='definition-preview'){
   const input=record(payload);exact(input,['definition','window','page']);
   return await service.previewDefinition(actor,input.definition,previewWindow(input.window),undefined,previewPage(input.page));
  }
  if(route.kind==='future-preview'){
   const input=record(payload);exact(input,['version','effectiveFrom','changes','window','page']);
   return await service.previewFuture(actor,route.id,input.version as number,dateOnly(input.effectiveFrom),input.changes,
    previewWindow(input.window),undefined,previewPage(input.page));
  }
  const input=record(payload);
  if(Object.keys(input).some(key=>!['requestId','command'].includes(key)))fail('VALIDATION','Unknown BAU envelope field.');
  const requestId=identifier(input.requestId),{type:kind,...command}=record(input.command);
  if(typeof kind!=='string'||!Object.hasOwn(commandFields,kind))fail('VALIDATION','Unknown BAU command.');
  if(Object.keys(command).some(key=>!commandFields[kind].includes(key)))fail('VALIDATION','Unknown BAU command field.');
  switch(kind){
   case 'SAVE_BAU_SCHEDULE':return await service.saveSchedule(actor,requestId,command.definition);
   case 'SET_BAU_SCHEDULE_STATE':return await service.setStatus(actor,requestId,identifier(command.scheduleId),command.version as number,command.status as 'ACTIVE'|'PAUSED'|'ARCHIVED');
   case 'OVERRIDE_BAU_OCCURRENCE':return await service.overrideThis(actor,requestId,identifier(command.scheduleId),command.version as number,command.originalRecurrenceId as string,command.changes,command.reason as string);
   case 'SKIP_BAU_OCCURRENCE':return await service.skipOccurrence(actor,requestId,identifier(command.scheduleId),command.version as number,command.originalRecurrenceId as string,command.reason as string);
   case 'CHANGE_BAU_FUTURE':return await service.changeFuture(actor,requestId,identifier(command.scheduleId),command.version as number,command.effectiveFrom as string,command.changes,command.reason as string);
   case 'CONFIRM_BAU_OCCURRENCES':return await service.confirm(actor,{...command,requestId});
   default:return fail('VALIDATION','Unknown BAU command.');
  }
 }catch(error){
  if(error instanceof DomainError)throw error;
  throw Object.assign(new DomainError('DEPENDENCY_UNAVAILABLE','Recurring BAU is unavailable. Check the original request result before retrying a write.',503),
   route.kind==='command'?{outcome:'unknown'}:{});
 }
}
export function recurringBauRoute(method:string,url:URL):Route {
 const suffix=url.pathname.slice('/api/recurring-bau'.length),params=url.searchParams;
 const allowed=suffix===''?['teamId','ownerId','workstream','status','limit','offset']
  :suffix==='/context'?['teamId']:suffix.endsWith('/history')?['limit','offset']:suffix.endsWith('/preview')?['start','endExclusive','limit','after']:[];
 for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1||!params.get(key))fail('VALIDATION','Invalid BAU query.');
 const id=(value:string)=>{try{return identifier(decodeURIComponent(value));}catch{return fail('VALIDATION','Invalid BAU identifier.');}};
 const integer=(key:string)=>{
  const value=params.get(key);if(value===null)return undefined;
  if(!/^\d+$/.test(value))fail('VALIDATION','Invalid BAU pagination integer.');
  return Number(value);
 };
 if(suffix==='/commands'||suffix==='/definition-preview'){
  if(method!=='POST')fail('METHOD_NOT_ALLOWED','Use POST for this BAU endpoint.',405);
  return {kind:suffix==='/commands'?'command':'definition-preview'};
 }
 const future=/^\/([^/]+)\/future-preview$/.exec(suffix);
 if(future){
  if(method!=='POST')fail('METHOD_NOT_ALLOWED','Use POST for Future preview.',405);
  return {kind:'future-preview',id:id(future[1])};
 }
 if(method!=='GET')fail('METHOD_NOT_ALLOWED','Use GET for BAU reads.',405);
 if(suffix===''){
  if(!params.size)return {kind:'list'};
  return {kind:'list',query:normalizeBauListQuery({...Object.fromEntries(params),
   ...(params.has('limit')?{limit:integer('limit')}:{}),...(params.has('offset')?{offset:integer('offset')}:{})})};
 }
 if(suffix==='/context')return {kind:'context',teamId:identifier(params.get('teamId'))};
 if(suffix.startsWith('/outcome/'))return {kind:'outcome',id:id(suffix.slice('/outcome/'.length))};
 const match=/^\/([^/]+)\/preview$/.exec(suffix);
 if(match){
  const window=previewWindow({start:params.get('start'),endExclusive:params.get('endExclusive')});
  const page=params.has('limit')||params.has('after')?previewPage({limit:integer('limit'),...(params.has('after')?{after:params.get('after')}:{})}):undefined;
  return {kind:'preview',id:id(match[1]),window,...(page?{page}:{})};
 }
 const history=/^\/([^/]+)\/history$/.exec(suffix);
 if(history){
  const {limit,offset}=normalizeBauListQuery({limit:integer('limit')??20,offset:integer('offset')??0});
  return {kind:'history',id:id(history[1]),query:{limit,offset}};
 }
 const detail=/^\/([^/]+)$/.exec(suffix);
 if(detail)return {kind:'detail',id:id(detail[1])};
 return fail('NOT_FOUND','Unknown BAU endpoint.',404);
}
