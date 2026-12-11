import {PRIORITIES,STATUSES,WORK_TYPES,type Member,type State,type Task,type WorkstreamDefinition} from './model.ts';
import {isOpen,isOpenWithoutDueDate,isOverdue,isUpcoming} from './selectors.ts';
import {taskParents} from './task-hierarchy.ts';
import {dateOnly,fail} from './validation.ts';
import {actorScope as deriveActorScope,accessEnforced,canReadTask,type ActorScope} from './access.ts';

export type TaskQuerySort='due';
export interface TaskQuery {
 queue:string;search:string;team:string;workstream:string;owner:string;
 status:string;priority:string;project:string;workType:string;from:string;to:string;
 mine:boolean;limit:number;cursor?:string;sort:TaskQuerySort;
}
export interface TaskQueryItem extends Task {effort:{actual:number;plan:number};}
export interface TaskQueryPage {items:TaskQueryItem[];total:number;nextCursor:string|null;}

type TaskFilter=Omit<TaskQuery,'limit'|'cursor'|'sort'>;
const QUERY_KEYS=['queue','search','team','workstream','owner','status','priority','project','workType','from','to','mine','limit','cursor','sort'] as const;
export const TASK_QUEUES=['open','overdue','upcoming','review','attention','unscheduled'] as const;
const ID_PATTERN=/^[A-Za-z0-9_-]{1,128}$/;

function single(input:URLSearchParams,key:string):string{
 const values=input.getAll(key);if(values.length>1)fail('VALIDATION','Invalid task query parameter.');
 return values[0]??'';
}
function identifierQuery(value:string,label:string):string{
 if(value&&!ID_PATTERN.test(value))fail('VALIDATION',`Invalid task ${label}.`);
 return value;
}
function enumQuery<T extends string>(value:string,values:readonly T[],label:string):string{
 if(value&&!values.includes(value as T))fail('VALIDATION',`Invalid task ${label}.`);
 return value;
}
function queryDate(value:string):string{return value?dateOnly(value):'';}

export function normalizeTaskQuery(input:URLSearchParams):TaskQuery{
 for(const key of input.keys())if(!QUERY_KEYS.includes(key as typeof QUERY_KEYS[number]))fail('VALIDATION','Invalid task query parameter.');
 const queue=enumQuery(single(input,'queue'),TASK_QUEUES,'queue');
 const search=single(input,'search').trim();if(search.length>500)fail('VALIDATION','Invalid task search.');
 const team=identifierQuery(single(input,'team'),'team');
 const workstream=identifierQuery(single(input,'workstream'),'workstream');
 const owner=identifierQuery(single(input,'owner'),'owner');
 const status=enumQuery(single(input,'status'),STATUSES,'status');
 const priority=enumQuery(single(input,'priority'),PRIORITIES,'priority');
 const project=identifierQuery(single(input,'project'),'project');
 const workType=enumQuery(single(input,'workType'),WORK_TYPES,'work type');
 const from=queryDate(single(input,'from')),to=queryDate(single(input,'to'));
 const mineRaw=single(input,'mine');if(mineRaw&&!['true','false'].includes(mineRaw))fail('VALIDATION','Invalid task mine filter.');
 const limitRaw=single(input,'limit');const limit=limitRaw===''?50:Number(limitRaw);
 if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','Invalid task limit.');
 const cursor=identifierQuery(single(input,'cursor'),'cursor');
 const sortRaw=single(input,'sort');if(sortRaw&&sortRaw!=='due')fail('VALIDATION','Invalid task sort.');
 return {queue,search,team,workstream,owner,status,priority,project,workType,from,to,mine:mineRaw==='true',limit,...(cursor?{cursor}:{}),sort:'due'};
}

export function matchesTaskQuery(task:Task,workstreams:WorkstreamDefinition[],actor:Pick<Member,'id'>,q:TaskFilter,now=new Date()):boolean{
 return (!q.mine||task.ownerId===actor.id)
  &&(!q.queue
    ||q.queue==='open'&&isOpen(task)
    ||q.queue==='unscheduled'&&isOpenWithoutDueDate(task)
    ||q.queue==='overdue'&&isOverdue(task,now)
    ||q.queue==='upcoming'&&isUpcoming(task,now)
    ||q.queue==='review'&&task.status==='IN_REVIEW'
    ||q.queue==='attention'&&(isOverdue(task,now)||task.status==='BLOCKED'||task.status==='IN_REVIEW'))
  &&(!q.search||`${task.title} ${task.description} ${task.id}`.toLowerCase().includes(q.search.toLowerCase()))
  &&(!q.team||workstreams.some(workstream=>workstream.id===task.workstream&&workstream.teamId===q.team))
  &&(!q.workstream||task.workstream===q.workstream)
  &&(!q.owner||task.ownerId===q.owner)
  &&(!q.status||task.status===q.status)
  &&(!q.priority||task.priority===q.priority)
  &&(!q.project||task.projectId===q.project)
  &&(!q.workType||task.workType===q.workType)
  &&(!q.from||Boolean(task.dueDate)&&task.dueDate>=q.from)
  &&(!q.to||Boolean(task.dueDate)&&task.dueDate<=q.to);
}

export function queryTasks(
 state:Pick<State,'access'|'tasks'|'activity'|'current'|'fte'>,
 workstreams:WorkstreamDefinition[],
 actor:Member,
 query:TaskQuery,
 now=new Date(),
 actorScope?:ActorScope
):TaskQueryPage{
 const {limit}=query,scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state);
 const parents=taskParents(state),effort=new Map<string,{actual:number;plan:number}>();
 for(const row of state.fte.planAllocations)if(row.taskId){const value=effort.get(row.taskId)??{actual:0,plan:0};value.plan+=row.plannedHours;effort.set(row.taskId,value);}
 for(const row of state.fte.actualEntries)if(row.taskId){const value=effort.get(row.taskId)??{actual:0,plan:0};value.actual+=row.actualHours;effort.set(row.taskId,value);}
 const items=state.tasks
  .map((task,index)=>({task,index}))
  .filter(({task})=>!enforced||canReadTask(state,scope,task))
  .filter(({task})=>matchesTaskQuery(task,workstreams,actor,query,now))
  .sort((a,b)=>(a.task.dueDate||'9999-12-31').localeCompare(b.task.dueDate||'9999-12-31')||a.index-b.index)
  .map(({task})=>({...task,...(parents.has(task.id)?{parentTaskId:parents.get(task.id)}:{}),effort:effort.get(task.id)??{actual:0,plan:0}}));
 const total=items.length;
 let start=0;
 if(query.cursor){const index=items.findIndex(task=>task.id===query.cursor);if(index<0)fail('VALIDATION','Invalid task cursor.');start=index+1;}
 const page=items.slice(start,start+limit),nextCursor=start+page.length<items.length?page.at(-1)?.id??null:null;
 return {items:page,total,nextCursor};
}
