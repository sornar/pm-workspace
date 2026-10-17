import {createHash} from 'node:crypto';
import {emptyAccessState} from '../src/domain/access.ts';
import {emptyProvisioningState,type ProvisioningSource} from '../src/domain/provisioning.ts';
import type {State} from '../src/domain/model.ts';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const sourceRoleId=(source:ProvisioningSource,memberId:string)=>`wr_${source.toLowerCase()}_${digest(memberId).slice(0,20)}`;
const sourceMembershipId=(source:ProvisioningSource,memberId:string,teamId:string)=>`tm_${source.toLowerCase()}_${digest(memberId+'\0'+teamId).slice(0,20)}`;
const sourcePrefix=(source:ProvisioningSource)=>`wr_${source.toLowerCase()}_`;

export function reconcileProvisionedAccess(state:State,source:ProvisioningSource,at:string):void{
 const provisioning=state.provisioning??=(emptyProvisioningState()),access=state.access??=(emptyAccessState()),activeMembers=new Set(state.members.filter(row=>row.active).map(row=>row.id));
 const assignments=provisioning.assignments.filter(row=>row.source===source&&activeMembers.has(row.memberId));
 const desiredTeams=new Map<string,{memberId:string;teamId:string;role:'TEAM_PM'|'TEAM_MEMBER'}>(),desiredAdmins=new Set<string>();
 for(const row of assignments){
  if(row.role==='WORKSPACE_ADMIN'){desiredAdmins.add(row.memberId);continue;}
  if(!row.teamId)continue;
  const key=row.memberId+'\0'+row.teamId,current=desiredTeams.get(key);
  if(!current||row.role==='TEAM_PM')desiredTeams.set(key,{memberId:row.memberId,teamId:row.teamId,role:row.role});
 }
 for(const row of access.teamMemberships.filter(row=>row.source===source)){
  const wanted=desiredTeams.get(row.memberId+'\0'+row.teamId),role=wanted?.role??row.role,active=Boolean(wanted);
  if(row.role!==role||row.active!==active){row.role=role;row.active=active;row.version++;row.updatedAt=at;}
 }
 for(const wanted of desiredTeams.values()){
  const existing=access.teamMemberships.find(row=>row.memberId===wanted.memberId&&row.teamId===wanted.teamId);
  if(existing){if(existing.source!==source)continue;if(!existing.active||existing.role!==wanted.role){existing.active=true;existing.role=wanted.role;existing.version++;existing.updatedAt=at;}continue;}
  access.teamMemberships.push({id:sourceMembershipId(source,wanted.memberId,wanted.teamId),memberId:wanted.memberId,teamId:wanted.teamId,role:wanted.role,active:true,version:1,createdAt:at,updatedAt:at,source});
 }
 const prefix=sourcePrefix(source);
 for(const row of access.workspaceRoles.filter(row=>row.id.startsWith(prefix))){const role=desiredAdmins.has(row.memberId)?'WORKSPACE_ADMIN':'USER';if(row.role!==role){row.role=role;row.version++;row.updatedAt=at;}}
 for(const memberId of desiredAdmins){
  const existing=access.workspaceRoles.find(row=>row.memberId===memberId);
  if(existing){if(existing.id.startsWith(prefix)&&existing.role!=='WORKSPACE_ADMIN'){existing.role='WORKSPACE_ADMIN';existing.version++;existing.updatedAt=at;}continue;}
  access.workspaceRoles.push({id:sourceRoleId(source,memberId),memberId,role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at});
 }
}
