import type {AutomationState} from '../src/domain/automation-model.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';
import {fail} from '../src/domain/validation.ts';

export interface AutomationConnection {query(sql:string,values?:unknown[]):Promise<{rows:Record<string,any>[];rowCount?:number|null}>;}
export const AUTOMATION_TABLE_NAMES=[
 'pm_automation_rules','pm_automation_occurrences','pm_notifications','pm_integration_endpoints','pm_webhook_outbox','pm_automation_runs'
] as const;

type DurableKey='rules'|'occurrences'|'notifications'|'endpoints'|'outbox'|'runs';
type TableName=typeof AUTOMATION_TABLE_NAMES[number];
type Row=Record<string,unknown>;
interface Field {domain:string;column:string;timestamp?:boolean;json?:boolean;nullable?:boolean;}
interface Definition {key:DurableKey;table:TableName;identity:(row:Row)=>string;conflict:string[];fields:Field[];}
const f=(domain:string,column=domain,options:Omit<Field,'domain'|'column'>={}):Field=>({domain,column,...options});
const byId=(row:Row)=>String(row.id);
const DEFINITIONS:Definition[]=[
 {key:'rules',table:'pm_automation_rules',identity:byId,conflict:['id'],fields:[f('id'),f('teamId','team_id',{nullable:true}),f('name'),f('enabled'),f('condition','condition',{json:true}),f('effects','effects',{json:true}),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true}),f('deletedAt','deleted_at',{timestamp:true,nullable:true})]},
 {key:'occurrences',table:'pm_automation_occurrences',identity:byId,conflict:['id'],fields:[f('id'),f('ruleId','rule_id'),f('ruleVersion','rule_version'),f('subjectKey','subject_key'),f('sourceKey','source_key'),f('conditionKey','condition_key'),f('matchedAt','matched_at',{timestamp:true}),f('lastMatchedAt','last_matched_at',{timestamp:true}),f('resolvedAt','resolved_at',{timestamp:true,nullable:true}),f('notificationIds','notification_ids',{json:true}),f('outboxIds','outbox_ids',{json:true})]},
 {key:'notifications',table:'pm_notifications',identity:byId,conflict:['id'],fields:[f('id'),f('recipientId','recipient_id'),f('ruleId','rule_id'),f('occurrenceId','occurrence_id'),f('subjectKey','subject_key'),f('title'),f('summary'),f('href'),f('severity'),f('createdAt','created_at',{timestamp:true}),f('readAt','read_at',{timestamp:true,nullable:true}),f('version')]},
 {key:'endpoints',table:'pm_integration_endpoints',identity:byId,conflict:['id'],fields:[f('id'),f('name'),f('url'),f('encryptedSecret','encrypted_secret'),f('active'),f('version'),f('createdBy','created_by'),f('createdAt','created_at',{timestamp:true}),f('updatedAt','updated_at',{timestamp:true}),f('deletedAt','deleted_at',{timestamp:true,nullable:true})]},
 {key:'outbox',table:'pm_webhook_outbox',identity:byId,conflict:['id'],fields:[f('id'),f('endpointId','endpoint_id'),f('occurrenceId','occurrence_id'),f('effectIndex','effect_index'),f('eventType','event_type'),f('payload','payload',{json:true}),f('status'),f('attempts'),f('nextAttemptAt','next_attempt_at',{timestamp:true}),f('leaseToken','lease_token',{nullable:true}),f('leaseExpiresAt','lease_expires_at',{timestamp:true,nullable:true}),f('lastStatus','last_status',{nullable:true}),f('lastErrorCode','last_error_code',{nullable:true}),f('createdAt','created_at',{timestamp:true}),f('deliveredAt','delivered_at',{timestamp:true,nullable:true})]},
 {key:'runs',table:'pm_automation_runs',identity:byId,conflict:['id'],fields:[f('id'),f('startedAt','started_at',{timestamp:true}),f('finishedAt','finished_at',{timestamp:true}),f('rulesEvaluated','rules_evaluated'),f('subjectsMatched','subjects_matched'),f('occurrencesCreated','occurrences_created'),f('notificationsCreated','notifications_created'),f('outboxCreated','outbox_created'),f('resolved'),f('status'),f('errorCode','error_code',{nullable:true})]}
];
const definitionFor=(table:TableName)=>DEFINITIONS.find(row=>row.table===table)!;
const quote=(value:string)=>'"'+value+'"';
const iso=(value:unknown)=>value instanceof Date?value.toISOString():new Date(String(value)).toISOString();
function decode(value:unknown,field:Field):unknown{
 if(value==null)return field.nullable?null:value;
 if(field.timestamp)return iso(value);
 if(field.json)return structuredClone(value);
 return value;
}
function encode(value:unknown):unknown{
 if(value===undefined||value===null)return null;
 return value;
}
export function automationRows(state:AutomationState,table:TableName):Row[]{
 const def=definitionFor(table);
 return (state[def.key] as unknown as Row[]).map(row=>Object.fromEntries(def.fields.map(field=>[field.column,encode(row[field.domain])])));
}
export function automationStateFromTables(tables:Record<string,Record<string,unknown>[]>):AutomationState{
 const state=emptyAutomationState();
 for(const def of DEFINITIONS){
  const rows=(tables[def.table]??[]).map(raw=>Object.fromEntries(def.fields.map(field=>[field.domain,decode(raw[field.column],field)])));
  (state[def.key] as unknown as Row[]).push(...rows);
 }
 return state;
}
export async function readAutomationState(client:AutomationConnection,scope:string):Promise<AutomationState>{
 const tables:Record<string,Record<string,unknown>[]>={};
 for(const def of DEFINITIONS){
  const columns=def.fields.map(field=>quote(field.column)).join(',');
  const result=await client.query(`select ${columns} from pm_workspace.${def.table} where scope=$1 order by id`,[scope]);
  tables[def.table]=result.rows;
 }
 return automationStateFromTables(tables);
}
async function upsert(client:AutomationConnection,scope:string,def:Definition,row:Row):Promise<void>{
 const columns=['scope',...def.fields.map(field=>field.column)],values=[scope,...def.fields.map(field=>{
  const value=encode(row[field.domain]);
  return field.json&&value!==null?JSON.stringify(value):value;
 })];
 const conflict=['scope',...def.conflict],updates=def.fields.map(field=>field.column).filter(column=>!def.conflict.includes(column)).map(column=>`${quote(column)}=excluded.${quote(column)}`);
 const placeholders=values.map((_,index)=>`$${index+1}`).join(',');
 await client.query(`insert into pm_workspace.${def.table}(${columns.map(quote).join(',')}) values(${placeholders}) on conflict(${conflict.map(quote).join(',')}) do update set ${updates.join(',')}`,values);
}
export async function writeAutomationState(client:AutomationConnection,scope:string,before:AutomationState,after:AutomationState):Promise<void>{
 for(const def of DEFINITIONS){
  const previous=new Map((before[def.key] as unknown as Row[]).map(row=>[def.identity(row),row]));
  const next=new Map((after[def.key] as unknown as Row[]).map(row=>[def.identity(row),row]));
  const removed=[...previous.keys()].filter(id=>!next.has(id));
  if(removed.length)fail('STATE_DATA',`Permanent automation record deletion is not supported: ${def.key}`,503);
  for(const [identity,row] of next)if(JSON.stringify(previous.get(identity))!==JSON.stringify(row))await upsert(client,scope,def,row);
 }
}
