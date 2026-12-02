import {emptyProvisioningState,type ProvisioningState,type ProvisioningDeprovision,type ProvisioningAssignment,type ProvisioningUser,type ProvisioningGroupMapping} from '../src/domain/provisioning.ts';
import {fail} from '../src/domain/validation.ts';

export interface ProvisioningConnection {query(sql:string,values?:unknown[]):Promise<{rows:Record<string,any>[];rowCount?:number|null}>;}
export const PROVISIONING_TABLE_NAMES=['pm_provisioning_config','pm_provisioning_assignments','pm_deprovision_requests','pm_provisioning_users','pm_provisioning_group_mappings'] as const;
export type ProvisioningTableName=typeof PROVISIONING_TABLE_NAMES[number];
type Row=Record<string,unknown>;

const iso=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
export function provisioningRows(state:ProvisioningState,table:ProvisioningTableName):Row[]{
 if(table==='pm_provisioning_config')return state.version>0?[{mode:state.mode,version:state.version,updated_at:state.updatedAt,updated_by:state.updatedBy,scim_token_hashes:structuredClone(state.scimTokenHashes??[])}]:[];
 if(table==='pm_provisioning_assignments')return state.assignments.map(row=>({external_id:row.externalId,member_id:row.memberId,team_id:row.teamId,role:row.role,source:row.source}));
 if(table==='pm_deprovision_requests')return state.deprovisions.map(row=>({id:row.id,member_id:row.memberId,source:row.source,desired_active:row.desiredActive,status:row.status,blockers:structuredClone(row.blockers),version:row.version,created_at:row.createdAt,updated_at:row.updatedAt}));
 if(table==='pm_provisioning_users')return (state.users??[]).map(row=>({external_id:row.externalId,member_id:row.memberId,user_name:row.userName,display_name:row.displayName,source:row.source,active:row.active,version:row.version,created_at:row.createdAt,updated_at:row.updatedAt}));
 return (state.groupMappings??[]).map(row=>({id:row.id,external_id:row.externalId,display_name:row.displayName,source:row.source,role:row.role,team_id:row.teamId,version:row.version,created_at:row.createdAt,updated_at:row.updatedAt}));
}

export function provisioningStateFromTables(tables:Record<string,Record<string,unknown>[]>):ProvisioningState{
 const state=emptyProvisioningState(),config=tables.pm_provisioning_config?.[0];
 if(config){state.mode=String(config.mode) as ProvisioningState['mode'];state.version=Number(config.version);state.updatedAt=iso(config.updated_at);state.updatedBy=String(config.updated_by);state.scimTokenHashes=structuredClone((config.scim_token_hashes??[]) as string[]);}
 state.assignments=(tables.pm_provisioning_assignments??[]).map(row=>({externalId:String(row.external_id),memberId:String(row.member_id),teamId:row.team_id==null?null:String(row.team_id),role:String(row.role) as ProvisioningAssignment['role'],source:String(row.source) as ProvisioningAssignment['source']}));
 state.deprovisions=(tables.pm_deprovision_requests??[]).map(row=>({id:String(row.id),memberId:String(row.member_id),source:String(row.source) as ProvisioningDeprovision['source'],desiredActive:Boolean(row.desired_active),status:String(row.status) as ProvisioningDeprovision['status'],blockers:structuredClone((row.blockers??[]) as ProvisioningDeprovision['blockers']),version:Number(row.version),createdAt:iso(row.created_at),updatedAt:iso(row.updated_at)}));
 state.users=(tables.pm_provisioning_users??[]).map(row=>({externalId:String(row.external_id),memberId:String(row.member_id),userName:String(row.user_name),displayName:String(row.display_name),source:String(row.source) as ProvisioningUser['source'],active:Boolean(row.active),version:Number(row.version),createdAt:iso(row.created_at),updatedAt:iso(row.updated_at)}));
 state.groupMappings=(tables.pm_provisioning_group_mappings??[]).map(row=>({id:String(row.id),externalId:String(row.external_id),displayName:String(row.display_name),source:String(row.source) as ProvisioningGroupMapping['source'],role:String(row.role) as ProvisioningGroupMapping['role'],teamId:row.team_id==null?null:String(row.team_id),version:Number(row.version),createdAt:iso(row.created_at),updatedAt:iso(row.updated_at)}));
 return state;
}

export async function readProvisioningState(client:ProvisioningConnection,scope:string):Promise<ProvisioningState>{
 const tables:Record<string,Record<string,unknown>[]>={};
 tables.pm_provisioning_config=(await client.query('select mode,version,updated_at,updated_by,scim_token_hashes from pm_workspace.pm_provisioning_config where scope=$1',[scope])).rows;
 tables.pm_provisioning_assignments=(await client.query('select external_id,member_id,team_id,role,source from pm_workspace.pm_provisioning_assignments where scope=$1 order by source,external_id',[scope])).rows;
 tables.pm_deprovision_requests=(await client.query('select id,member_id,source,desired_active,status,blockers,version,created_at,updated_at from pm_workspace.pm_deprovision_requests where scope=$1 order by id',[scope])).rows;
 tables.pm_provisioning_users=(await client.query('select external_id,member_id,user_name,display_name,source,active,version,created_at,updated_at from pm_workspace.pm_provisioning_users where scope=$1 order by source,external_id',[scope])).rows;
 tables.pm_provisioning_group_mappings=(await client.query('select id,external_id,display_name,source,role,team_id,version,created_at,updated_at from pm_workspace.pm_provisioning_group_mappings where scope=$1 order by source,external_id',[scope])).rows;
 return provisioningStateFromTables(tables);
}

export async function writeProvisioningState(client:ProvisioningConnection,scope:string,before:ProvisioningState,after:ProvisioningState):Promise<void>{
 if(JSON.stringify(before)===JSON.stringify(after))return;
 if(after.version<before.version)fail('STATE_DATA','Provisioning state version cannot move backwards.',503);
 if(after.version>0&&JSON.stringify([before.mode,before.version,before.updatedAt,before.updatedBy,before.scimTokenHashes??[]])!==JSON.stringify([after.mode,after.version,after.updatedAt,after.updatedBy,after.scimTokenHashes??[]])){
  await client.query('insert into pm_workspace.pm_provisioning_config(scope,mode,version,updated_at,updated_by,scim_token_hashes) values($1,$2,$3,$4,$5,$6) on conflict(scope) do update set mode=excluded.mode,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by,scim_token_hashes=excluded.scim_token_hashes',[scope,after.mode,after.version,after.updatedAt,after.updatedBy,JSON.stringify(after.scimTokenHashes??[])]);
 }
 const previousAssignments=new Map(before.assignments.map(row=>[row.source+'\0'+row.externalId,row]));
 const nextAssignments=new Map(after.assignments.map(row=>[row.source+'\0'+row.externalId,row]));
 const removedAssignments=[...previousAssignments.entries()].filter(([key])=>!nextAssignments.has(key)).map(([,row])=>({source:row.source,externalId:row.externalId}));
 if(removedAssignments.length)await client.query("delete from pm_workspace.pm_provisioning_assignments a where a.scope=$1 and exists(select 1 from jsonb_to_recordset($2::jsonb) as r(source text, \"externalId\" text) where r.source=a.source and r.\"externalId\"=a.external_id)",[scope,JSON.stringify(removedAssignments)]);
 for(const [key,row] of nextAssignments)if(JSON.stringify(previousAssignments.get(key))!==JSON.stringify(row))await client.query('insert into pm_workspace.pm_provisioning_assignments(scope,external_id,member_id,team_id,role,source) values($1,$2,$3,$4,$5,$6) on conflict(scope,source,external_id) do update set member_id=excluded.member_id,team_id=excluded.team_id,role=excluded.role',[scope,row.externalId,row.memberId,row.teamId,row.role,row.source]);
 const previousDeprovisions=new Map(before.deprovisions.map(row=>[row.id,row]));
 const nextDeprovisions=new Map(after.deprovisions.map(row=>[row.id,row]));
 for(const id of previousDeprovisions.keys())if(!nextDeprovisions.has(id))fail('STATE_DATA','Permanent deprovision request deletion is not supported.',503);
 for(const [id,row] of nextDeprovisions)if(JSON.stringify(previousDeprovisions.get(id))!==JSON.stringify(row))await client.query('insert into pm_workspace.pm_deprovision_requests(scope,id,member_id,source,desired_active,status,blockers,version,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(scope,id) do update set desired_active=excluded.desired_active,status=excluded.status,blockers=excluded.blockers,version=excluded.version,updated_at=excluded.updated_at',[scope,row.id,row.memberId,row.source,row.desiredActive,row.status,JSON.stringify(row.blockers),row.version,row.createdAt,row.updatedAt]);
 const previousUsers=new Map((before.users??[]).map(row=>[row.source+':'+row.externalId,row]));
 const nextUsers=new Map((after.users??[]).map(row=>[row.source+':'+row.externalId,row]));
 for(const key of previousUsers.keys())if(!nextUsers.has(key))fail('STATE_DATA','Permanent provisioning user deletion is not supported.',503);
 for(const [key,row] of nextUsers)if(JSON.stringify(previousUsers.get(key))!==JSON.stringify(row))await client.query('insert into pm_workspace.pm_provisioning_users(scope,external_id,member_id,user_name,display_name,source,active,version,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(scope,source,external_id) do update set member_id=excluded.member_id,user_name=excluded.user_name,display_name=excluded.display_name,active=excluded.active,version=excluded.version,updated_at=excluded.updated_at',[scope,row.externalId,row.memberId,row.userName,row.displayName,row.source,row.active,row.version,row.createdAt,row.updatedAt]);
 const previousMappings=new Map((before.groupMappings??[]).map(row=>[row.id,row]));
 const nextMappings=new Map((after.groupMappings??[]).map(row=>[row.id,row]));
 for(const id of previousMappings.keys())if(!nextMappings.has(id))fail('STATE_DATA','Permanent provisioning Group mapping deletion is not supported.',503);
 for(const [id,row] of nextMappings)if(JSON.stringify(previousMappings.get(id))!==JSON.stringify(row))await client.query('insert into pm_workspace.pm_provisioning_group_mappings(scope,id,external_id,display_name,source,role,team_id,version,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(scope,id) do update set external_id=excluded.external_id,display_name=excluded.display_name,source=excluded.source,role=excluded.role,team_id=excluded.team_id,version=excluded.version,updated_at=excluded.updated_at',[scope,row.id,row.externalId,row.displayName,row.source,row.role,row.teamId,row.version,row.createdAt,row.updatedAt]);
}
