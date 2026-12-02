import {randomUUID} from 'node:crypto';
import {request as httpsRequest,type RequestOptions} from 'node:https';
import type {IntegrationEndpoint,WebhookOutboxItem} from '../src/domain/automation-model.ts';
import {DomainError} from '../src/domain/validation.ts';
import type {Repository} from './store.ts';
import {decryptIntegrationSecret,signWebhook} from './integration-secrets.ts';
import {assertWebhookPayloadSize,resolvePublicWebhookTarget,WEBHOOK_REDIRECT_MODE,WEBHOOK_TIMEOUT_MS,type DnsAddress,type DnsResolver} from './webhook-security.ts';
import {holdCutover,type KpiWriteIntent} from './write-cutover.ts';

export interface WebhookTransportRequest {url:URL;address:DnsAddress;body:string;headers:Record<string,string>;timeoutMs:number;}
export interface WebhookTransportResponse {status:number;retryAfter:string|null;}
export type WebhookTransport=(request:WebhookTransportRequest)=>Promise<WebhookTransportResponse>;
export interface WebhookDeliverySummary {claimed:number;delivered:number;retried:number;dead:number;}
export interface WebhookOutboxOptions {resolver?:DnsResolver;transport?:WebhookTransport;batchSize?:number;leaseMs?:number;}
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

interface Claimed {row:WebhookOutboxItem;endpoint:IntegrationEndpoint|null;claimToken:string;}
interface FinalResult {kind:'delivered'|'retry'|'dead';status:number|null;code:string|null;retryAfter:string|null;}

export function createWebhookOutboxDelivery(repository:Repository,encryptionKey:string,options:WebhookOutboxOptions={}):WebhookOutboxDelivery{
 const resolver=options.resolver,transport=options.transport??nodeWebhookTransport,batchSize=Math.max(1,Math.min(50,options.batchSize??20)),leaseMs=Math.max(10_000,Math.min(120_000,options.leaseMs??30_000));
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
   const target=await resolvePublicWebhookTarget(claimed.endpoint.url,resolver),body=JSON.stringify(claimed.row.payload);assertWebhookPayloadSize(body);
   const secret=decryptIntegrationSecret(claimed.endpoint.encryptedSecret,encryptionKey),headers:Record<string,string>={'content-type':'application/json','x-pm-timestamp':now,'x-pm-signature':signWebhook(body,secret,now),'user-agent':'PM-Workspace-Automation/1.5'};
   const response=await transport({url:target.url,address:target.addresses[0],body,headers,timeoutMs:WEBHOOK_TIMEOUT_MS});
   if(response.status>=200&&response.status<300)return finalize(claimed,now,{kind:'delivered',status:response.status,code:null,retryAfter:null});
   if(response.status>=300&&response.status<400)return finalize(claimed,now,{kind:'dead',status:response.status,code:'WEBHOOK_REDIRECT',retryAfter:null});
   if(retryableStatus(response.status))return finalize(claimed,now,{kind:'retry',status:response.status,code:`HTTP_${response.status}`,retryAfter:response.retryAfter});
   return finalize(claimed,now,{kind:'dead',status:response.status,code:terminalStatusCode(response.status),retryAfter:null});
  }catch(error){
   const code=errorCode(error),terminal=TERMINAL_SECURITY_CODES.has(code);
   return finalize(claimed,now,{kind:terminal?'dead':'retry',status:null,code:code==='WEBHOOK_TIMEOUT'?'WEBHOOK_TIMEOUT':code,retryAfter:null});
  }
 };
 return {deliverDue:async(now=new Date().toISOString(),parent)=>{
  // Durable child admission and an egress fence are required before guarded sends.
  if(repository.cutover||parent)holdCutover();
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
  for(const result of settled)if(result==='delivered')summary.delivered++;else if(result==='retry')summary.retried++;else if(result==='dead')summary.dead++;
  return summary;
 }};
}

export const WEBHOOK_TRANSPORT_REDIRECT_MODE=WEBHOOK_REDIRECT_MODE;
