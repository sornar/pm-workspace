import type {FteState} from '../src/domain/fte-model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
import {fail} from '../src/domain/validation.ts';

export interface FteConnection {query(sql:string,values?:unknown[]):Promise<{rows:Record<string,any>[];rowCount?:number|null}>;}
export const FTE_TABLE_NAMES=[
 'pm_task_supporters','pm_fte_capacity_overrides','pm_fte_capacity_requests','pm_fte_plan_allocations','pm_fte_plan_requests','pm_fte_actual_entries','pm_fte_week_sheets','pm_fte_owner_reviews','pm_fte_reopen_windows'
] as const;

export type FteCollectionKey=keyof FteState;
type CollectionKey=FteCollectionKey;
type Row=Record<string,unknown>;
interface Field {domain:string;column:string;nullableEmpty?:boolean;date?:boolean;timestamp?:boolean;time?:boolean;numeric?:boolean;}
interface Definition {
 key:CollectionKey;
 table:typeof FTE_TABLE_NAMES[number];
 conflict:string[];
 deletable:boolean;
 identity:(row:Row)=>string;
 fields:Field[];
}
const f=(domain:string,column=domain,options:Omit<Field,'domain'|'column'>={}):Field=>({domain,column,...options});
const byId=(row:Row)=>String(row.id);
const DEFINITIONS:Definition[]=[
 {key:'supporters',table:'pm_task_supporters',conflict:['task_id','member_id'],deletable:false,identity:r=>`${r.taskId}\0${r.memberId}`,fields:[f('taskId','task_id'),f('memberId','member_id'),f('active'),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true})]},
 {key:'capacityOverrides',table:'pm_fte_capacity_overrides',conflict:['id'],deletable:false,identity:byId,fields:[f('id'),f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('capacityHours','capacity_hours',{numeric:true}),f('reasonCategory','reason_category'),f('note'),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true})]},
 {key:'capacityRequests',table:'pm_fte_capacity_requests',conflict:['id'],deletable:false,identity:byId,fields:[f('id'),f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('currentCapacityHours','current_capacity_hours',{numeric:true}),f('requestedCapacityHours','requested_capacity_hours',{numeric:true}),f('reasonCategory','reason_category'),f('reasonDetail','reason_detail'),f('status'),f('requestedBy','requested_by'),f('requestedAt','requested_at',{timestamp:true}),f('decidedBy','decided_by',{nullableEmpty:true}),f('decidedAt','decided_at',{nullableEmpty:true,timestamp:true}),f('decisionNote','decision_note'),f('version')]},
 {key:'planAllocations',table:'pm_fte_plan_allocations',conflict:['id'],deletable:true,identity:byId,fields:[f('id'),f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('workType','work_type'),f('taskId','task_id',{nullableEmpty:true}),f('plannedHours','planned_hours',{numeric:true}),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true})]},
 {key:'planRequests',table:'pm_fte_plan_requests',conflict:['id'],deletable:false,identity:byId,fields:[f('id'),f('allocationId','allocation_id'),f('memberId','member_id'),f('taskId','task_id',{nullableEmpty:true}),f('weekStart','week_start',{date:true}),f('currentHours','current_hours',{numeric:true}),f('requestedHours','requested_hours',{numeric:true}),f('reason'),f('status'),f('requestedBy','requested_by'),f('requestedAt','requested_at',{timestamp:true}),f('decidedBy','decided_by',{nullableEmpty:true}),f('decidedAt','decided_at',{nullableEmpty:true,timestamp:true}),f('decisionNote','decision_note'),f('version')]},
 {key:'actualEntries',table:'pm_fte_actual_entries',conflict:['id'],deletable:true,identity:byId,fields:[f('id'),f('memberId','member_id'),f('workDate','work_date',{date:true}),f('workType','work_type'),f('taskId','task_id',{nullableEmpty:true}),f('entryMode','entry_mode'),f('startTime','start_time',{nullableEmpty:true,time:true}),f('endTime','end_time',{nullableEmpty:true,time:true}),f('elapsedHours','elapsed_hours',{numeric:true}),f('actualHours','actual_hours',{numeric:true}),f('note'),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true})]},
 {key:'weekSheets',table:'pm_fte_week_sheets',conflict:['member_id','week_start'],deletable:false,identity:r=>`${r.memberId}\0${r.weekStart}`,fields:[f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('status'),f('version'),f('submittedAt','submitted_at',{nullableEmpty:true,timestamp:true}),f('closedAt','closed_at',{nullableEmpty:true,timestamp:true}),f('closedBy','closed_by',{nullableEmpty:true})]},
 {key:'ownerReviews',table:'pm_fte_owner_reviews',conflict:['id'],deletable:false,identity:byId,fields:[f('id'),f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('taskId','task_id'),f('ownerId','owner_id'),f('status'),f('reviewedSubmissionVersion','reviewed_submission_version'),f('reviewedActualHash','reviewed_actual_hash'),f('comment'),f('decidedAt','decided_at',{nullableEmpty:true,timestamp:true}),f('version')]},
 {key:'reopenWindows',table:'pm_fte_reopen_windows',conflict:['id'],deletable:false,identity:byId,fields:[f('id'),f('memberId','member_id'),f('weekStart','week_start',{date:true}),f('reasonCategory','reason_category'),f('reasonDetail','reason_detail'),f('openedBy','opened_by'),f('openedAt','opened_at',{timestamp:true}),f('expiresAt','expires_at',{timestamp:true}),f('closedAt','closed_at',{nullableEmpty:true,timestamp:true}),f('version')]}
];
const quote=(value:string)=>'"'+value+'"';
// PostgreSQL DATE is a calendar day, not a UTC instant. pg's Date fallback uses
// local midnight, which becomes the previous UTC day in positive-offset zones.
const dateValue=(value:unknown)=>value instanceof Date?`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`:String(value).slice(0,10);
const timestampValue=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
const timeValue=(value:unknown)=>String(value).slice(0,5);
function decodeValue(value:unknown,field:Field):unknown {
 if(value==null)return field.nullableEmpty?'':null;
 if(field.numeric)return Number(value);
 if(field.date)return dateValue(value);
 if(field.timestamp)return timestampValue(value);
 if(field.time)return timeValue(value);
 return value;
}
function encodeValue(value:unknown,field:Field):unknown {
 if(value===null||value===undefined)return null;
 if(field.nullableEmpty&&value==='')return null;
 return value;
}
function decodeRows(rows:Record<string,unknown>[],definition:Definition):Row[] {
 return rows.map(raw=>Object.fromEntries(definition.fields.map(field=>[field.domain,decodeValue(raw[field.column],field)])));
}
export async function readFteState(client:FteConnection,scope:string):Promise<FteState> {
 const state=emptyFteState();
 for(const definition of DEFINITIONS){
  const columns=definition.fields.map(field=>field.date?`${quote(field.column)}::text as ${quote(field.column)}`:quote(field.column)).join(',');
  const order=definition.conflict.map(quote).join(',');
  const result=await client.query(`select ${columns} from pm_workspace.${definition.table} where scope=$1 order by ${order}`,[scope]);
  (state[definition.key] as unknown as Row[]).push(...decodeRows(result.rows,definition));
 }
 return state;
}
async function upsertRow(client:FteConnection,scope:string,definition:Definition,row:Row):Promise<void>{
 const columns=['scope',...definition.fields.map(field=>field.column)];
 const values=[scope,...definition.fields.map(field=>encodeValue(row[field.domain],field))];
 const conflict=['scope',...definition.conflict];
 const updates=definition.fields.map(field=>field.column).filter(column=>!definition.conflict.includes(column)).map(column=>`${quote(column)}=excluded.${quote(column)}`);
 const placeholders=values.map((_,index)=>`$${index+1}`).join(',');
 const updateSql=updates.length?` do update set ${updates.join(',')}`:' do nothing';
 await client.query(`insert into pm_workspace.${definition.table}(${columns.map(quote).join(',')}) values(${placeholders}) on conflict(${conflict.map(quote).join(',')})${updateSql}`,values);
}
async function deleteRow(client:FteConnection,scope:string,definition:Definition,row:Row):Promise<void>{
 const fields=definition.conflict.map(column=>{
  const field=definition.fields.find(item=>item.column===column);if(!field)throw Error(`Missing FTE conflict field: ${column}`);return field;
 });
 const values=[scope,...fields.map(field=>encodeValue(row[field.domain],field))];
 const where=['scope',...definition.conflict].map((column,index)=>`${quote(column)}=$${index+1}`).join(' and ');
 await client.query(`delete from pm_workspace.${definition.table} where ${where}`,values);
}
export async function writeFteState(client:FteConnection,scope:string,before:FteState,after:FteState):Promise<void>{
 for(const definition of DEFINITIONS){
  const previousRows=before[definition.key] as unknown as Row[],nextRows=after[definition.key] as unknown as Row[];
  const previous=new Map(previousRows.map(row=>[definition.identity(row),row]));
  const next=new Map(nextRows.map(row=>[definition.identity(row),row]));
  const removed=[...previous].filter(([identity])=>!next.has(identity));
  if(removed.length&&!definition.deletable)fail('STATE_DATA',`Permanent FTE record deletion is not supported: ${definition.key}`,503);
  for(const [,row] of removed)await deleteRow(client,scope,definition,row);
  for(const [identity,row] of next)if(JSON.stringify(previous.get(identity))!==JSON.stringify(row))await upsertRow(client,scope,definition,row);
 }
}
