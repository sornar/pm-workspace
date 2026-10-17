import type {State,Task,WorkspaceData} from './model.ts';
import {fail} from './validation.ts';

// Current rows are authoritative after migration; audit reconstruction supports legacy Sheets.
export function taskParents(state:Pick<State,'activity'|'tasks'|'current'>):Map<string,string>{
 const parents=new Map<string,string>();const tasks=new Map(state.tasks.map(t=>[t.id,t]));
 const hierarchy=state.current?state.current.filter(r=>r.kind==='hierarchy').map(r=>({entityId:r.entityId,changes:r.body})):state.activity.filter(e=>e.action==='CREATE_SUBTASK');
 for(const event of hierarchy){
  const parentId=event.changes.parentId;
  if(typeof parentId!=='string'||!tasks.has(parentId)||!tasks.has(event.entityId)||parents.has(event.entityId)||tasks.get(parentId)!.projectId!==tasks.get(event.entityId)!.projectId)fail('TASK_HIERARCHY','โครงสร้างงานย่อยไม่ถูกต้อง',503);
  parents.set(event.entityId,parentId);
 }
 for(const id of parents.keys()){const seen=new Set<string>();let current:string|undefined=id;while(current){if(seen.has(current))fail('TASK_HIERARCHY','โครงสร้างงานย่อยไม่ถูกต้อง',503);seen.add(current);current=parents.get(current);}}
 return parents;
}

export function projectTaskGroups(tasks:Task[],data:WorkspaceData){
 const groups=new Map<string,Task[]>();
 for(const task of tasks){const list=groups.get(task.projectId)??[];list.push(task);groups.set(task.projectId,list);}
 return [...groups].map(([id,items])=>{
  const visible=new Set(items.map(t=>t.id));const ordered:Task[]=[];const seen=new Set<string>();
  const visit=(task:Task)=>{if(seen.has(task.id))return;seen.add(task.id);ordered.push(task);items.filter(t=>t.parentTaskId===task.id).forEach(visit);};
  items.filter(t=>!t.parentTaskId||!visible.has(t.parentTaskId)).forEach(visit);items.forEach(visit);
  return {id,title:data.projects.find(p=>p.id===id)?.title??'',tasks:ordered};
 });
}
