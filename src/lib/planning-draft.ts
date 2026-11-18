import type {TemplateFields,PlanFields} from '../domain/planning-model.ts';

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const strings=(row:Record<string,unknown>,keys:string[])=>keys.every(key=>typeof row[key]==='string');
const finite=(value:unknown)=>typeof value==='number'&&Number.isFinite(value);
const optional=(row:Record<string,unknown>,key:string,check:(value:unknown)=>boolean)=>row[key]===undefined||check(row[key]);

// Recovery accepts unfinished fields, but never malformed controls or recursive trees.
// Server command validation remains authoritative when the user explicitly saves.
function safeTasks(value:unknown,plan:boolean):boolean{
 if(!Array.isArray(value)||value.length>500)return false;
 const parents=new Map<string,string>();
 for(const row of value){
  if(!object(row)||!strings(row,['id','parentId','title','description','role','workstream'])||!row.id||parents.has(row.id as string))return false;
  if(!['estimatedHours','offsetDays','durationDays'].every(key=>finite(row[key]))||typeof row.requiresReview!=='boolean'||!['LOW','NORMAL','HIGH','URGENT'].includes(String(row.priority)))return false;
  if(plan&&(!strings(row,['startDate','dueDate'])||!optional(row,'existingTaskId',v=>typeof v==='string')||!optional(row,'existingTaskVersion',finite)||!optional(row,'pastPlannedHours',finite)))return false;
  parents.set(row.id as string,row.parentId as string);
 }
 for(const id of parents.keys()){
  const seen=new Set<string>();let cursor=id;
  while(cursor){if(seen.has(cursor)||!parents.has(cursor))return false;seen.add(cursor);cursor=parents.get(cursor)!;}
 }
 return true;
}
export function isTemplateDraft(value:unknown):value is TemplateFields{
 return object(value)&&strings(value,['title','description','teamId','workstream'])&&Array.isArray(value.roles)&&value.roles.length<=500&&value.roles.every(role=>typeof role==='string')&&safeTasks(value.tasks,false);
}
export function isPlanDraft(value:unknown):value is PlanFields{
 if(!object(value)||!strings(value,['title','startDate','dueDate','ownerId'])||!optional(value,'overloadReason',v=>typeof v==='string')||!object(value.roleMembers)||!safeTasks(value.tasks,true)||!Array.isArray(value.allocations)||value.allocations.length>500)return false;
 if(Object.entries(value.roleMembers).some(([key,member])=>['__proto__','constructor','prototype'].includes(key)||typeof member!=='string'))return false;
 return value.allocations.every(row=>object(row)&&strings(row,['taskId','memberId','weekStart'])&&finite(row.hours)&&optional(row,'existingAllocationId',v=>typeof v==='string')&&optional(row,'existingAllocationVersion',finite));
}
