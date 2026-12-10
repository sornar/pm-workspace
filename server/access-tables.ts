import type {AccessState} from '../src/domain/access.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fail} from '../src/domain/validation.ts';

export interface AccessConnection {query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount?:number|null}>;}
export const ACCESS_TABLE_NAMES=['pm_workspace_roles','pm_team_memberships','pm_project_teams','pm_access_cutover'] as const;
type TableName=typeof ACCESS_TABLE_NAMES[number];
type Row=Record<string,unknown>;
type CollectionKey='workspaceRoles'|'teamMemberships'|'projectTeams';
interface Field {domain:string;column:string;timestamp?:boolean;}
interface CollectionDefinition {table:Exclude<TableName,'pm_access_cutover'>;key:CollectionKey;fields:Field[];}
const f=(domain:string,column=domain,options:Omit<Field,'domain'|'column'>={}):Field=>({domain,column,...options});
const DEFINITIONS:CollectionDefinition[]=[
 {table:'pm_workspace_roles',key:'workspaceRoles',fields:[f('id'),f('memberId','member_id'),f('role'),f('version'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true})]},
 {table:'pm_team_memberships',key:'teamMemberships',fields:[f('id'),f('memberId','member_id'),f('teamId','team_id'),f('role'),f('active'),f('version'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true}),f('source')]},
 {table:'pm_project_teams',key:'projectTeams',fields:[f('id'),f('projectId','project_id'),f('teamId','team_id'),f('version'),f('createdAt','created_at',{timestamp:true})]}
];
const quote=(value:string)=>'"'+value+'"';
const iso=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
const decode=(value:unknown,field:Field)=>field.timestamp?iso(value):value;
const definitionFor=(table:Exclude<TableName,'pm_access_cutover'>)=>DEFINITIONS.find(row=>row.table===table)!;

export function accessRows(state:AccessState,table:TableName):Row[]{
 if(table==='pm_access_cutover')return state.cutover?[{mode:state.cutover.mode,version:state.cutover.version,updated_at:state.cutover.updatedAt,updated_by:state.cutover.updatedBy}]:[];
 const def=definitionFor(table);
 return (state[def.key] as unknown as Row[]).map(row=>Object.fromEntries(def.fields.map(field=>[field.column,row[field.domain]])));
}

export function accessStateFromTables(tables:Record<string,Record<string,unknown>[]>):AccessState{
 const state=emptyAccessState();
 for(const def of DEFINITIONS){
  const rows=(tables[def.table]??[]).map(raw=>Object.fromEntries(def.fields.map(field=>[field.domain,decode(raw[field.column],field)])));
  (state[def.key] as unknown as Row[]).push(...rows);
 }
 const cutover=tables.pm_access_cutover?.[0];
 if(cutover)state.cutover={mode:String(cutover.mode) as 'COMPATIBILITY'|'ENFORCED',version:Number(cutover.version),updatedAt:iso(cutover.updated_at),updatedBy:String(cutover.updated_by)};
 return state;
}

export async function readAccessState(client:AccessConnection,scope:string):Promise<AccessState>{
 const tables:Record<string,Record<string,unknown>[]>={};
 for(const table of ACCESS_TABLE_NAMES){
  if(table==='pm_access_cutover'){
   const result=await client.query('select mode,version,updated_at,updated_by from pm_workspace.pm_access_cutover where scope=$1',[scope]);
   tables[table]=result.rows;
   continue;
  }
  const def=definitionFor(table),columns=def.fields.map(field=>quote(field.column)).join(',');
  const result=await client.query(`select ${columns} from pm_workspace.${table} where scope=$1 order by id`,[scope]);
  tables[table]=result.rows;
 }
 return accessStateFromTables(tables);
}

async function upsertCollection(client:AccessConnection,scope:string,def:CollectionDefinition,row:Row):Promise<void>{
 const columns=['scope',...def.fields.map(field=>field.column)],values=[scope,...def.fields.map(field=>row[field.domain])];
 const placeholders=values.map((_,index)=>`$${index+1}`).join(',');
 const updates=def.fields.map(field=>field.column).filter(column=>column!=='id').map(column=>`${quote(column)}=excluded.${quote(column)}`);
 await client.query(`insert into pm_workspace.${def.table}(${columns.map(quote).join(',')}) values(${placeholders}) on conflict(${quote('scope')},${quote('id')}) do update set ${updates.join(',')}`,values);
}

export async function writeAccessState(client:AccessConnection,scope:string,before:AccessState,after:AccessState):Promise<void>{
 for(const def of DEFINITIONS){
  const previous=new Map((before[def.key] as unknown as Row[]).map(row=>[String(row.id),row]));
  const next=new Map((after[def.key] as unknown as Row[]).map(row=>[String(row.id),row]));
  const removed=[...previous.keys()].filter(id=>!next.has(id));
  if(removed.length&&def.key!=='projectTeams')fail('STATE_DATA',`Permanent access record deletion is not supported: ${def.key}`,503);
  if(def.key==='projectTeams')for(const id of removed)await client.query('delete from pm_workspace.pm_project_teams where scope=$1 and id=$2',[scope,id]);
  for(const [id,row] of next)if(JSON.stringify(previous.get(id))!==JSON.stringify(row))await upsertCollection(client,scope,def,row);
 }
 if(JSON.stringify(before.cutover??null)!==JSON.stringify(after.cutover??null)){
  if(!after.cutover)fail('STATE_DATA','Access cutover state cannot be permanently deleted.',503);
  const row=after.cutover;
  await client.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,$3,$4,$5) on conflict(scope) do update set mode=excluded.mode,version=excluded.version,updated_at=excluded.updated_at,updated_by=excluded.updated_by',[scope,row.mode,row.version,row.updatedAt,row.updatedBy]);
 }
}
