import {PRIVATE_DOCUMENTS,type PrivateKind} from '../src/domain/private-records.ts';
import type {State,CurrentRecord} from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';

export interface TableDefinition {
 table:string;
 key?:'members'|'projects'|'tasks'|'links'|'updates'|'outcomeLinks';
 allowDelete?:boolean;
 kind?:CurrentRecord['kind'];
 fields:Record<string,string>;
 optional?:string[];
 nullable?:string[];
}
const times={createdAt:'timestamptz',updatedAt:'timestamptz'};
export const PM_TABLES:TableDefinition[]=[
 ...Object.entries(PRIVATE_DOCUMENTS).map(([kind,table])=>({kind:kind as PrivateKind,table,fields:{id:'text',document:'jsonb'}})),
 {table:'members',key:'members',fields:{id:'text',name:'text',email:'text',googleSub:'text',role:'text',active:'boolean',version:'integer',createdAt:'timestamptz',defaultWeeklyCapacityHours:'numeric'},nullable:['defaultWeeklyCapacityHours']},
 {table:'workstreams',kind:'workstream',fields:{id:'text',teamId:'text',name:'text',description:'text',version:'integer',active:'boolean'},optional:['active']},
 {table:'projects',key:'projects',fields:{id:'text',title:'text',description:'text',ownerId:'text',startDate:'date',dueDate:'date',archived:'boolean',version:'integer',...times}},
 {table:'tasks',key:'tasks',fields:{id:'text',title:'text',description:'text',workstream:'text',projectId:'text',ownerId:'text',priority:'text',plannedStartDate:'date',dueDate:'date',status:'text',requiresReview:'boolean',workType:'text',estimatedHours:'numeric',version:'integer',createdBy:'text',...times},nullable:['estimatedHours']},
 {table:'task_links',key:'links',fields:{id:'text',sourceId:'text',targetId:'text',active:'boolean',createdAt:'timestamptz'}},
 {table:'task_updates',key:'updates',fields:{id:'text',taskId:'text',authorId:'text',kind:'text',message:'text',createdAt:'timestamptz'}},
 {table:'task_hierarchy',kind:'hierarchy',fields:{id:'text',parentId:'text'}},
 {table:'governance',kind:'governance',fields:{id:'text',kind:'text',projectId:'text',title:'text',ownerId:'text',description:'text',mitigation:'text',likelihood:'integer',impact:'integer',dueDate:'date',status:'text',version:'integer',createdBy:'text',...times,outcome:'text',rationale:'text',decidedBy:'text',decidedAt:'timestamptz'}},
 {table:'registrations',kind:'registration',fields:{id:'text',status:'text'}},
 {table:'member_logins',kind:'login',fields:{id:'text',at:'timestamptz'}}
 ,{table:'planning_documents',kind:'planning',fields:{id:'text',document:'jsonb'}}
 ,{table:'schedule_documents',kind:'schedule',fields:{id:'text',document:'jsonb'}}
 ,{table:'user_preferences',kind:'preferences',fields:{id:'text',document:'jsonb'}}
 ,{table:'outcome_links',key:'outcomeLinks',allowDelete:true,fields:{id:'text',kpiId:'bigint',targetKind:'text',targetId:'text',version:'integer',createdBy:'text',...times}}
];
export function tableRows(state:State,def:TableDefinition):Record<string,unknown>[] {
 const rows=def.key?(state[def.key]??[]).map((r,position)=>({...r,position})):(state.current??[]).flatMap((r,position)=>r.kind===def.kind?[{...r.body,id:r.entityId,position}]:[]);
 return rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[
  key,
  value===''&&(def.fields[key]==='date'||def.fields[key]==='timestamptz'||['projectId','decidedBy'].includes(key))?null:value
 ])));
}
export function stateFromTables(tables:Record<string,Record<string,unknown>[]>):State {
 const state:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
 const current:{position:number;row:CurrentRecord}[]=[];
 for(const def of PM_TABLES)for(const raw of tables[def.table]??[]){
  const row:Record<string,unknown>={};
  for(const [field,type] of Object.entries(def.fields)){
   const value=raw[field];
   if(value==null&&def.optional?.includes(field))continue;
   if(value==null&&def.nullable?.includes(field)){row[field]=null;continue;}
   row[field]=value==null?'':type==='timestamptz'?new Date(String(value)).toISOString():type==='numeric'||type==='bigint'?Number(value):value;
  }
  if(def.key){if(def.key==='outcomeLinks'&&!state.outcomeLinks)state.outcomeLinks=[];(state[def.key] as unknown as Record<string,unknown>[]).push(row);}
  else {
   const id=String(row.id);
   if(!['workstream','governance','planning','schedule'].includes(def.kind!))delete row.id;
   current.push({position:Number(raw.position),row:{id:def.kind+':'+id,kind:def.kind!,entityId:id,body:row}});
  }
 }
 state.current=current.sort((a,b)=>a.position-b.position).map(r=>r.row);
 return state;
}
