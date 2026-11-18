import {DESCRIPTION_MAX_LENGTH} from './limits.ts';
import {fail,record,text,dateOnly,identifier,DomainError} from './validation.ts';
import type {PlanningCommand,TemplateTask,PlanTask,PlanAllocation,TemplateFields,PlanFields} from './planning-model.ts';
function only(r:Record<string,unknown>,allowed:string[]){if(Object.keys(r).some(k=>!allowed.includes(k)))fail('VALIDATION','Unsupported planning fields.');}
const types=new Set(['SAVE_PROJECT_TEMPLATE','SUBMIT_PROJECT_TEMPLATE','ARCHIVE_PROJECT_TEMPLATE','DECIDE_PROJECT_TEMPLATE','PROPOSE_DEFAULT_TEMPLATES','TEMPLATE_FROM_PROJECT','CREATE_PROJECT_PLAN','SAVE_PROJECT_PLAN','SUBMIT_PROJECT_PLAN','DECIDE_PROJECT_PLAN']);
export function isPlanningCommand(c:{type:string}):c is PlanningCommand{return types.has(c.type);}
const num=(v:unknown,max=100000)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>max)fail('VALIDATION','Invalid planning amount.');return v;};
const ver=(v:unknown)=>{const n=num(v);if(!Number.isSafeInteger(n)||n<1)fail('VALIDATION','Invalid version.');return n;};
const sourceVersion=(v:unknown,projectId:unknown)=>{if(!projectId||typeof v!=='number'||!Number.isSafeInteger(v)||v<1)fail('VALIDATION','Invalid reviewed Project version.');return v;};
const day=(v:unknown)=>{const d=dateOnly(v);if(!d)fail('VALIDATION','A date is required.');return d;};
function list<T>(v:unknown,f:(v:unknown)=>T):T[]{if(!Array.isArray(v)||v.length>500)fail('VALIDATION','Invalid planning list (maximum 500).');return v.map(f);}
function task(v:unknown,plan=false):TemplateTask|PlanTask {const r=record(v);only(r,['id','parentId','title','description','role','estimatedHours','offsetDays','durationDays','priority','requiresReview','workstream',...(plan?['startDate','dueDate','existingTaskId','existingTaskVersion','pastPlannedHours']:[])]);const offset=num(r.offsetDays,3650),duration=num(r.durationDays,3650);if(!Number.isInteger(offset)||!Number.isInteger(duration)||duration<1)fail('VALIDATION','Duration and offset must be whole working days.');if(!['LOW','NORMAL','HIGH','URGENT'].includes(String(r.priority))||typeof r.requiresReview!=='boolean')fail('VALIDATION','Task priority and review flag are required.');const t:TemplateTask={id:identifier(r.id),parentId:r.parentId?identifier(r.parentId):'',title:text(r.title,'Title'),description:text(r.description??'','Description',DESCRIPTION_MAX_LENGTH,true),role:text(r.role,'Role',100),estimatedHours:num(r.estimatedHours),offsetDays:offset,durationDays:duration,priority:r.priority as TemplateTask['priority'],requiresReview:r.requiresReview,workstream:identifier(r.workstream)};return plan?{...t,startDate:day(r.startDate),dueDate:day(r.dueDate),...(r.existingTaskId?{existingTaskId:identifier(r.existingTaskId),existingTaskVersion:ver(r.existingTaskVersion),pastPlannedHours:num(r.pastPlannedHours??0)}:{})}:t;}
function allocation(v:unknown):PlanAllocation {const r=record(v);only(r,['taskId','memberId','weekStart','hours','existingAllocationId','existingAllocationVersion']);if(num(r.hours,168)===0&&!r.existingAllocationId)fail('VALIDATION','New allocation hours must be positive.');return {taskId:identifier(r.taskId),memberId:identifier(r.memberId),weekStart:day(r.weekStart),hours:num(r.hours,168),...(r.existingAllocationId?{existingAllocationId:identifier(r.existingAllocationId),existingAllocationVersion:ver(r.existingAllocationVersion)}:{})};}
function templateFields(v:unknown):TemplateFields {const r=record(v);return {title:text(r.title,'Title'),description:text(r.description??'','Description',DESCRIPTION_MAX_LENGTH,true),teamId:identifier(r.teamId),workstream:identifier(r.workstream),roles:list(r.roles,v=>text(v,'Role',100)),tasks:list(r.tasks,v=>task(v) as TemplateTask)};}
function planFields(v:unknown):PlanFields {const r=record(v),members=record(r.roleMembers),roleMembers:Record<string,string>={};for(const [k,v] of Object.entries(members)){if(['__proto__','constructor','prototype'].includes(k))fail('VALIDATION','Invalid role.');roleMembers[text(k,'Role',100)]=identifier(v);}return {title:text(r.title,'Title'),startDate:day(r.startDate),dueDate:day(r.dueDate),ownerId:identifier(r.ownerId),roleMembers,tasks:list(r.tasks,v=>task(v,true) as PlanTask),allocations:list(r.allocations,allocation),overloadReason:text(r.overloadReason??'','Overload reason',2000,true)};}
export function parsePlanningCommand(r:Record<string,unknown>):PlanningCommand|null {if(!types.has(String(r.type)))return null;const type=r.type as PlanningCommand['type'];const extras:Record<string,string[]>={PROPOSE_DEFAULT_TEMPLATES:[],SAVE_PROJECT_TEMPLATE:['id','version','fields'],TEMPLATE_FROM_PROJECT:['projectId','title'],CREATE_PROJECT_PLAN:['templateId','projectId','title','startDate','ownerId','teamId','workstream','reviewedProjectVersion'],SAVE_PROJECT_PLAN:['id','version','fields'],DECIDE_PROJECT_PLAN:['id','version','approved','reason'],DECIDE_PROJECT_TEMPLATE:['id','version','approved','reason']};only(r,['type',...(extras[type]??['id','version'])]);switch(type){case 'PROPOSE_DEFAULT_TEMPLATES':return {type};case 'SAVE_PROJECT_TEMPLATE':return {type,...(r.id?{id:identifier(r.id),version:ver(r.version)}:{}),fields:templateFields(r.fields)};case 'TEMPLATE_FROM_PROJECT':return {type,projectId:identifier(r.projectId),title:text(r.title,'Title')};case 'CREATE_PROJECT_PLAN':return {type,title:text(r.title,'Title'),startDate:day(r.startDate),ownerId:identifier(r.ownerId),...(r.templateId?{templateId:identifier(r.templateId)}:{}),...(r.projectId?{projectId:identifier(r.projectId)}:{}),...(r.teamId?{teamId:identifier(r.teamId)}:{}),...(r.workstream?{workstream:identifier(r.workstream)}:{}),...(Object.hasOwn(r,'reviewedProjectVersion')?{reviewedProjectVersion:sourceVersion(r.reviewedProjectVersion,r.projectId)}:{})};case 'SAVE_PROJECT_PLAN':return {type,id:identifier(r.id),version:ver(r.version),fields:planFields(r.fields)};case 'DECIDE_PROJECT_PLAN':case 'DECIDE_PROJECT_TEMPLATE':if(typeof r.approved!=='boolean')fail('VALIDATION','Approval must be boolean.');return {type,id:identifier(r.id),version:ver(r.version),approved:r.approved,reason:text(r.reason??'','Reason',2000,r.approved)};default:return {type,id:identifier(r.id),version:ver(r.version)};}}

function persisted<T>(read:()=>T):T {try{return read();}catch(error){if(error instanceof DomainError&&error.code==='VALIDATION')fail('STATE_DATA','Invalid persisted planning document.',503);throw error;}}

/** Validate durable documents without revalidating mutable catalog availability or approval-time dates. */
export function validatePlanningDocuments(state:import('./model.ts').State):void {persisted(()=>{
 const ids=new Set<string>();
 for(const row of state.current??[]){
  if(row.kind!=='planning')continue;
  const d=record(row.body.document);
  if(d.kind==='calendar')continue;
  if(row.entityId!==d.id||row.body.id!==d.id||ids.has(String(d.id)))fail('STATE_DATA','Planning document identity mismatch.',503);
  ids.add(String(d.id));
  const rawTasks=list(d.tasks,v=>record(v));
  const taskIds=new Set(rawTasks.map(t=>String(t.id)));
  if(taskIds.size!==rawTasks.length)fail('STATE_DATA','Duplicate planning task.',503);
  for(const t of rawTasks){const seen=new Set([String(t.id)]);let parent=String(t.parentId??'');while(parent){if(!taskIds.has(parent)||seen.has(parent))fail('STATE_DATA','Invalid planning task tree.',503);seen.add(parent);parent=String(rawTasks.find(x=>x.id===parent)!.parentId??'');}}
  identifier(d.id);ver(d.version);identifier(d.createdBy);
  if(!state.members.some(m=>m.id===d.createdBy)||typeof d.createdAt!=='string'||!Number.isFinite(Date.parse(d.createdAt))||typeof d.updatedAt!=='string'||!Number.isFinite(Date.parse(d.updatedAt)))fail('STATE_DATA','Invalid planning metadata.',503);
  if(d.kind==='template'){
   templateFields(d);identifier(d.familyId);ver(d.revision);
   if(!['DRAFT','SUBMITTED','PUBLISHED','RETURNED','ARCHIVED'].includes(String(d.status)))fail('STATE_DATA','Invalid template status.',503);
  } else if(d.kind==='plan'){
   planFields(d);num(d.calendarVersion);if(d.baselineAllocations!==undefined)list(d.baselineAllocations,allocation);
   if(!['DRAFT','SUBMITTED','APPROVED','RETURNED'].includes(String(d.status)))fail('STATE_DATA','Invalid plan status.',503);
   if(d.generatedTaskIds!==undefined||d.status==='APPROVED'){
    if(d.status!=='APPROVED'||d.generatedTaskIds===undefined)fail('STATE_DATA','Invalid generated task mapping.',503);
    const generated=record(d.generatedTaskIds);
    const expected=rawTasks.filter(t=>!t.existingTaskId).map(t=>String(t.id));
    if(Object.keys(generated).length!==expected.length||Object.keys(generated).length>500||new Set(Object.values(generated)).size!==Object.keys(generated).length)fail('STATE_DATA','Invalid generated task mapping.',503);
    for(const draftId of expected)if(!Object.hasOwn(generated,draftId))fail('STATE_DATA','Missing generated task mapping.',503);
    const projectId=identifier(d.projectId);
    if(!state.projects.some(p=>p.id===projectId))fail('STATE_DATA','Unknown approved project.',503);
    for(const [draftId,actualId] of Object.entries(generated)){
     identifier(draftId);identifier(actualId);
     if(!rawTasks.some(t=>t.id===draftId&&!t.existingTaskId))fail('STATE_DATA','Unknown generated task mapping.',503);
     const target=state.tasks.find(t=>t.id===actualId);
     if(!target||target.projectId!==projectId)fail('STATE_DATA','Generated task mapping must stay within approved project.',503);
    }
   }
   if(d.projectTaskSnapshot!==undefined){const snapshots=list(d.projectTaskSnapshot,v=>{const item=record(v);only(item,['id','parentId']);return {id:identifier(item.id),parentId:item.parentId?identifier(item.parentId):''};});if(new Set(snapshots.map(x=>x.id)).size!==snapshots.length)fail('STATE_DATA','Duplicate project snapshot identity.',503);}
   if(d.projectId&&d.status!=='APPROVED'&&!Array.isArray(d.projectTaskSnapshot))fail('STATE_DATA','Missing project task snapshot.',503);
  } else fail('STATE_DATA','Unknown planning document.',503);
 }
});}
