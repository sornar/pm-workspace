'use client';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Save} from 'lucide-react';
import {api,ApiError,getTaskContext} from '@/lib/client';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import type {Task,WorkType,WorkspaceData} from '@/domain/model';
import type {TaskDetailPage} from '@/domain/task-detail-view';
import type {ViewProps} from './shared';
import {clientCanManageTask} from '@/lib/access-client';

type TaskEffortView={
 task:{id:string;title:string;ownerId:string;workType:WorkType;estimatedHours:number|null};
 summary:{estimate:number|null;plan:number;actual:number;variance:number;remaining:number|null;overEstimate:number|null};
 supporters:Array<{id:string;name:string}>;
 participantEffort:Array<{memberId:string;memberName:string;plan:number;actual:number}>;
 planAllocations:Array<{id:string;memberId:string;weekStart:string;workType:WorkType;taskId:string;plannedHours:number;version:number}>;
 actualEntries:Array<{id:string;memberId:string;workDate:string;actualHours:number}>;
};
const fmt=(value:number|null)=>value===null?'Not configured':`${Number.isInteger(value)?value:value.toFixed(1)}h`;

export function TaskEffortCell({taskId}:{taskId:string}){
 const [view,setView]=useState<TaskEffortView|null>(null),[denied,setDenied]=useState(false);
 useEffect(()=>{let live=true;setView(null);setDenied(false);api<TaskEffortView>(`/api/fte/task?taskId=${encodeURIComponent(taskId)}`).then(value=>{if(live)setView(value);}).catch(()=>{if(live)setDenied(true);});return()=>{live=false;};},[taskId]);
 if(denied)return <span className="muted">—</span>;
 if(!view)return <span className="muted">…</span>;
 return <span className="task-effort-cell" title={`Actual ${view.summary.actual}h | Plan ${view.summary.plan}h`}><strong>{view.summary.actual}h</strong><span> | {view.summary.plan}h</span></span>;
}

export function TaskEffortSection({task,data,scoped,session,mutate,busy}:Omit<Pick<ViewProps,'data'|'session'|'mutate'|'busy'>,'data'>&{data?:WorkspaceData;scoped?:TaskDetailPage;task:Task}){
 const [view,setView]=useState<TaskEffortView|null>(null),[loading,setLoading]=useState(true),[denied,setDenied]=useState(false),[error,setError]=useState('');
 const [supporterIds,setSupporterIds]=useState<string[]>([]),[week,setWeek]=useState(()=>bangkokWeekStart(new Date())),[planMember,setPlanMember]=useState(task.ownerId),[planHours,setPlanHours]=useState('');
 const [memberContext,setMemberContext]=useState(data?.members??null),[contextLoading,setContextLoading]=useState(false);
 useEffect(()=>{setMemberContext(data?.members??null);},[data,task.id]);
 const privileged=(scoped?.capabilities.manage??(data?clientCanManageTask(data,session,task):false))||session.actor.id===task.ownerId;
 const loadMemberContext=async()=>{setContextLoading(true);setError('');try{const context=await getTaskContext();setMemberContext(context.members);}catch(e){setError(e instanceof Error?e.message:'Could not load Task effort management context');}finally{setContextLoading(false);}};
 const active=useRef<AbortController|null>(null);
 const load=useCallback(async()=>{
  active.current?.abort();
  const controller=new AbortController();active.current=controller;
  setLoading(true);setDenied(false);setError('');
  try{
   const next=await api<TaskEffortView>(`/api/fte/task?taskId=${encodeURIComponent(task.id)}`,{signal:controller.signal});
   if(controller.signal.aborted)return;
   setView(next);setSupporterIds(next.supporters.map(row=>row.id));
   setPlanMember(previous=>[task.ownerId,...next.supporters.map(row=>row.id)].includes(previous)?previous:task.ownerId);
  }catch(e){
   if(controller.signal.aborted)return;
   if(e instanceof ApiError&&e.status===403)setDenied(true);
   else setError(e instanceof Error?e.message:'Could not load Task effort');
  }finally{if(!controller.signal.aborted)setLoading(false);}
 },[task.id,task.ownerId]);
 const actorKey=`${session.workspaceId??session.mode}:${session.actor.id}`;
 useEffect(()=>{setView(null);void load();return()=>{active.current?.abort();};},[load,actorKey]);
 const participants=useMemo(()=>[task.ownerId,...supporterIds],[task.ownerId,supporterIds]);
 const run=async(command:Parameters<ViewProps['mutate']>[0])=>{setError('');try{await mutate(command);await load();}catch(e){setError(e instanceof Error?e.message:'Could not save Task effort');}};
 const saveSupporters=()=>void run({type:'SET_TASK_SUPPORTERS',taskId:task.id,expectedMemberIds:view?.supporters.map(row=>row.id)??[],memberIds:supporterIds});
 const savePlan=()=>{const hours=Number(planHours);if(!Number.isFinite(hours)||hours<=0){setError('Plan hours must be greater than zero.');return;}const existing=view?.planAllocations.find(row=>row.memberId===planMember&&row.weekStart===week);void run({type:'SAVE_FTE_PLAN',...(existing?{id:existing.id}:{}),expectedVersion:existing?.version??null,memberId:planMember,weekStart:week,workType:task.workType,taskId:task.id,plannedHours:hours});};
 return <section className="detail-section task-effort-section" aria-label="FTE effort"><div className="inline-heading"><div><h3>FTE Effort</h3><p className="small muted">Task estimate and participant Actual | Plan are derived from the FTE ledger.</p></div>{view&&<span className="count-pill">{task.workType}</span>}</div>
  {loading&&<p className="small muted">Loading Task effort…</p>}{error&&<div className="error-banner" role="alert">{error}</div>}{denied&&<p className="small muted">FTE participant detail is visible to the Task Owner, supporters, and PM.</p>}
  {view&&<><div className="task-effort-metrics"><div><span>Estimate</span><strong>{fmt(view.summary.estimate)}</strong></div><div><span>Actual | Plan</span><strong>{fmt(view.summary.actual)} | {fmt(view.summary.plan)}</strong></div><div><span>Remaining</span><strong>{fmt(view.summary.remaining)}</strong></div><div className={(view.summary.overEstimate??0)>0?'effort-over':''}><span>Over Estimate</span><strong>{fmt(view.summary.overEstimate)}</strong></div></div>
   <div className="task-effort-participants"><div className="fte-section-heading"><div><h4>Owner + Supporters</h4><p>Participant totals include every week for this Task.</p></div></div>{view.participantEffort.map(row=><div className="task-effort-person" key={row.memberId}><span><strong>{row.memberName}</strong><small>{row.memberId===task.ownerId?'Owner':'Supporter'}</small></span><b>{row.actual}h | {row.plan}h</b></div>)}</div>
   {privileged&&memberContext?<div className="task-effort-admin"><div><h4>Supporters</h4><div className="task-supporter-grid">{memberContext.filter(member=>member.active&&member.id!==task.ownerId).map(member=><label className="check-field" key={member.id}><input type="checkbox" checked={supporterIds.includes(member.id)} disabled={busy} onChange={e=>setSupporterIds(ids=>e.target.checked?[...ids,member.id]:ids.filter(id=>id!==member.id))}/><span>{member.name}</span></label>)}</div><button className="button secondary small-button" disabled={busy||JSON.stringify([...supporterIds].sort())===JSON.stringify(view.supporters.map(row=>row.id).sort())} onClick={saveSupporters}>Save supporters</button></div>
    <div><h4>Weekly Plan</h4><div className="task-plan-form"><label>Week<input aria-label="Task Plan week" type="date" value={week} onChange={e=>setWeek(bangkokWeekStart(e.target.value))}/></label><label>Participant<select aria-label="Task Plan participant" value={planMember} onChange={e=>setPlanMember(e.target.value)}>{participants.map(id=><option key={id} value={id}>{memberContext.find(member=>member.id===id)?.name??id}</option>)}</select></label><label>Hours<input aria-label="Task Plan hours" type="number" min="0.25" step="0.25" value={planHours} onChange={e=>setPlanHours(e.target.value)}/></label><button className="button primary small-button" disabled={busy||!planHours} onClick={savePlan}><Save size={14}/>Save weekly Plan</button></div></div></div>:privileged?<button type="button" className="button secondary small-button" disabled={busy||contextLoading} onClick={()=>void loadMemberContext()}>{contextLoading?'Loading management context…':'Manage FTE effort'}</button>:<p className="info-banner">Supporters can view their own Task effort here. Use FTE Requests to request a Plan adjustment.</p>}
  </>}
 </section>;
}
