import {randomUUID} from 'node:crypto';
import {request as httpsRequest,type RequestOptions} from 'node:https';
import type {IntegrationEndpoint,WebhookOutboxItem} from '../src/domain/automation-model.ts';
import {DomainError} from '../src/domain/validation.ts';
import type {Repository} from './store.ts';
import {decryptIntegrationSecret,signWebhook} from './integration-secrets.ts';
import {assertWebhookPayloadSize,resolvePublicWebhookTarget,WEBHOOK_REDIRECT_MODE,WEBHOOK_TIMEOUT_MS,type DnsAddress,type DnsResolver} from './webhook-security.ts';
import {holdCutover,type KpiWriteIntent} from './write-cutover.ts';
import type {GuardedOutbox,GuardedOutboxLease,OutboxFinish} from './guarded-outbox.ts';

export interface WebhookTransportRequest {url:URL;address:DnsAddress;body:string;headers:Record<string,string>;timeoutMs:number;}
export interface WebhookTransportResponse {status:number;retryAfter:string|null;}
export type WebhookTransport=(request:WebhookTransportRequest)=>Promise<WebhookTransportResponse>;
export interface WebhookDeliverySummary {claimed:number;delivered:number;retried:number;dead:number;}
export interface WebhookOutboxOptions {resolver?:DnsResolver;transport?:WebhookTransport;batchSize?:number;leaseMs?:number;guarded?:GuardedOutbox;}
export interface WebhookOutboxDelivery {deliverDue(now?:string,parent?:KpiWriteIntent):Promise<WebhookDeliverySummary>;}

const RETRY_DELAYS_MS=[60_000,5*60_000,30*60_000,2*60*60_000] as const;
const TERMINAL_SECURITY_CODES=new Set(['VALIDATION','WEBHOOK_IP_LITERAL','WEBHOOK_PRIVATE_ADDRESS','WEBHOOK_REDIRECT','PAYLOAD_TOO_LARGE']);

export const nodeWebhookTransport:WebhookTransport=({url,address,body,headers,timeoutMs})=>new Promise((resolve,reject)=>{
 const family=address.address.includes(':')?6:4;
 const lookup:NonNullable<RequestOptions['lookup']>=((_hostname,_options,callback)=>{
  (callback as (error:NodeJS.ErrnoException|null,address:string,family:number)=>void)(null,address.address,family);
 }) as NonNullable<RequestOptions['lookup']>;
 const req=httpsRequest(url,{method:'POST',agent:false,lookup,headers:{...headers,'content-length':String(Buffer.byteLength(body,'utf8'))}},res=>{
  const raw=res.headers['retry-after'],retryAfter=Array.isArray(raw)?raw[0]??null:raw??null,status=res.statusCode??0;
  res.destroy();resolve({status,retryAfter});
 });
 req.setTimeout(timeoutMs,()=>req.destroy(Object.assign(new Error('Webhook request timed out.'),{code:'WEBHOOK_TIMEOUT'})));
 req.once('error',reject);req.end(body);
});

function retryAfterTime(value:string|null,nowMs:number):number|null{
 if(!value)return null;
 if(/^\d+$/.test(value)){const seconds=Number(value);return Number.isSafeInteger(seconds)?nowMs+seconds*1000:null;}
 const parsed=Date.parse(value);return Number.isFinite(parsed)&&parsed>nowMs?parsed:null;
}
function retryableStatus(status:number):boolean{return status===408||status===425||status===429||status>=500;}
function terminalStatusCode(status:number):string{return status>=300&&status<400?'WEBHOOK_REDIRECT':`HTTP_${status}`;}
function errorCode(error:unknown):string{
 if(error instanceof DomainError)return error.code;
 if(error&&typeof error==='object'&&typeof (error as {code?:unknown}).code==='string')return String((error as {code:string}).code).slice(0,80);
 return 'WEBHOOK_TRANSPORT';
}
function addMs(iso:string,ms:number):string{return new Date(Date.parse(iso)+ms).toISOString();}
function isCutoverHold(error:unknown):boolean{return error instanceof DomainError&&error.code==='WRITE_CUTOVER_HELD';}
function countDelivery(summary:WebhookDeliverySummary,result:OutboxFinish['kind']|null):void{
 if(result==='delivered')summary.delivered++;else if(result==='retry')summary.retried++;else if(result==='dead')summary.dead++;
}

interface Claimed {row:WebhookOutboxItem;endpoint:IntegrationEndpoint|null;claimToken:string;}
interface FinalResult {kind:'delivered'|'retry'|'dead';status:number|null;code:string|null;retryAfter:string|null;}

export function createWebhookOutboxDelivery(repository:Repository,encryptionKey:string,options:WebhookOutboxOptions={}):WebhookOutboxDelivery{
 const resolver=options.resolver,transport=options.transport??nodeWebhookTransport,batchSize=Math.trunc(Math.max(1,Math.min(50,options.batchSize??20))),leaseMs=Math.max(10_000,Math.min(120_000,options.leaseMs??30_000));
 const prepare=async(endpoint:IntegrationEndpoint,row:WebhookOutboxItem,now:string):Promise<WebhookTransportRequest>=>{
  const target=await resolvePublicWebhookTarget(endpoint.url,resolver),body=JSON.stringify(row.payload);assertWebhookPayloadSize(body);
  const secret=decryptIntegrationSecret(endpoint.encryptedSecret,encryptionKey),headers:Record<string,string>={'content-type':'application/json','x-pm-timestamp':now,'x-pm-signature':signWebhook(body,secret,now),'user-agent':'PM-Workspace-Automation/1.5'};
  return {url:target.url,address:target.addresses[0],body,headers,timeoutMs:WEBHOOK_TIMEOUT_MS};
 };
 const finalize=async(claimed:Claimed,now:string,outcome:FinalResult):Promise<'delivered'|'retry'|'dead'|null>=>repository.transact(state=>{
  const current=state.automation?.outbox.find(row=>row.id===claimed.row.id);
  if(!current||current.status!=='PENDING'||current.leaseToken!==claimed.claimToken)return {state,result:null};
  const next=structuredClone(state),row=next.automation!.outbox.find(item=>item.id===claimed.row.id)!;row.attempts++;
  row.lastStatus=outcome.status;row.lastErrorCode=outcome.code;row.leaseToken=null;row.leaseExpiresAt=null;
  if(outcome.kind==='delivered'){
   row.status='DELIVERED';row.deliveredAt=now;return {state:next,result:'delivered' as const};
  }
  if(outcome.kind==='dead'||row.attempts>=5){row.status='DEAD';return {state:next,result:'dead' as const};}
  const policyDelay=RETRY_DELAYS_MS[row.attempts-1]??RETRY_DELAYS_MS.at(-1)!;
  const policyAt=Date.parse(now)+policyDelay,retryAt=retryAfterTime(outcome.retryAfter,Date.parse(now));row.nextAttemptAt=new Date(Math.max(policyAt,retryAt??0)).toISOString();
  return {state:next,result:'retry' as const};
 });
 const attempt=async(claimed:Claimed,now:string):Promise<'delivered'|'retry'|'dead'|null>=>{
  if(!claimed.endpoint)return finalize(claimed,now,{kind:'dead',status:null,code:'ENDPOINT_UNAVAILABLE',retryAfter:null});
  try{
   const response=await transport(await prepare(claimed.endpoint,claimed.row,now));
   if(response.status>=200&&response.status<300)return finalize(claimed,now,{kind:'delivered',status:response.status,code:null,retryAfter:null});
   if(response.status>=300&&response.status<400)return finalize(claimed,now,{kind:'dead',status:response.status,code:'WEBHOOK_REDIRECT',retryAfter:null});
   if(retryableStatus(response.status))return finalize(claimed,now,{kind:'retry',status:response.status,code:`HTTP_${response.status}`,retryAfter:response.retryAfter});
   return finalize(claimed,now,{kind:'dead',status:response.status,code:terminalStatusCode(response.status),retryAfter:null});
  }catch(error){
   const code=errorCode(error),terminal=TERMINAL_SECURITY_CODES.has(code);
   return finalize(claimed,now,{kind:terminal?'dead':'retry',status:null,code:code==='WEBHOOK_TIMEOUT'?'WEBHOOK_TIMEOUT':code,retryAfter:null});
  }
 };
 const guardedAttempt=async(guarded:GuardedOutbox,lease:GuardedOutboxLease,now:string):Promise<OutboxFinish['kind']>=>{
  if(!lease.endpoint)return guarded.finish(lease.eventId,lease.leaseToken,{kind:'dead',status:null,code:'ENDPOINT_UNAVAILABLE',retryAt:null});
  let request:WebhookTransportRequest;
  try{request=await prepare(lease.endpoint,lease.row,now);}
  catch(error){
   const code=error instanceof DomainError?error.code:'WEBHOOK_TRANSPORT',attempts=lease.row.attempts;
   if(TERMINAL_SECURITY_CODES.has(code)||attempts>=4)return guarded.finish(lease.eventId,lease.leaseToken,{kind:'dead',status:null,code,retryAt:null});
   const delay=RETRY_DELAYS_MS[attempts]??RETRY_DELAYS_MS.at(-1)!;
   return guarded.finish(lease.eventId,lease.leaseToken,{kind:'retry',status:null,code,retryAt:addMs(now,delay)});
  }
  const handoff=await guarded.handoff(lease,()=>transport(request));
  const observed=await handoff.completion;
  if(observed.status==='rejected'){
   const code=errorCode(observed.reason)==='WEBHOOK_TIMEOUT'?'WEBHOOK_TIMEOUT':'WEBHOOK_TRANSPORT';
   return guarded.finish(lease.eventId,handoff.dispatchId,{kind:'unknown',status:null,code,retryAt:null});
  }
  const {status}=observed.value;
  if(Number.isInteger(status)&&status>=200&&status<300)return guarded.finish(lease.eventId,handoff.dispatchId,{kind:'delivered',status,code:null,retryAt:null});
  const knownStatus=Number.isInteger(status)&&status>=100&&status<=599?status:null;
  return guarded.finish(lease.eventId,handoff.dispatchId,{kind:'unknown',status:knownStatus,code:knownStatus===null?'WEBHOOK_TRANSPORT':terminalStatusCode(knownStatus),retryAt:null});
 };
 const deliverGuarded=async(guarded:GuardedOutbox,parent:KpiWriteIntent,now:string):Promise<WebhookDeliverySummary>=>{
  const leases:GuardedOutboxLease[]=[];
  while(leases.length<batchSize){
   try{
    const lease=await guarded.lease(parent,leaseMs);
    if(!lease)break;
    leases.push(lease);
   }catch(error){if(!leases.length||!isCutoverHold(error))throw error;break;}
  }
  const summary:WebhookDeliverySummary={claimed:leases.length,delivered:0,retried:0,dead:0};
  const results=await Promise.allSettled(leases.map(lease=>guardedAttempt(guarded,lease,now)));
  for(const result of results){
   if(result.status==='fulfilled')countDelivery(summary,result.value);
   else if(!isCutoverHold(result.reason))throw result.reason;
  }
  return summary;
 };
 return {deliverDue:async(now=new Date().toISOString(),parent)=>{
  if(repository.cutover||parent){
   if(!repository.cutover||!options.guarded||parent?.lane!=='automation')holdCutover();
   if(!Number.isFinite(Date.parse(now)))throw new Error('Invalid webhook delivery timestamp.');
   return deliverGuarded(options.guarded,parent,now);
  }
  if(!Number.isFinite(Date.parse(now)))throw new Error('Invalid webhook delivery timestamp.');
  const claimToken=randomUUID(),leaseExpiresAt=addMs(now,leaseMs);
  const claimed=await repository.transact(state=>{
   const rows=state.automation?.outbox.filter(row=>row.status==='PENDING'&&Date.parse(row.nextAttemptAt)<=Date.parse(now)&&(!row.leaseToken||!row.leaseExpiresAt||Date.parse(row.leaseExpiresAt)<=Date.parse(now))).sort((a,b)=>a.nextAttemptAt.localeCompare(b.nextAttemptAt)||a.id.localeCompare(b.id)).slice(0,batchSize)??[];
   if(!rows.length)return {state,result:[] as Claimed[]};
   const next=structuredClone(state),result:Claimed[]=[];
   for(const source of rows){const row=next.automation!.outbox.find(item=>item.id===source.id)!;row.leaseToken=claimToken;row.leaseExpiresAt=leaseExpiresAt;const endpoint=next.automation!.endpoints.find(item=>item.id===row.endpointId&&item.active&&!item.deletedAt)??null;result.push({row:structuredClone(row),endpoint:endpoint?structuredClone(endpoint):null,claimToken});}
   return {state:next,result};
  });
  const settled=await Promise.all(claimed.map(row=>attempt(row,now)));const summary:WebhookDeliverySummary={claimed:claimed.length,delivered:0,retried:0,dead:0};
  for(const result of settled)countDelivery(summary,result);
  return summary;
 }};
}

export const WEBHOOK_TRANSPORT_REDIRECT_MODE=WEBHOOK_REDIRECT_MODE;
