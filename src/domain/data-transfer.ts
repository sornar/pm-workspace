import type {Command,SessionInfo,WorkspaceData} from './model.ts';
import {parseEnvelope} from './validation.ts';

export type ImportKind='tasks'|'projects'|'governance'|'members'|'workstreams'|'updates';
export type DataRow=Record<string,string|number|boolean|null|undefined>;
export const columns:Record<ImportKind,string[]>={
 tasks:['id','version','title','description','workstream','projectId','ownerId','priority','plannedStartDate','dueDate','requiresReview','workType','estimatedHours','parentTaskId','status'],
 projects:['id','version','title','description','ownerId','startDate','dueDate','archived'],
 governance:['id','version','kind','projectId','title','ownerId','description','mitigation','likelihood','impact','dueDate','status','outcome','rationale','decidedBy','decidedAt'],
 members:['id','version','name','email','role','active'],
 workstreams:['id','version','teamId','name','description','active'],
 updates:['id','kind','message'],
};
export interface ImportRow {line:number;input:DataRow;command?:Command;requestId:string;state:'ready'|'invalid'|'saved'|'failed'|'checking'|'skipped';reason?:string;resultId?:string;}
const error=(message:string):never=>{throw Error(message);};
const str=(row:DataRow,key:string,fallback='')=>String(row[key]??fallback).trim();
function boolean(row:DataRow,key:string,fallback:boolean){const v=str(row,key,String(fallback)).toLowerCase();if(v==='true')return true;if(v==='false')return false;return error(`${key}: use true or false`);}
export function prepareImport(kind:ImportKind,rows:DataRow[],data:WorkspaceData,session:SessionInfo):ImportRow[]{
 if(!rows.length||rows.length>200)throw Error('Import 1–200 rows at a time.');
 const seen=new Set<string>(),enforced=data.access?.mode==='ENFORCED',legacyPm=session.actor.role==='PM',workspaceAdmin=data.access?.workspaceAdmin??legacyPm,manageableTeams=new Set(data.access?.manageableTeamIds??[]);
 const canManageWorkstream=(id:string)=>!enforced?legacyPm:workspaceAdmin||manageableTeams.has(data.workstreams.find(row=>row.id===id)?.teamId??'');
 const canManageProject=(id:string)=>{if(!enforced)return legacyPm;if(workspaceAdmin)return true;const teams=(data.access?.projectTeams??[]).filter(row=>row.projectId===id).map(row=>row.teamId);return teams.length===1&&manageableTeams.has(teams[0]);};
 return rows.map((input,index)=>{
  const row:ImportRow={line:index+2,input,requestId:crypto.randomUUID(),state:'ready'};
  try{
   const unknown=Object.keys(input).filter(k=>!columns[kind].includes(k));if(unknown.length)error(`Unsupported columns: ${unknown.join(', ')}`);
   const id=str(input,'id');
   if(id&&kind!=='updates'){if(seen.has(id))error('Duplicate ID in this file');seen.add(id);}
   if(['projects','members'].includes(kind)&&!workspaceAdmin)error('Only a Workspace Admin can import this data');
   const records=kind==='updates'?data.tasks:data[kind];
   const existing=id?records.find(r=>r.id===id):undefined;
   if(id&&!existing)error('ID does not exist. Leave id blank to create a record.');
   const old=existing as unknown as DataRow|undefined;
   const version=Number(input.version);
   if(id&&kind!=='updates'&&(!Number.isSafeInteger(version)||version!==old?.version))error('Version changed or missing. Export the latest record before editing.');
   const readOnly=(key:string,defaultValue:string)=>{if(input[key]!==undefined&&str(input,key)!==String(old?.[key]??defaultValue))error(`${key} is read-only in imports; use the workspace action.`);};
   const owner=str(input,'ownerId',String(old?.ownerId??session.actor.id));
   const requireOwner=(manager=workspaceAdmin)=>{if(!data.members.some(m=>m.id===owner&&m.active))error('ownerId must identify an active member');if(!manager&&(owner!==session.actor.id||(old&&old.ownerId!==session.actor.id)))error('Members can edit only records they own');};
   const project=str(input,'projectId',String(old?.projectId??''));
   const requireProject=()=>{if(project&&!data.projects.some(p=>p.id===project&&!p.archived))error('projectId must identify an active project');};
   const fields=(keys:string[]):DataRow=>Object.fromEntries(keys.filter(k=>input[k]!==undefined).map(k=>[k,input[k]]));
   let command:unknown;
   switch(kind){
    case 'tasks':{
     const workstream=str(input,'workstream',String(old?.workstream??'')),taskManager=canManageWorkstream(workstream);if(!data.workstreams.some(w=>w.id===workstream&&(w.active!==false||old?.workstream===w.id)))error('workstream must identify an active workstream');
     requireOwner(taskManager);requireProject();readOnly('status','NOT_STARTED');if(id)readOnly('parentTaskId','');
     if(!taskManager&&input.requiresReview!==undefined&&boolean(input,'requiresReview',false)!==(old?.requiresReview??false))error('Only a task manager can change review requirements');
     const workType=str(input,'workType',String(old?.workType??''));if(!['BAU','PROJECT','ADHOC'].includes(workType))error('workType must be BAU, PROJECT or ADHOC');if(workType==='PROJECT'&&!project)error('PROJECT work requires projectId');
     const rawEstimate=input.estimatedHours??old?.estimatedHours??null,estimatedHours=rawEstimate==null||rawEstimate===''?null:Number(rawEstimate);if((!id||input.estimatedHours!==undefined)&&(!Number.isFinite(estimatedHours)||Number(estimatedHours)<=0))error('estimatedHours must be a positive number');
     const f={...fields(['title','description','plannedStartDate','dueDate','priority']),ownerId:owner,projectId:project,workstream,...(input.requiresReview!==undefined?{requiresReview:boolean(input,'requiresReview',false)}:{}),...(!id||input.workType!==undefined?{workType}:{}),...(!id||input.estimatedHours!==undefined?{estimatedHours}: {})};
     if(id){const patch=Object.fromEntries(Object.entries(f).filter(([k,v])=>v!==old?.[k]));if(!Object.keys(patch).length){row.state='skipped';row.reason='No changes';return row;}if(['DONE','CANCELLED'].includes(String(old?.status))&&Object.keys(patch).some(k=>k!=='requiresReview'))error('Reopen the task before editing its details');command={type:'UPDATE_TASK',id,version,patch};}
     else {const parentId=str(input,'parentTaskId'),parent=data.tasks.find(t=>t.id===parentId);if(parentId&&!parent)error('Import parent tasks first, then use their exported IDs for subtasks.');if(parent&&(parent.parentTaskId||parent.projectId!==project))error('Subtasks require a top-level parent in the same project');command=parent?{type:'CREATE_SUBTASK',parentId,parentVersion:parent.version,fields:f}:{type:'CREATE_TASK',fields:f};}
     break;
    }
    case 'projects':{requireOwner();readOnly('archived','false');const f={...fields(['title','description','startDate','dueDate']),ownerId:owner};command=id?{type:'UPDATE_PROJECT',id,version,patch:f}:{type:'CREATE_PROJECT',fields:f};break;}
    case 'governance':{
     requireOwner(canManageProject(project));requireProject();readOnly('outcome','PROPOSED');for(const key of ['rationale','decidedBy','decidedAt'])readOnly(key,'');if(old?.kind==='DECISION'&&old.outcome!=='PROPOSED')error('Final decisions cannot be edited');
     const f:DataRow={...Object.fromEntries(['kind','title','description','mitigation','dueDate','status'].map(k=>[k,input[k]??old?.[k]??({kind:'RISK',status:'OPEN'} as DataRow)[k]??''])),ownerId:owner,projectId:project,likelihood:Number(input.likelihood??old?.likelihood??3),impact:Number(input.impact??old?.impact??3)};
     if(old&&(f.kind!==old.kind||project!==old.projectId))error('Record kind and project cannot change');
     command=id?{type:'UPDATE_GOVERNANCE',id,version,fields:f}:{type:'CREATE_GOVERNANCE',fields:f};break;
    }
    case 'members':{
     if(id){readOnly('email','');command={type:'UPDATE_MEMBER',id,version,...fields(['name','role']),...(input.active!==undefined?{active:boolean(input,'active',true)}:{})};}
     else {if(!boolean(input,'active',true))error('New members must be active');if(data.members.some(m=>m.email.toLowerCase()===str(input,'email').toLowerCase()))error('Email already exists. Use the exported ID to update.');command={type:'INVITE_MEMBER',name:str(input,'name'),email:str(input,'email'),role:str(input,'role','MEMBER')};}break;
    }
    case 'workstreams':{readOnly('active','true');const teamId=str(input,'teamId',String(old?.teamId??''));if(id)readOnly('teamId',String(old?.teamId??''));else if(!data.teams.some(t=>t.id===teamId&&t.active))error('teamId must identify an active team');if(!(enforced?workspaceAdmin||manageableTeams.has(teamId):legacyPm))error('This Team is outside your Workstream management scope');command=id?{type:'UPDATE_WORKSTREAM',id,version,name:str(input,'name',String(old?.name??'')),description:str(input,'description',String(old?.description??''))}:{type:'CREATE_WORKSTREAM',teamId,name:str(input,'name'),description:str(input,'description')};break;}
    case 'updates':if(!id)error('id must identify the task to update');if(!canManageWorkstream(String(old?.workstream??''))&&old?.ownerId!==session.actor.id)error('Members can update only their own tasks');command={type:'ADD_UPDATE',id,kind:str(input,'kind','PROGRESS'),message:str(input,'message')};break;
   }
   row.command=parseEnvelope({requestId:row.requestId,command}).command;
  }catch(e){row.state='invalid';row.reason=e instanceof Error?e.message:'Invalid row';}
  return row;
 });
}

/** RFC 4180 quoting, BOM and multiline cells. Never silently shift columns. */
export function parseCsv(text:string,maxRows=200):DataRow[]{
 const records:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
 const push=()=>{row.push(cell);cell='';closed=false;};
 const finish=()=>{push();if(row.some(v=>v!==''))records.push(row);row=[];if(records.length>maxRows+1)error(`Import up to ${maxRows} rows at a time.`);};
 const value=text.replace(/^\uFEFF/,'');
 for(let i=0;i<value.length;i++){const c=value[i];if(quoted){if(c==='"'){if(value[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}else if(c==='"'){if(cell||closed)error('Invalid CSV quoting');quoted=true;}else if(c===',')push();else if(c==='\n'||c==='\r'){if(c==='\r'&&value[i+1]==='\n')i++;finish();}else{if(closed)error('Unexpected text after quoted CSV cell');cell+=c;}}
 if(quoted)error('Unclosed CSV quote');if(cell||row.length||closed)finish();
 const headers=records.shift()?.map(h=>h.trim())??[];
 if(!headers.length||headers.some(h=>!h)||new Set(headers).size!==headers.length)error('Provide unique, non-empty column headers');
 return records.map((r,i)=>{if(r.length!==headers.length)error(`Row ${i+2}: column count does not match headers`);return Object.fromEntries(headers.map((h,j)=>[h,r[j]]));});
}
export function csvText(headers:string[],rows:DataRow[]):string{
 const quote=(value:unknown)=>'"'+String(value??'').replaceAll('"','""')+'"';
 // Keep typed finite numbers usable while prefixing potentially executable text.
 const safe=(value:unknown)=>{const s=String(value??'');return typeof value==='number'&&Number.isFinite(value)?s:/^\s*[\t\r\n=+@\-＝＋－＠]/u.test(s)?"'"+s:s;};
 const safeHeaders=headers.map(safe);
 if(new Set(safeHeaders.map(header=>header.trim())).size!==safeHeaders.length)throw Error('CSV export column names collide after safety escaping.');
 return '\uFEFF'+[safeHeaders.map(quote).join(','),...rows.map(row=>headers.map(h=>quote(safe(Object.hasOwn(row,h)?row[h]:undefined))).join(','))].join('\r\n');
}

export function exportRows(kind:ImportKind,records:object[]):DataRow[]{return records.map(record=>{const row=record as DataRow;return kind==='workstreams'?{...row,active:row.active!==false}:{...row};});}
