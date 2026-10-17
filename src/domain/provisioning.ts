import type {State} from './model.ts';
import {actorScope} from './access.ts';
import {fail,identifier,text} from './validation.ts';

export type ProvisioningMode='MANUAL'|'SCIM'|'GOOGLE_GROUP';
export type ProvisioningSource=Exclude<ProvisioningMode,'MANUAL'>;
export type ProvisioningRole='WORKSPACE_ADMIN'|'TEAM_PM'|'TEAM_MEMBER';
export type ProvisioningCommand=
 | {type:'SET_PROVISIONING_MODE';version:number;expectedMode:ProvisioningMode;mode:ProvisioningMode;confirmed:boolean}
 | {type:'UPSERT_PROVISIONING_GROUP_MAPPING';id?:string;expectedVersion:number|null;source:ProvisioningSource;externalId:string;displayName:string;role:ProvisioningRole;teamId:string|null}
 | {type:'ROTATE_SCIM_TOKEN';version:number;tokenIntentId:string};

export interface ProvisioningAssignment {
 externalId:string;
 memberId:string;
 teamId:string|null;
 role:ProvisioningRole;
 source:ProvisioningSource;
}
export interface DeprovisionBlocker {kind:'TASK'|'PROJECT'|'OTHER';id:string;}
export interface DeprovisionResult {status:'COMPLETED'|'BLOCKED';blockers:DeprovisionBlocker[];}
export interface ProvisioningDeprovision {
 id:string;
 memberId:string;
 source:ProvisioningSource;
 desiredActive:boolean;
 status:'PENDING'|'BLOCKED'|'COMPLETED';
 blockers:DeprovisionBlocker[];
 version:number;
 createdAt:string;
 updatedAt:string;
}
export interface ProvisioningUser {
 externalId:string;
 memberId:string;
 userName:string;
 displayName:string;
 source:ProvisioningSource;
 active:boolean;
 version:number;
 createdAt:string;
 updatedAt:string;
}
export interface ProvisioningGroupMapping {
 id:string;
 externalId:string;
 displayName:string;
 source:ProvisioningSource;
 role:ProvisioningRole;
 teamId:string|null;
 version:number;
 createdAt:string;
 updatedAt:string;
}
export interface ProvisioningState {
 mode:ProvisioningMode;
 version:number;
 updatedAt:string;
 updatedBy:string;
 assignments:ProvisioningAssignment[];
 deprovisions:ProvisioningDeprovision[];
 scimTokenHashes?:string[];
 users?:ProvisioningUser[];
 groupMappings?:ProvisioningGroupMapping[];
}

export const emptyProvisioningState=():ProvisioningState=>({mode:'MANUAL',version:0,updatedAt:'',updatedBy:'',assignments:[],deprovisions:[],scimTokenHashes:[],users:[],groupMappings:[]});

const sameAssignment=(a:ProvisioningAssignment,b:ProvisioningAssignment)=>a.externalId===b.externalId&&a.memberId===b.memberId&&a.teamId===b.teamId&&a.role===b.role&&a.source===b.source;
function validateAssignment(row:ProvisioningAssignment):void{
 identifier(row.externalId);identifier(row.memberId);
 if(!['SCIM','GOOGLE_GROUP'].includes(row.source))fail('VALIDATION','Invalid provisioning source.');
 if(!['WORKSPACE_ADMIN','TEAM_PM','TEAM_MEMBER'].includes(row.role))fail('VALIDATION','Invalid provisioning role.');
 if(row.role==='WORKSPACE_ADMIN'){
  if(row.teamId!==null)fail('VALIDATION','Workspace Admin provisioning cannot be Team-scoped.');
 }else{
  if(!row.teamId)fail('VALIDATION','Team provisioning requires a Team.');
  identifier(row.teamId);
 }
}

export function setProvisioningMode(state:ProvisioningState,mode:ProvisioningMode,updatedBy:string,updatedAt:string):ProvisioningState{
 if(!['MANUAL','SCIM','GOOGLE_GROUP'].includes(mode))fail('VALIDATION','Invalid provisioning mode.');
 identifier(updatedBy);
 if(!Number.isFinite(Date.parse(updatedAt)))fail('VALIDATION','Invalid provisioning update time.');
 if(state.mode===mode&&state.updatedBy===updatedBy&&state.updatedAt===updatedAt)return state;
 return {...structuredClone(state),mode,version:state.version+1,updatedBy,updatedAt};
}

export function reconcileProvisioningAssignment(
 state:ProvisioningState,
 assignment:ProvisioningAssignment,
 options:{manualMemberIds?:ReadonlySet<string>}={}
):ProvisioningState{
 validateAssignment(assignment);
 if(state.mode==='MANUAL')fail('FORBIDDEN',`${assignment.source} provisioning is not authoritative in MANUAL mode.`,403);
 if(state.mode!==assignment.source)fail('FORBIDDEN',`Provisioning source does not match the authoritative mode (${state.mode}).`,403);
 if(options.manualMemberIds?.has(assignment.memberId))fail('CONFLICT','Provisioning cannot replace a manual break-glass member.',409);
 const index=state.assignments.findIndex(row=>row.source===assignment.source&&row.externalId===assignment.externalId);
 if(index>=0&&sameAssignment(state.assignments[index],assignment))return state;
 const next=structuredClone(state),copy=structuredClone(assignment);
 if(index>=0)next.assignments[index]=copy;else next.assignments.push(copy);
 next.assignments.sort((a,b)=>a.source.localeCompare(b.source)||a.externalId.localeCompare(b.externalId));
 next.version=state.version+1;
 return next;
}

export function evaluateDeprovision(state:State,memberId:string):DeprovisionResult{
 identifier(memberId);
 const member=state.members.find(row=>row.id===memberId);
 if(!member||!member.active)return {status:'COMPLETED',blockers:[]};
 const blockers:DeprovisionBlocker[]=[];
 for(const row of state.tasks)if(row.ownerId===memberId&&!['DONE','CANCELLED'].includes(row.status))blockers.push({kind:'TASK',id:row.id});
 for(const row of state.projects)if(row.ownerId===memberId&&!row.archived)blockers.push({kind:'PROJECT',id:row.id});
 const targetAdmin=actorScope(state.access,member).workspaceRole==='WORKSPACE_ADMIN';
 if(targetAdmin){
  const otherAdmins=state.members.filter(row=>row.active&&row.id!==memberId&&actorScope(state.access,row).workspaceRole==='WORKSPACE_ADMIN');
  if(otherAdmins.length===0)blockers.push({kind:'OTHER',id:'last-workspace-admin'});
 }
 blockers.sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
 return blockers.length?{status:'BLOCKED',blockers}:{status:'COMPLETED',blockers:[]};
}

export function validateProvisioningState(state:State):void{
 const p=state.provisioning;if(!p)return;
 if(!['MANUAL','SCIM','GOOGLE_GROUP'].includes(p.mode)||!Number.isSafeInteger(p.version)||p.version<0)fail('STATE_DATA','Invalid provisioning configuration.',503);
 if(p.version>0){if(!state.members.some(row=>row.id===p.updatedBy)||!Number.isFinite(Date.parse(p.updatedAt)))fail('STATE_DATA','Invalid provisioning configuration owner/time.',503);}
 const members=new Set(state.members.map(row=>row.id)),assignmentKeys=new Set<string>(),users=new Set<string>(),mappings=new Set<string>();
 for(const hash of p.scimTokenHashes??[])if(typeof hash!=='string'||!/^[0-9a-f]{64}$/.test(hash))fail('STATE_DATA','Invalid SCIM token hash.',503);
 for(const row of p.assignments){validateAssignment(row);if(!members.has(row.memberId))fail('STATE_DATA','Provisioning assignment references an unknown member.',503);const key=row.source+'\0'+row.externalId;if(assignmentKeys.has(key))fail('STATE_DATA','Duplicate provisioning assignment.',503);assignmentKeys.add(key);}
 for(const row of p.users??[]){identifier(row.externalId);identifier(row.memberId);if(!members.has(row.memberId)||!['SCIM','GOOGLE_GROUP'].includes(row.source)||typeof row.active!=='boolean'||!Number.isSafeInteger(row.version)||row.version<1||!row.userName||!row.displayName||!Number.isFinite(Date.parse(row.createdAt))||!Number.isFinite(Date.parse(row.updatedAt)))fail('STATE_DATA','Invalid provisioned user.',503);const key=row.source+'\0'+row.externalId;if(users.has(key))fail('STATE_DATA','Duplicate provisioned user.',503);users.add(key);}
 for(const row of p.groupMappings??[]){identifier(row.id);text(row.externalId,'External Group ID',128);if(mappings.has(row.id)||!['SCIM','GOOGLE_GROUP'].includes(row.source)||!['WORKSPACE_ADMIN','TEAM_PM','TEAM_MEMBER'].includes(row.role)||row.role==='WORKSPACE_ADMIN'&&row.teamId!==null||row.role!=='WORKSPACE_ADMIN'&&!row.teamId||!Number.isSafeInteger(row.version)||row.version<1||!Number.isFinite(Date.parse(row.createdAt))||!Number.isFinite(Date.parse(row.updatedAt)))fail('STATE_DATA','Invalid provisioning Group mapping.',503);mappings.add(row.id);}
 for(const row of p.deprovisions){identifier(row.id);if(!members.has(row.memberId)||!['SCIM','GOOGLE_GROUP'].includes(row.source)||!['PENDING','BLOCKED','COMPLETED'].includes(row.status)||typeof row.desiredActive!=='boolean'||!Number.isSafeInteger(row.version)||row.version<1||!Number.isFinite(Date.parse(row.createdAt))||!Number.isFinite(Date.parse(row.updatedAt)))fail('STATE_DATA','Invalid deprovision request.',503);}
}
