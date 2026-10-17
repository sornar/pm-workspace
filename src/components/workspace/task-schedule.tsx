'use client';
import {useState} from 'react';
import {CalendarClock,Check,Send,Save,Undo2} from 'lucide-react';
import {DUE_CHANGE_REASONS,type DueChangeReason,type Task,type WorkspaceData} from '@/domain/model';
import {useI18n} from '@/lib/i18n/provider';
import {memberName,type ViewProps} from './shared';
import {clientCanManageTask} from '@/lib/access-client';
import type {TaskDetailPage} from '@/domain/task-detail-view';

const REASON_LABEL:Record<DueChangeReason,string>={
 SCOPE_CHANGE:'Scope change',EXTERNAL_DEPENDENCY:'External dependency',CUSTOMER_REQUEST:'Customer request',RESOURCE_CONSTRAINT:'Resource constraint',PLANNING_CORRECTION:'Planning correction',OTHER:'Other'
};
const variance=(value:number|null,language:'th'|'en')=>value===null?'—':value===0?(language==='th'?'ตรงตามแผน':'On plan'):value>0?(language==='th'?`ช้า ${value} วันทำการ`:`${value} working day${value===1?'':'s'} late`):(language==='th'?`เร็ว ${Math.abs(value)} วันทำการ`:`${Math.abs(value)} working day${value===-1?'':'s'} early`);

export function TaskScheduleSection({task,scoped,data,session,mutate,busy}:Omit<Pick<ViewProps,'data'|'session'|'mutate'|'busy'>,'data'>&{data?:WorkspaceData;task:Task;scoped?:TaskDetailPage}){
 const {language,formatDate:date,formatTime:timestamp}=useI18n();
 const schedule=scoped?scoped.schedule:data?.taskSchedules?.[task.id];
 const [targetDue,setTargetDue]=useState(''),[reason,setReason]=useState<DueChangeReason>('EXTERNAL_DEPENDENCY'),[detail,setDetail]=useState(''),[decisionNote,setDecisionNote]=useState(''),[error,setError]=useState('');
 if(!schedule)return null;
 const latest=schedule.latestDelivery,pending=schedule.pendingDueChange,manager=scoped?.capabilities.manage??(data?clientCanManageTask(data,session,task):false),owner=task.ownerId===session.actor.id;
 const started=!!schedule.workStartedDate||['IN_PROGRESS','IN_REVIEW','DONE'].includes(task.status),scheduleOpen=started&&!['IN_REVIEW','DONE','CANCELLED'].includes(task.status);
 const canPropose=scheduleOpen&&(manager||owner)&&!pending;
 const run=async(command:Parameters<ViewProps['mutate']>[0])=>{setError('');try{await mutate(command);setTargetDue('');setDetail('');setDecisionNote('');}catch(e){setError(e instanceof Error?e.message:'Could not update schedule');}};
 const change=()=>{if(!targetDue||!detail.trim())return;void run(manager?{type:'CHANGE_TASK_DUE',taskId:task.id,taskVersion:task.version,toDueDate:targetDue,reasonCategory:reason,reasonDetail:detail}:{type:'REQUEST_TASK_DUE_CHANGE',taskId:task.id,taskVersion:task.version,toDueDate:targetDue,reasonCategory:reason,reasonDetail:detail});};
 return <section className="detail-section task-schedule-section" aria-label="Task schedule performance">
  <div className="inline-heading"><div><h3><CalendarClock size={16}/> {language==='th'?'กำหนดการส่งมอบ':'Schedule Performance'}</h3><p className="small muted">{language==='th'?'Task timeline แยกจาก FTE Work Date / Clock / Credited Effort':'Task timeline is separate from FTE Work Date / Clock / Credited Effort.'}</p></div>{latest&&<span className="count-pill">{latest.status}</span>}</div>
  <div className="task-schedule-metrics">
   <div><span>Planned Start</span><strong>{schedule.plannedStartDate?date(schedule.plannedStartDate):'—'}</strong>{schedule.startVarianceWorkingDays!==null&&<small>{variance(schedule.startVarianceWorkingDays,language)}</small>}</div>
   <div><span>Due</span><strong>{schedule.dueDate?date(schedule.dueDate):'—'}</strong></div>
   <div><span>Work Started</span><strong>{schedule.workStartedDate?date(schedule.workStartedDate):'—'}</strong>{schedule.workStartedSource&&<small>{schedule.workStartedSource==='FTE_ACTUAL'?'FTE Actual':'Status transition'}</small>}</div>
   <div><span>Work Finished</span><strong>{latest?.workFinishedDate?date(latest.workFinishedDate):'—'}</strong>{latest&&<small>{variance(latest.deliveryVarianceWorkingDays,language)}{latest.onTime!==null?` · ${latest.onTime?'On time':'Late'}`:''}</small>}</div>
   <div><span>Closed</span><strong>{schedule.finalClosedAt?timestamp(schedule.finalClosedAt):'—'}</strong>{latest?.approvalLeadWorkingDays!==null&&latest?.approvalLeadWorkingDays!==undefined&&<small>{language==='th'?`Approval lead ${latest.approvalLeadWorkingDays} วันทำการ`:`Approval lead ${latest.approvalLeadWorkingDays} working day${latest.approvalLeadWorkingDays===1?'':'s'}`}</small>}</div>
  </div>
  {latest&&latest.dueDate!==schedule.dueDate&&<p className="small muted">{language==='th'?'Due ที่ใช้ตัดสิน delivery ล่าสุด':'Latest delivery Due snapshot'}: {latest.dueDate?date(latest.dueDate):'—'}</p>}
  {error&&<div className="error-banner" role="alert">{error}</div>}
  {pending&&<div className="schedule-change-panel"><div><strong>{language==='th'?'คำขอเปลี่ยน Due ที่รอพิจารณา':'Pending Due change'}</strong><p>{pending.fromDueDate?date(pending.fromDueDate):'—'} → {date(pending.toDueDate)} · {REASON_LABEL[pending.reasonCategory]}</p><small>{pending.reasonDetail} · {scoped?(scoped.members.find(member=>member.id===pending.requestedBy)?.name??(language==='th'?'ไม่มีข้อมูลชื่อในขอบเขตนี้':'Name unavailable in this scope')):data?memberName(data,pending.requestedBy):(language==='th'?'ไม่มีข้อมูลชื่อในขอบเขตนี้':'Name unavailable in this scope')}</small></div>{manager&&scheduleOpen&&<><label className="form-field"><span>{language==='th'?'บันทึกการตัดสินใจ':'Decision note'}</span><textarea rows={2} value={decisionNote} onChange={e=>setDecisionNote(e.target.value)}/></label><div className="dialog-actions"><button className="button secondary small-button" disabled={busy} onClick={()=>void run({type:'DECIDE_TASK_DUE_CHANGE',taskId:task.id,taskVersion:task.version,requestId:pending.id,requestVersion:pending.version,approved:false,decisionNote})}><Undo2 size={14}/>{language==='th'?'ปฏิเสธ':'Reject'}</button><button className="button primary small-button" disabled={busy} onClick={()=>void run({type:'DECIDE_TASK_DUE_CHANGE',taskId:task.id,taskVersion:task.version,requestId:pending.id,requestVersion:pending.version,approved:true,decisionNote})}><Check size={14}/>{language==='th'?'อนุมัติ':'Approve'}</button></div></>}</div>}
  {canPropose&&<div className="schedule-change-panel"><strong>{manager?(language==='th'?'เปลี่ยน Due พร้อมบันทึกเหตุผล':'Change Due with audit'):(language==='th'?'ขอเปลี่ยน Due':'Request Due change')}</strong><div className="schedule-change-grid"><label><span>{language==='th'?'Due ใหม่':'New Due'}</span><input aria-label="New Task Due" type="date" value={targetDue} onChange={e=>setTargetDue(e.target.value)}/></label><label><span>{language==='th'?'เหตุผล':'Reason'}</span><select aria-label="Due change reason" value={reason} onChange={e=>setReason(e.target.value as DueChangeReason)}>{DUE_CHANGE_REASONS.map(value=><option key={value} value={value}>{REASON_LABEL[value]}</option>)}</select></label></div><label className="form-field"><span>{language==='th'?'รายละเอียดเหตุผล *':'Reason detail *'}</span><textarea aria-label="Due change detail" rows={2} value={detail} onChange={e=>setDetail(e.target.value)}/></label><div className="dialog-actions"><button className="button primary small-button" disabled={busy||!targetDue||!detail.trim()} onClick={change}>{manager?<Save size={14}/>:<Send size={14}/>} {manager?(language==='th'?'เปลี่ยน Due':'Change Due'):(language==='th'?'ส่งคำขอ':'Request change')}</button></div></div>}
  {started&&!scheduleOpen&&<p className="info-banner">{language==='th'?'หากต้องทำงานเพิ่มหลัง Work Finished ให้ Return/Reopen Task ก่อน; การแก้ Actual เดิมยังทำได้ตาม FTE edit window':'Return/reopen the Task before recording execution after Work Finished; historical Actual corrections remain subject to the FTE edit window.'}</p>}
 </section>;
}
