import {createHash,timingSafeEqual} from 'node:crypto';
import type {Repository} from './store.ts';
import {reconcileProvisionedAccess} from './provisioning-access.ts';
import {emptyProvisioningState,evaluateDeprovision,type ProvisioningAssignment,type ProvisioningGroupMapping,type ProvisioningState,type ProvisioningUser} from '../src/domain/provisioning.ts';
import type {Member,State} from '../src/domain/model.ts';
import {DomainError,fail,record,text} from '../src/domain/validation.ts';
import {holdCutover,reserveInternalWrite} from './write-cutover.ts';

const USER_SCHEMA='urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA='urn:ietf:params:scim:schemas:core:2.0:Group';
const LIST_SCHEMA='urn:ietf:params:scim:api:messages:2.0:ListResponse';
const PATCH_SCHEMA='urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR_SCHEMA='urn:ietf:params:scim:api:messages:2.0:Error';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const stableId=(prefix:string,value:string)=>`${prefix}_${digest(value).slice(0,24)}`;
const nowIso=()=>new Date().toISOString();

export const hashScimToken=(token:string)=>digest(token);
function bearerHash(header:string|undefined):string|null{
 if(!header)return null;const match=/^Bearer ([^\s]+)$/.exec(header);return match?hashScimToken(match[1]):null;
}
function safeHashEqual(a:string,b:string):boolean{
 if(!/^[0-9a-f]{64}$/.test(a)||!/^([0-9a-f]{64})$/.test(b))return false;
 return timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
function scimError(status:number,detail:string,scimType?:string){return {status,body:{schemas:[ERROR_SCHEMA],status:String(status),detail,...(scimType?{scimType}:{})}};}
function provision(state:State):ProvisioningState{return state.provisioning??=(emptyProvisioningState());}
function assertScimAuthority(state:State,hash:string|null):ProvisioningState{
 const p=state.provisioning;
 if(!hash||!p||!(p.scimTokenHashes??[]).some(saved=>safeHashEqual(saved,hash)))fail('UNAUTHENTICATED','Invalid or missing SCIM bearer token.',401);
 if(p.mode!=='SCIM')fail('FORBIDDEN','SCIM provisioning is not authoritative for this workspace.',403);
 return p;
}
function validEmail(value:unknown):string{const email=text(value,'userName',254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail('VALIDATION','SCIM userName must be an email address.');return email;}
function external(value:unknown,label='externalId'):string{
 const id=text(value,label,128);
 for(let index=0;index<id.length;index++){
  if(id.charCodeAt(index)<32)fail('VALIDATION',`Invalid ${label}.`);
 }
 return id;
}
function bool(value:unknown,label:string):boolean{if(typeof value!=='boolean')fail('VALIDATION',`${label} must be boolean.`);return value;}
function integer(value:string|null,name:string,def:number,min:number,max:number):number{if(value===null)return def;const n=Number(value);if(!Number.isSafeInteger(n)||n<min||n>max)fail('VALIDATION',`Invalid SCIM ${name}.`);return n;}
function sourceAssignmentId(mapping:ProvisioningGroupMapping,user:ProvisioningUser){return `${mapping.id}_${digest(user.externalId).slice(0,24)}`;}
function userResource(user:ProvisioningUser){return {schemas:[USER_SCHEMA],id:user.memberId,externalId:user.externalId,userName:user.userName,displayName:user.displayName,active:user.active,meta:{resourceType:'User',location:`/api/scim/v2/Users/${encodeURIComponent(user.memberId)}`}};}
function groupMembers(state:State,mapping:ProvisioningGroupMapping){const p=provision(state),prefix=mapping.id+'_',memberIds=new Set(p.assignments.filter(row=>row.source==='SCIM'&&row.externalId.startsWith(prefix)).map(row=>row.memberId));return [...memberIds].sort().map(value=>({value,$ref:`/api/scim/v2/Users/${encodeURIComponent(value)}`}));}
function groupResource(state:State,mapping:ProvisioningGroupMapping){return {schemas:[GROUP_SCHEMA],id:mapping.id,externalId:mapping.externalId,displayName:mapping.displayName,members:groupMembers(state,mapping),meta:{resourceType:'Group',location:`/api/scim/v2/Groups/${encodeURIComponent(mapping.id)}`}};}
function page<T>(resources:T[],query:URLSearchParams){for(const key of query.keys())if(!['startIndex','count','filter'].includes(key))fail('VALIDATION','Unsupported SCIM query parameter.');const start=integer(query.get('startIndex'),'startIndex',1,1,1_000_000),count=integer(query.get('count'),'count',100,1,100),slice=resources.slice(start-1,start-1+count);return {schemas:[LIST_SCHEMA],totalResults:resources.length,startIndex:start,itemsPerPage:slice.length,Resources:slice};}
function parseFilter(raw:string|null,allowed:readonly string[]):{field:string;value:string}|null{if(raw===null)return null;const match=/^([A-Za-z][A-Za-z0-9]*)\s+eq\s+"([^"\r\n]{1,254})"$/.exec(raw);if(!match||!allowed.includes(match[1]))fail('VALIDATION','Unsupported SCIM filter.');return {field:match[1],value:match[2]};}
function operationRows(value:unknown):Array<{op:string;path:string;value:unknown}>{const body=record(value),schemas=body.schemas;if(!Array.isArray(schemas)||!schemas.includes(PATCH_SCHEMA)||!Array.isArray(body.Operations)||body.Operations.length<1||body.Operations.length>50)fail('VALIDATION','Invalid SCIM PatchOp.');return body.Operations.map(raw=>{const row=record(raw),op=String(row.op??'').toLowerCase(),path=String(row.path??'');if(!['add','remove','replace'].includes(op)||path.length>500)fail('VALIDATION','Unsupported SCIM patch operation.');return {op,path,value:row.value};});}
function memberValues(value:unknown):string[]{if(!Array.isArray(value)||value.length>500)fail('VALIDATION','Invalid SCIM Group members.');return [...new Set(value.map(item=>external(record(item).value,'member value')))].sort();}

export interface ScimRequest {method:string;path:string;query:URLSearchParams;headers:{authorization?:string};body?:unknown;}
type ScimResource=ReturnType<typeof userResource>|ReturnType<typeof groupResource>;
type ScimResponseBody=ScimResource|ReturnType<typeof scimError>['body']|ReturnType<typeof page<ScimResource>>;
export interface ScimResponse {status:number;body:ScimResponseBody;}
export interface ScimCutoverContext {secret:string;requestId:string;}
interface ScimAuthority {hash:string;cutover?:ScimCutoverContext;}

export class ScimService {
 private repository:Repository;
 constructor(repository:Repository){this.repository=repository;}
 async handle(request:ScimRequest,cutover?:ScimCutoverContext):Promise<ScimResponse>{
  try{
   const snapshot=await this.repository.read(),hash=bearerHash(request.headers.authorization);
   if(!hash)return scimError(401,'Invalid or missing SCIM bearer token.');
   const p=assertScimAuthority(snapshot,hash),authority={hash,cutover};
   const method=request.method.toUpperCase(),segments=request.path.split('/').filter(Boolean).map(decodeURIComponent),collection=segments[0],id=segments[1];
   if(!['Users','Groups'].includes(collection)||segments.length>2)return scimError(404,'SCIM resource not found.');
   if(method==='GET')return this.get(snapshot,p,collection as 'Users'|'Groups',id,request.query);
   if(method==='POST'&&!id)return await (collection==='Users'?this.postUser(authority,request.body):this.postGroup(authority,request.body));
   if(method==='PATCH'&&id)return await (collection==='Users'?this.patchUser(authority,id,request.body):this.patchGroup(authority,id,request.body));
   return scimError(405,'SCIM method is not supported.');
  }catch(error){
   if(error instanceof DomainError){
    if(error.code==='WRITE_CUTOVER_HELD')throw error;
    return scimError(error.status,error.message.replace(/^[A-Z0-9_]+:\s*/,''),error.code==='CONFLICT'?'uniqueness':undefined);
   }
   return scimError(500,'Internal SCIM error.');
  }
 }
 private async write<T>(authority:ScimAuthority,phase:string,change:(state:State,p:ProvisioningState)=>T):Promise<T>{
  const control=this.repository.cutover;
  if(control&&!authority.cutover)holdCutover();
  const intent=authority.cutover?await reserveInternalWrite(control,authority.cutover.secret,'scim',phase,authority.cutover.requestId):undefined;
  return this.repository.transact(input=>{
   const state=structuredClone(input),p=assertScimAuthority(state,authority.hash);
   return {state,result:change(state,p)};
  },intent);
 }
 private get(state:State,p:ProvisioningState,collection:'Users'|'Groups',id:string|undefined,query:URLSearchParams):ScimResponse{
  if(collection==='Users'){
   let rows=(p.users??[]).filter(row=>row.source==='SCIM').sort((a,b)=>a.externalId.localeCompare(b.externalId));
   if(id){const row=rows.find(item=>item.memberId===id);return row?{status:200,body:userResource(row)}:scimError(404,'SCIM User not found.');}
   const filter=parseFilter(query.get('filter'),['userName','externalId']);if(filter)rows=rows.filter(row=>String(row[filter.field as 'userName'|'externalId']).toLowerCase()===filter.value.toLowerCase());
   return {status:200,body:page(rows.map(userResource),query)};
  }
  let mappings=(p.groupMappings??[]).filter(row=>row.source==='SCIM').sort((a,b)=>a.externalId.localeCompare(b.externalId));
  if(id){const row=mappings.find(item=>item.id===id);return row?{status:200,body:groupResource(state,row)}:scimError(404,'SCIM Group not found.');}
  const filter=parseFilter(query.get('filter'),['displayName','externalId']);if(filter)mappings=mappings.filter(row=>String(row[filter.field as 'displayName'|'externalId']).toLowerCase()===filter.value.toLowerCase());
  return {status:200,body:page(mappings.map(row=>groupResource(state,row)),query)};
 }
 private async postUser(authority:ScimAuthority,raw:unknown):Promise<ScimResponse>{
  const body=record(raw),externalId=external(body.externalId),userName=validEmail(body.userName),displayName=text(body.displayName??body.userName,'displayName',180),active=body.active===undefined?true:bool(body.active,'active'),at=nowIso();
  const outcome=await this.write(authority,'post_user',(state,p)=>{
   const users=p.users??=([]),existing=users.find(row=>row.source==='SCIM'&&row.externalId===externalId),emailOwner=state.members.find(row=>row.email.toLowerCase()===userName&&row.id!==existing?.memberId);
   if(emailOwner)fail('CONFLICT','SCIM userName is already bound to another member.',409);
   if(existing){const member=state.members.find(row=>row.id===existing.memberId);if(!member)fail('STATE_DATA','Provisioned User member is missing.',503);member.name=displayName;member.email=userName;member.version++;existing.userName=userName;existing.displayName=displayName;existing.version++;existing.updatedAt=at;if(active&&!member.active){member.active=true;existing.active=true;}if(!active&&member.active){const result=evaluateDeprovision(state,member.id);if(result.status==='BLOCKED'){this.recordDeprovision(p,member.id,result,at);return {created:false,blocked:true,user:structuredClone(existing)};}member.active=false;existing.active=false;this.recordDeprovision(p,member.id,result,at);}reconcileProvisionedAccess(state,'SCIM',at);return {created:false,blocked:false,user:structuredClone(existing)};}
   const memberId=stableId('scim_usr',externalId);if(state.members.some(row=>row.id===memberId))fail('CONFLICT','SCIM externalId collides with an existing member.',409);
   const member:Member={id:memberId,name:displayName,email:userName,googleSub:'',role:'MEMBER',active,version:1,createdAt:at,defaultWeeklyCapacityHours:null};state.members.push(member);const user:ProvisioningUser={externalId,memberId,userName,displayName,source:'SCIM',active,version:1,createdAt:at,updatedAt:at};users.push(user);users.sort((a,b)=>a.externalId.localeCompare(b.externalId));reconcileProvisionedAccess(state,'SCIM',at);return {created:true,blocked:false,user:structuredClone(user)};
  });
  if(outcome.blocked)return scimError(409,'SCIM deactivation is blocked by active workspace responsibilities.');
  return {status:outcome.created?201:200,body:userResource(outcome.user)};
 }
 private async patchUser(authority:ScimAuthority,id:string,raw:unknown):Promise<ScimResponse>{
  const operations=operationRows(raw),at=nowIso();
  const outcome=await this.write(authority,'patch_user',(state,p)=>{
   const user=(p.users??[]).find(row=>row.source==='SCIM'&&row.memberId===id);if(!user)fail('NOT_FOUND','SCIM User not found.',404);const member=state.members.find(row=>row.id===id);if(!member)fail('STATE_DATA','Provisioned User member is missing.',503);
   let desiredActive=user.active,newUserName=user.userName,newDisplayName=user.displayName;
   for(const op of operations){if(op.op==='remove')fail('VALIDATION','SCIM User attributes cannot be removed.');const path=op.path.toLowerCase();if(path==='active')desiredActive=bool(op.value,'active');else if(path==='username')newUserName=validEmail(op.value);else if(path==='displayname')newDisplayName=text(op.value,'displayName',180);else fail('VALIDATION','Unsupported SCIM User patch path.');}
   const emailOwner=state.members.find(row=>row.email.toLowerCase()===newUserName&&row.id!==id);if(emailOwner)fail('CONFLICT','SCIM userName is already bound to another member.',409);
   member.email=newUserName;member.name=newDisplayName;user.userName=newUserName;user.displayName=newDisplayName;
   if(desiredActive===false&&member.active){const result=evaluateDeprovision(state,id);if(result.status==='BLOCKED'){this.recordDeprovision(p,id,result,at);user.version++;user.updatedAt=at;member.version++;return {blocked:true,user:structuredClone(user)};}member.active=false;user.active=false;this.recordDeprovision(p,id,result,at);}else if(desiredActive===true&&!member.active){member.active=true;user.active=true;}
   user.version++;user.updatedAt=at;member.version++;reconcileProvisionedAccess(state,'SCIM',at);return {blocked:false,user:structuredClone(user)};
  });
  return outcome.blocked?scimError(409,'SCIM deactivation is blocked by active workspace responsibilities.'):{status:200,body:userResource(outcome.user)};
 }
 private async postGroup(authority:ScimAuthority,raw:unknown):Promise<ScimResponse>{
  const body=record(raw),externalId=external(body.externalId),members=body.members===undefined?[]:memberValues(body.members),displayName=body.displayName===undefined?'':text(body.displayName,'displayName',180);
  const result=await this.write(authority,'post_group',(state,p)=>{
   const mapping=(p.groupMappings??[]).find(row=>row.source==='SCIM'&&row.externalId===externalId);
   if(!mapping)fail('CONFLICT','SCIM Group has no configured access mapping.',409);
   return this.syncGroup(state,p,mapping,displayName,members);
  });
  return {status:200,body:result};
 }
 private async patchGroup(authority:ScimAuthority,id:string,raw:unknown):Promise<ScimResponse>{
  const operations=operationRows(raw);
  const result=await this.write(authority,'patch_group',(state,p)=>{
   const mapping=(p.groupMappings??[]).find(row=>row.source==='SCIM'&&row.id===id);
   if(!mapping)fail('NOT_FOUND','SCIM Group not found.',404);
   let members=groupMembers(state,mapping).map(row=>row.value),displayName=mapping.displayName;
   for(const {op,path,value} of operations){
    if(path.toLowerCase()==='displayname'){
     if(op==='remove')fail('VALIDATION','SCIM Group displayName cannot be removed.');
     displayName=text(value,'displayName',180);continue;
    }
    if(path.toLowerCase()==='members'){
     const selected=memberValues(value);
     if(op==='replace')members=selected;
     else if(op==='add')members=[...new Set([...members,...selected])].sort();
     else {const removals=new Set(selected);members=members.filter(memberId=>!removals.has(memberId));}
     continue;
    }
    const filtered=/^members\[value eq "([^"\r\n]+)"\]$/i.exec(path);
    if(filtered&&op==='remove'){members=members.filter(memberId=>memberId!==filtered[1]);continue;}
    fail('VALIDATION','Unsupported SCIM Group patch path.');
   }
   return this.syncGroup(state,p,mapping,displayName,members);
  });
  return {status:200,body:result};
 }
 private syncGroup(state:State,p:ProvisioningState,mapping:ProvisioningGroupMapping,displayName:string,members:string[]){
   const at=nowIso();if(displayName&&displayName!==mapping.displayName){mapping.displayName=displayName;mapping.version++;mapping.updatedAt=at;}
   const knownUsers=new Map((p.users??[]).filter(row=>row.source==='SCIM'&&row.active).map(row=>[row.memberId,row]));for(const memberId of members)if(!knownUsers.has(memberId))fail('VALIDATION','SCIM Group contains an unknown or inactive User.');
   const prefix=mapping.id+'_',preserved=p.assignments.filter(row=>!(row.source==='SCIM'&&row.externalId.startsWith(prefix))),next:ProvisioningAssignment[]=[];
   for(const memberId of [...new Set(members)].sort()){const user=knownUsers.get(memberId)!;next.push({externalId:sourceAssignmentId(mapping,user),memberId,teamId:mapping.teamId,role:mapping.role,source:'SCIM'});}
   p.assignments=[...preserved,...next].sort((a,b)=>a.source.localeCompare(b.source)||a.externalId.localeCompare(b.externalId));reconcileProvisionedAccess(state,'SCIM',at);return groupResource(state,mapping);
 }
 private recordDeprovision(p:ProvisioningState,memberId:string,result:ReturnType<typeof evaluateDeprovision>,at:string){const id=stableId('deprov_scim',memberId),existing=p.deprovisions.find(row=>row.id===id),status=result.status==='BLOCKED'?'BLOCKED':'COMPLETED';if(existing){existing.status=status;existing.blockers=structuredClone(result.blockers);existing.desiredActive=false;existing.version++;existing.updatedAt=at;}else p.deprovisions.push({id,memberId,source:'SCIM',desiredActive:false,status,blockers:structuredClone(result.blockers),version:1,createdAt:at,updatedAt:at});}
}
