import type {Command,CommandResult,Member,State} from './model.ts';
import type {ActionKind} from './action-center.ts';
import {fail,identifier,record,text} from './validation.ts';
import {emptyAutomationState,type AutomationCommand,type AutomationCommandContext,type AutomationCondition,type AutomationEffect,type AutomationRule,type IntegrationEndpoint,type PublicIntegrationEndpoint} from './automation-model.ts';
import {actorScope as deriveActorScope,can,workspaceAdmin} from './access.ts';

export const AUTOMATION_COMMANDS=['CREATE_AUTOMATION_RULE','UPDATE_AUTOMATION_RULE','DELETE_AUTOMATION_RULE','MARK_NOTIFICATION_READ','CREATE_INTEGRATION_ENDPOINT','UPDATE_INTEGRATION_ENDPOINT','DELETE_INTEGRATION_ENDPOINT','ROTATE_INTEGRATION_SECRET'] as const;
export const AUTOMATION_ACTION_KINDS:readonly ActionKind[]=['TASK_OVERDUE','TASK_BLOCKED','TASK_REVIEW','TASK_REWORK','DUE_CHANGE_REVIEW','FTE_CAPACITY_REQUEST','FTE_PLAN_REQUEST','FTE_OWNER_REVIEW','FTE_WEEK_CLOSE','GOVERNANCE_DECISION','SIGNUP_REVIEW'];
export const isAutomationCommand=(command:Command):command is AutomationCommand=>(AUTOMATION_COMMANDS as readonly string[]).includes(command.type);
export const automationState=(state:Pick<State,'automation'>)=>state.automation??emptyAutomationState();
export const publicEndpoint=(endpoint:IntegrationEndpoint):PublicIntegrationEndpoint=>{const {encryptedSecret:_,...visible}=endpoint;return structuredClone(visible);};
function keys(value:Record<string,unknown>,allowed:string[],required:string[]=allowed){if(Object.keys(value).some(key=>!allowed.includes(key))||required.some(key=>!Object.hasOwn(value,key)))fail('VALIDATION','Unsupported or missing automation fields.');}
function integer(value:unknown,min:number,max:number):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail('VALIDATION','Automation threshold or version is outside its permitted range.');return value;}
function boolean(value:unknown):boolean{if(typeof value!=='boolean')fail('VALIDATION','A boolean value is required.');return value;}
function urlText(value:unknown):string{
 const raw=text(value,'Webhook URL',2048);let url:URL;try{url=new URL(raw);}catch{fail('VALIDATION','Webhook URL must be an absolute HTTPS URL.');}
 if(url.protocol!=='https:'||url.username||url.password||url.hash)fail('VALIDATION','Webhook URL must use HTTPS without credentials or a fragment.');
 return url.toString();
}
export function parseAutomationCondition(value:unknown):AutomationCondition {
 const input=record(value);
 if(input.type==='ACTION_OPEN_FOR'){
  keys(input,['type','kinds','hours']);
  if(!Array.isArray(input.kinds)||!input.kinds.length||input.kinds.length>AUTOMATION_ACTION_KINDS.length||input.kinds.some(kind=>!AUTOMATION_ACTION_KINDS.includes(kind)))fail('VALIDATION','Choose supported action kinds.');
  return {type:'ACTION_OPEN_FOR',kinds:[...new Set(input.kinds as ActionKind[])].sort(),hours:integer(input.hours,1,720)};
 }
 if(input.type==='TASK_DUE_IN'||input.type==='TASK_OVERDUE_FOR'){
  keys(input,['type','days']);return {type:input.type,days:integer(input.days,0,input.type==='TASK_DUE_IN'?90:365)};
 }
 fail('VALIDATION','Unsupported automation condition.');
}
export function parseAutomationEffects(value:unknown):AutomationEffect[]{
 if(!Array.isArray(value)||!value.length||value.length>5)fail('VALIDATION','Choose 1–5 notification or webhook effects.');
 const effects=value.map((raw):AutomationEffect=>{
  const effect=record(raw);
  if(effect.type==='IN_APP'){
   keys(effect,['type','audience']);if(!['OWNER','PM','BOTH'].includes(String(effect.audience)))fail('VALIDATION','Invalid notification audience.');
   return {type:'IN_APP',audience:effect.audience as 'OWNER'|'PM'|'BOTH'};
  }
  if(effect.type==='WEBHOOK'){keys(effect,['type','endpointId']);return {type:'WEBHOOK',endpointId:identifier(effect.endpointId)};}
  fail('VALIDATION','Automation may only notify or emit a webhook.');
 });
 return [...new Map(effects.map(effect=>[JSON.stringify(effect),effect])).values()];
}
export function parseAutomationCommand(input:Record<string,unknown>):AutomationCommand|null {
 const type=String(input.type);if(!(AUTOMATION_COMMANDS as readonly string[]).includes(type))return null;
 const base=()=>({id:identifier(input.id),version:integer(input.version,1,2147483647)});
 switch(type){
  case 'CREATE_AUTOMATION_RULE':keys(input,['type','teamId','name','condition','effects'],['type','name','condition','effects']);return {type,teamId:input.teamId===undefined||input.teamId===null?null:identifier(input.teamId),name:text(input.name,'Rule name',100),condition:parseAutomationCondition(input.condition),effects:parseAutomationEffects(input.effects)};
  case 'UPDATE_AUTOMATION_RULE':{
   keys(input,['type','id','version','patch']);const raw=record(input.patch);keys(raw,['name','enabled','condition','effects'],[]);if(!Object.keys(raw).length)fail('VALIDATION','No rule changes supplied.');
   const patch:Partial<Pick<AutomationRule,'name'|'enabled'|'condition'|'effects'>>={};
   if(Object.hasOwn(raw,'name'))patch.name=text(raw.name,'Rule name',100);
   if(Object.hasOwn(raw,'enabled'))patch.enabled=boolean(raw.enabled);
   if(Object.hasOwn(raw,'condition'))patch.condition=parseAutomationCondition(raw.condition);
   if(Object.hasOwn(raw,'effects'))patch.effects=parseAutomationEffects(raw.effects);
   return {type,...base(),patch};
  }
  case 'DELETE_AUTOMATION_RULE':case 'MARK_NOTIFICATION_READ':case 'DELETE_INTEGRATION_ENDPOINT':keys(input,['type','id','version']);return {type,...base()};
  case 'CREATE_INTEGRATION_ENDPOINT':keys(input,['type','name','url','secretIntentId']);return {type,name:text(input.name,'Endpoint name',100),url:urlText(input.url),secretIntentId:identifier(input.secretIntentId)};
  case 'ROTATE_INTEGRATION_SECRET':keys(input,['type','id','version','secretIntentId']);return {type,...base(),secretIntentId:identifier(input.secretIntentId)};
  case 'UPDATE_INTEGRATION_ENDPOINT':{
   keys(input,['type','id','version','patch']);const raw=record(input.patch);keys(raw,['name','url','active'],[]);if(!Object.keys(raw).length)fail('VALIDATION','No endpoint changes supplied.');
   const patch:Partial<Pick<IntegrationEndpoint,'name'|'url'|'active'>>={};
   if(Object.hasOwn(raw,'name'))patch.name=text(raw.name,'Endpoint name',100);
   if(Object.hasOwn(raw,'url'))patch.url=urlText(raw.url);
   if(Object.hasOwn(raw,'active'))patch.active=boolean(raw.active);
   return {type,...base(),patch};
  }
 }
 return null;
}

export function applyAutomationCommand(state:State,actor:Member,command:AutomationCommand,now:string,context:AutomationCommandContext={}):{result:CommandResult;detail:string;changes:Record<string,unknown>}{
 if(!actor.active)fail('FORBIDDEN','An active workspace account is required.',403);
 const data=state.automation??=emptyAutomationState();
 const revision=(row:{version:number},version:number)=>{if(row.version!==version)fail('CONFLICT','Automation settings changed. Reload before saving.',409);};
 const endpoints=(effects:AutomationEffect[])=>{for(const effect of effects)if(effect.type==='WEBHOOK'&&!data.endpoints.some(endpoint=>endpoint.id===effect.endpointId&&!endpoint.deletedAt))fail('NOT_FOUND','The selected webhook endpoint is unavailable.',404);};
 if(command.type==='MARK_NOTIFICATION_READ'){
  const notification=data.notifications.find(row=>row.id===command.id);if(!notification)fail('NOT_FOUND','Notification unavailable.',404);
  if(notification.recipientId!==actor.id)fail('FORBIDDEN','Notifications are private to their recipient.',403);
  revision(notification,command.version);notification.readAt=now;notification.version++;
  return {result:{id:notification.id,version:notification.version},detail:'Marked a personal notification read',changes:{read:true}};
 }
 const scope=context.actorScope??deriveActorScope(state.access,actor);
 const mayManageRule=(teamId:string|null)=>teamId===null?workspaceAdmin(scope):can(scope,'automation.manage',teamId);
 if(command.type==='CREATE_AUTOMATION_RULE'){
  const teamId=command.teamId??null;if(!mayManageRule(teamId))fail('FORBIDDEN','You can administer automation only within your assigned Team scope.',403);
  if(data.rules.filter(rule=>!rule.deletedAt).length>=50)fail('LIMIT','A workspace can have at most 50 automation rules.',409);
  endpoints(command.effects);
  const rule:AutomationRule={id:'rule_'+globalThis.crypto.randomUUID(),teamId,name:command.name,condition:structuredClone(command.condition),effects:structuredClone(command.effects),enabled:false,version:1,createdBy:actor.id,createdAt:now,updatedAt:now,deletedAt:null};
  data.rules.push(rule);return {result:{id:rule.id,version:1},detail:'Created disabled automation rule: '+rule.name,changes:{rule:structuredClone(rule)}};
 }
 if(command.type==='UPDATE_AUTOMATION_RULE'||command.type==='DELETE_AUTOMATION_RULE'){
  const rule=data.rules.find(row=>row.id===command.id&&!row.deletedAt);if(!rule)fail('NOT_FOUND','Automation rule unavailable.',404);
  if(!mayManageRule(rule.teamId))fail('FORBIDDEN','You can administer automation only within your assigned Team scope.',403);
  revision(rule,command.version);
  if(command.type==='DELETE_AUTOMATION_RULE'){rule.enabled=false;rule.deletedAt=now;}
  else{if(command.patch.effects)endpoints(command.patch.effects);Object.assign(rule,structuredClone(command.patch));}
  rule.version++;rule.updatedAt=now;
  return {result:{id:rule.id,version:rule.version},detail:(command.type==='DELETE_AUTOMATION_RULE'?'Deleted automation rule: ':'Updated automation rule: ')+rule.name,changes:{rule:structuredClone(rule)}};
 }
 if(!workspaceAdmin(scope))fail('FORBIDDEN','Only a Workspace Admin can administer integration endpoints.',403);
 const secret=(intentId:string,endpointId:string)=>{
  const prepared=context.preparedSecrets?.get(intentId);if(prepared)return prepared;
  const intent=data.secretIntents.find(row=>row.id===intentId&&row.actorId===actor.id&&!row.consumedBy&&Date.parse(row.expiresAt)>Date.parse(now));
  if(!intent)fail('SECRET_INTENT_EXPIRED','Prepare a new secret before saving. No endpoint was changed.',409);
  intent.consumedBy=endpointId;return intent.encryptedSecret;
 };
 if(command.type==='CREATE_INTEGRATION_ENDPOINT'){
  if(data.endpoints.filter(endpoint=>!endpoint.deletedAt).length>=50)fail('LIMIT','A workspace can have at most 50 webhook endpoints.',409);
  if(!context.validatedWebhookUrls?.has(command.url))fail('WEBHOOK_URL_UNVERIFIED','Webhook URL could not be verified.',409);
  const id='endpoint_'+globalThis.crypto.randomUUID(),encryptedSecret=secret(command.secretIntentId,id);
  const endpoint:IntegrationEndpoint={id,name:command.name,url:command.url,encryptedSecret,active:true,version:1,createdBy:actor.id,createdAt:now,updatedAt:now,deletedAt:null};
  data.endpoints.push(endpoint);
  return {result:{id,version:1},detail:'Created webhook endpoint: '+endpoint.name,changes:{endpointId:id,secretPrepared:true}};
 }
 const endpoint=data.endpoints.find(row=>row.id===command.id&&!row.deletedAt);if(!endpoint)fail('NOT_FOUND','Webhook endpoint unavailable.',404);
 revision(endpoint,command.version);
 if(command.type==='DELETE_INTEGRATION_ENDPOINT'){endpoint.active=false;endpoint.deletedAt=now;}
 else if(command.type==='ROTATE_INTEGRATION_SECRET')endpoint.encryptedSecret=secret(command.secretIntentId,endpoint.id);
 else if(command.type==='UPDATE_INTEGRATION_ENDPOINT'){
  if(command.patch.url&&!context.validatedWebhookUrls?.has(command.patch.url))fail('WEBHOOK_URL_UNVERIFIED','Webhook URL could not be verified.',409);
  Object.assign(endpoint,command.patch);
 }
 endpoint.version++;endpoint.updatedAt=now;
 return {result:{id:endpoint.id,version:endpoint.version},detail:'Updated webhook endpoint: '+endpoint.name,changes:{endpointId:endpoint.id,active:endpoint.active,secretRotated:command.type==='ROTATE_INTEGRATION_SECRET'}};
}

/** Private technical state is never copied into WorkspaceData or human audit payloads. */
export function validateAutomationState(state:State):void {
 if(state.automation===undefined)return;
 const invalid=():never=>fail('STATE_DATA','Invalid persisted automation state.',503);
 const data=state.automation;
 if(!data||typeof data!=='object'||Array.isArray(data))invalid();
 const names=Object.keys(emptyAutomationState());
 if(Object.keys(data).some(key=>!names.includes(key)))invalid();
 for(const name of names){
  const rows=data[name as keyof typeof data];if(!Array.isArray(rows))invalid();const ids=new Set<string>();
  for(const row of rows){if(!row||typeof row!=='object'||typeof row.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.id)||ids.has(row.id))invalid();ids.add(row.id);}
 }
 const validTime=(value:unknown)=>typeof value==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
 const validVersion=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>0;
 const members=new Set(state.members.map(member=>member.id));
 try{
  for(const rule of data.rules){
   if(!validVersion(rule.version)||!members.has(rule.createdBy)||!validTime(rule.createdAt)||!validTime(rule.updatedAt)||typeof rule.enabled!=='boolean'||rule.deletedAt!==null&&!validTime(rule.deletedAt)||rule.teamId!==null&&typeof rule.teamId!=='string')invalid();
   if(rule.teamId!==null)identifier(rule.teamId);text(rule.name,'Rule name',100);parseAutomationCondition(rule.condition);parseAutomationEffects(rule.effects);
  }
  if(data.rules.filter(rule=>!rule.deletedAt).length>50)invalid();
  for(const endpoint of data.endpoints){
   if(!validVersion(endpoint.version)||!members.has(endpoint.createdBy)||!validTime(endpoint.createdAt)||!validTime(endpoint.updatedAt)||typeof endpoint.active!=='boolean'||endpoint.deletedAt!==null&&!validTime(endpoint.deletedAt)||typeof endpoint.encryptedSecret!=='string'||!endpoint.encryptedSecret.startsWith('v1.'))invalid();
   text(endpoint.name,'Endpoint name',100);urlText(endpoint.url);
  }
  for(const note of data.notifications){if(!members.has(note.recipientId)||!validVersion(note.version)||!validTime(note.createdAt)||note.readAt!==null&&!validTime(note.readAt)||!['REMINDER','ESCALATION'].includes(note.severity)||typeof note.href!=='string'||!note.href.startsWith('/')||note.href.startsWith('//')||typeof note.title!=='string'||note.title.length>500||typeof note.summary!=='string'||note.summary.length>2000)invalid();}
  for(const intent of data.secretIntents)if(!members.has(intent.actorId)||!validTime(intent.createdAt)||!validTime(intent.expiresAt)||typeof intent.encryptedSecret!=='string'||!intent.encryptedSecret.startsWith('v1.')||intent.consumedBy!==null&&typeof intent.consumedBy!=='string')invalid();
  const unique=new Set<string>();
  for(const occurrence of data.occurrences){
   const key=JSON.stringify([occurrence.ruleId,occurrence.subjectKey,occurrence.conditionKey]);
   if(unique.has(key)||!validTime(occurrence.matchedAt)||!validTime(occurrence.lastMatchedAt)||occurrence.resolvedAt!==null&&!validTime(occurrence.resolvedAt)||!Array.isArray(occurrence.notificationIds)||!Array.isArray(occurrence.outboxIds))invalid();unique.add(key);
  }
  for(const row of data.observations)if(!validTime(row.firstSeenAt)||!validTime(row.lastSeenAt)||!validVersion(row.generation)||row.resolvedAt!==null&&!validTime(row.resolvedAt))invalid();
  for(const row of data.outbox)if(!['PENDING','DELIVERED','DEAD'].includes(row.status)||!Number.isSafeInteger(row.attempts)||row.attempts<0||row.attempts>5||!validTime(row.createdAt)||!validTime(row.nextAttemptAt)||row.deliveredAt!==null&&!validTime(row.deliveredAt)||(row.status==='DELIVERED')!==(row.deliveredAt!==null)||(row.leaseToken===null)!==(row.leaseExpiresAt===null)||row.leaseToken!==null&&(typeof row.leaseToken!=='string'||row.leaseToken.length>128)||row.leaseExpiresAt!==null&&!validTime(row.leaseExpiresAt)||row.lastStatus!==null&&(!Number.isSafeInteger(row.lastStatus)||row.lastStatus<100||row.lastStatus>599)||row.lastErrorCode!==null&&(typeof row.lastErrorCode!=='string'||row.lastErrorCode.length>80)||!row.payload||typeof row.payload!=='object'||new TextEncoder().encode(JSON.stringify(row.payload)).byteLength>65536)invalid();
  for(const row of data.runs)if(!validTime(row.startedAt)||!validTime(row.finishedAt)||!['COMPLETED','FAILED'].includes(row.status))invalid();
 }catch{invalid();}
}
