import {createHash} from 'node:crypto';
import {JWT} from 'google-auth-library';
import type {Repository} from './store.ts';
import {reconcileProvisionedAccess} from './provisioning-access.ts';
import {emptyProvisioningState,type ProvisioningAssignment,type ProvisioningGroupMapping,type ProvisioningState} from '../src/domain/provisioning.ts';
import type {State} from '../src/domain/model.ts';
import {fail} from '../src/domain/validation.ts';
import {holdCutover,reserveInternalWrite,type InternalJobContext} from './write-cutover.ts';

const GOOGLE_DIRECTORY_SCOPE='https://www.googleapis.com/auth/admin.directory.group.member.readonly';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const sourceAssignmentId=(mapping:ProvisioningGroupMapping,memberId:string)=>`${mapping.id}_${digest(memberId).slice(0,24)}`;

export interface GoogleGroupMember {email:string;type?:string;status?:string;}
export interface GoogleGroupMemberPage {members:GoogleGroupMember[];nextPageToken?:string;}
export interface GoogleGroupDirectory {listMembers(groupKey:string,pageToken:string|undefined,pageSize:number):Promise<GoogleGroupMemberPage>;}
export interface GoogleGroupCredentials {serviceAccountEmail:string;privateKey:string;delegatedAdminEmail:string;}
export interface GoogleGroupSyncOptions {maxGroups?:number;maxPagesPerGroup?:number;pageSize?:number;now?:()=>Date;}
export interface GoogleGroupSyncResult {groups:number;members:number;assignments:number;}

type DirectoryResponse={members?:Array<{email?:string;type?:string;status?:string}>;nextPageToken?:string};

export function createGoogleGroupDirectory(credentials:GoogleGroupCredentials):GoogleGroupDirectory{
 if(!credentials.serviceAccountEmail||!credentials.privateKey||!credentials.delegatedAdminEmail)fail('CONFIG','Google Group domain-wide credentials are incomplete.',503);
 const auth=new JWT({email:credentials.serviceAccountEmail,key:credentials.privateKey,subject:credentials.delegatedAdminEmail,scopes:[GOOGLE_DIRECTORY_SCOPE]});
 return {async listMembers(groupKey,pageToken,pageSize){
  const url=new URL(`https://admin.googleapis.com/admin/directory/v1/groups/${encodeURIComponent(groupKey)}/members`);
  url.searchParams.set('maxResults',String(Math.min(Math.max(pageSize,1),200)));
  if(pageToken)url.searchParams.set('pageToken',pageToken);
  const response=await auth.request<DirectoryResponse>({url:url.toString(),method:'GET'});
  const members=(response.data.members??[]).flatMap(row=>typeof row.email==='string'&&row.email.trim()?[{email:row.email.trim(),type:row.type,status:row.status}]:[]);
  return {members,nextPageToken:response.data.nextPageToken};
 }};
}

function provisioning(state:State){return state.provisioning??=(emptyProvisioningState());}
function assertGoogleMode(state:State){const p=provisioning(state);if(p.mode!=='GOOGLE_GROUP')fail('FORBIDDEN','Google Group provisioning is not authoritative for this workspace.',403);return p;}
const emailKey=(value:string)=>value.trim().toLowerCase();
const activeMembersByEmail=(state:State)=>new Map(state.members.filter(row=>row.active).map(row=>[emailKey(row.email),row]));
const googleMappings=(p:ProvisioningState)=>(p.groupMappings??[]).filter(row=>row.source==='GOOGLE_GROUP')
 .sort((a,b)=>a.externalId.localeCompare(b.externalId)||a.id.localeCompare(b.id));
function googleSyncRevision(p:ProvisioningState,mappings:ProvisioningGroupMapping[]):string{
 const assignments=p.assignments.filter(row=>row.source==='GOOGLE_GROUP').sort((a,b)=>a.externalId.localeCompare(b.externalId));
 return JSON.stringify([p.version,mappings.map(row=>[row.id,row.externalId,row.teamId,row.role,row.version]),
  assignments.map(row=>[row.externalId,row.memberId,row.teamId,row.role])]);
}

export class GoogleGroupsProvisioner {
 private repository:Repository;private directory:GoogleGroupDirectory;private options:Required<GoogleGroupSyncOptions>;
 constructor(repository:Repository,directory:GoogleGroupDirectory,options:GoogleGroupSyncOptions={}){
  this.repository=repository;this.directory=directory;this.options={maxGroups:options.maxGroups??100,maxPagesPerGroup:options.maxPagesPerGroup??20,pageSize:Math.min(Math.max(options.pageSize??200,1),200),now:options.now??(()=>new Date())};
  if(!Number.isSafeInteger(this.options.maxGroups)||this.options.maxGroups<1||this.options.maxGroups>500)fail('CONFIG','Invalid Google Group configured Group limit.',503);
  if(!Number.isSafeInteger(this.options.maxPagesPerGroup)||this.options.maxPagesPerGroup<1||this.options.maxPagesPerGroup>100)fail('CONFIG','Invalid Google Group page limit.',503);
 }
 async sync(context?:InternalJobContext):Promise<GoogleGroupSyncResult>{
  const snapshot=await this.repository.read(),p=assertGoogleMode(snapshot),mappings=googleMappings(p);
  if(mappings.length>this.options.maxGroups)fail('CONFIG','Google Group sync exceeds the configured Group limit.',503);
  const control=this.repository.cutover;
  if(control&&!context)holdCutover();
  const intent=context?await reserveInternalWrite(control,context.secret,'google_groups','sync',context.requestId):undefined;
  const revision=intent?googleSyncRevision(p,mappings):undefined;
  const byEmail=activeMembersByEmail(snapshot),matchedEmails=new Set<string>();
  const desired:ProvisioningAssignment[]=[];let matchedMembers=0;
  try{
   for(const mapping of mappings){
    const seenTokens=new Set<string>(),memberIds=new Set<string>();let token:string|undefined;
    for(let pageIndex=0;pageIndex<this.options.maxPagesPerGroup;pageIndex++){
     const page=await this.directory.listMembers(mapping.externalId,token,this.options.pageSize);
     for(const raw of page.members){
      if((raw.type??'USER').toUpperCase()!=='USER')continue;
      const email=emailKey(raw.email),member=byEmail.get(email);
      if(member){memberIds.add(member.id);if(intent)matchedEmails.add(email);}
     }
     if(!page.nextPageToken){token=undefined;break;}
     if(seenTokens.has(page.nextPageToken))fail('UPSTREAM','Google Group sync returned a repeated page token.',503);
     seenTokens.add(page.nextPageToken);token=page.nextPageToken;
     if(pageIndex===this.options.maxPagesPerGroup-1)fail('UPSTREAM','Google Group sync exceeded bounded pagination.',503);
    }
    matchedMembers+=memberIds.size;
    for(const memberId of [...memberIds].sort())desired.push({externalId:sourceAssignmentId(mapping,memberId),memberId,teamId:mapping.teamId,role:mapping.role,source:'GOOGLE_GROUP'});
   }
  }catch(error){
   // Directory reads cannot change Workspace state, and the writer has yet to start.
   if(intent){
    try{await control?.reject?.(intent);}
    catch{/* Preserve the Directory error if cutoff or an unavailable ledger prevents rejection. */}
   }
   throw error;
  }
  const at=this.options.now().toISOString();
  const outcome=await this.repository.transact(input=>{
   const state=structuredClone(input),current=assertGoogleMode(state);
   if(intent){
    const currentMembers=activeMembersByEmail(state);
    // A change in the active identity set can turn a previously unmatched Directory email into a member.
    const staleMember=mappings.length>0&&(byEmail.size!==currentMembers.size||[...byEmail].some(([email,before])=>{
     const after=currentMembers.get(email);
     return !after||before.id!==after.id||before.googleSub!==after.googleSub||(matchedEmails.has(email)&&before.version!==after.version);
    }));
    if(staleMember||googleSyncRevision(current,googleMappings(current))!==revision){
     fail('CONFLICT','Google Group sync inputs changed while reading the Directory.',409);
    }
   }
   const preserved=current.assignments.filter(row=>row.source!=='GOOGLE_GROUP');
   current.assignments=[...preserved,...desired].sort((a,b)=>a.source.localeCompare(b.source)||a.externalId.localeCompare(b.externalId));
   reconcileProvisionedAccess(state,'GOOGLE_GROUP',at);
   return {state,result:{groups:mappings.length,members:matchedMembers,assignments:desired.length}};
  },intent);
  return outcome;
 }
}
