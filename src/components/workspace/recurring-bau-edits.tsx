'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {BauScheduleDetail,BauPreviewRow,BauFuturePreview,BauEditorContext} from '@/domain/bau-view';
import type {BauFutureChanges,BauScheduleDefinition,BauOverrideDecisions} from '@/domain/bau-model';
import {bauDefaultWindow} from '@/domain/bau-presentation';
import {getRecurringBauEditor,previewRecurringBauFuture} from '@/lib/recurring-bau-client';
import {useBauRead,useBauRefresh,useBauWriter} from './recurring-bau-hooks';
import {BauTemplateFields} from './recurring-bau-fields';
import {Field} from './shared';
import {useI18n} from '@/lib/i18n/provider';

type Writer=ReturnType<typeof useBauWriter>;
type Common={schedule:BauScheduleDetail;writer:Writer;onApplied:()=>void;onCancel:()=>void;onDirtyChange:(dirty:boolean)=>void};
function Context({teamId,children}:{teamId:string;children:(context:BauEditorContext)=>React.ReactNode}){
 const {language}=useI18n(),th=language==='th',refresh=useBauRefresh('editor');
 const read=useCallback((signal:AbortSignal)=>getRecurringBauEditor(teamId,signal),[teamId]);
 const {data,error,loading}=useBauRead(teamId,read,refresh.revision);
 if(loading)return <p role="status">{th?'กำลังตรวจสิทธิ์และตัวเลือก…':'Loading current authorized references…'}</p>;
 if(error)return <p role="alert">{error} <button type="button" onClick={refresh.refresh}>{th?'ลองอีกครั้ง':'Retry'}</button></p>;
 if(!data||!data.capabilities.manage)return <p role="alert">{th?'ไม่มีสิทธิ์แก้ไขตารางงานนี้':'Schedule management is not authorized.'}</p>;
 return <>{children(data)}</>;
}
const today=(offset:number)=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);
export function BauThisForm({row,schedule,writer,onApplied,onCancel,onDirtyChange}:Common&{row:BauPreviewRow}){
 const {language}=useI18n(),th=language==='th';
 const [title,setTitle]=useState(row.task?.title??''),[ownerId,setOwnerId]=useState(row.task?.ownerId??'');
 const [startDate,setStartDate]=useState(row.startDate),[dueDate,setDueDate]=useState(row.dueDate),[reason,setReason]=useState('');
 const [previewed,setPreviewed]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const patch={...(title.trim()!==row.task?.title?{title:title.trim()}:{}),
  ...(startDate!==row.startDate?{startDate}:{}),...(dueDate!==row.dueDate?{dueDate}:{}),
  ...(ownerId&&ownerId!==row.task?.ownerId?{ownerId}:{})};
 const signature=JSON.stringify([patch,reason.trim()]);
 const changed=Object.keys(patch).length>0;
 const dirty=changed||reason.length>0;
 useEffect(()=>{onDirtyChange(dirty);return()=>onDirtyChange(false);},[dirty,onDirtyChange]);
 const apply=async()=>{if(!changed||!reason.trim()||signature!==previewed)return;
  setBusy(true);setError('');
  try{const result=await writer.write({type:'OVERRIDE_BAU_OCCURRENCE',scheduleId:schedule.id,version:schedule.version,
   originalRecurrenceId:row.originalRecurrenceId,changes:patch,reason:reason.trim()});
   if(result){onDirtyChange(false);onApplied();}
  }catch(cause){setError(cause instanceof Error?cause.message:'Override unavailable.');}
  finally{setBusy(false);}
 };
 return <section className="bau-edit-panel" role="region" aria-label={th?'ปรับเฉพาะรอบนี้':'This occurrence'}>
  <header><h4>{th?'ปรับเฉพาะรอบเดิม ':'Edit This original cycle '}{row.originalRecurrenceId}</h4>
   <p className="muted">{th?'Original cycle ไม่เปลี่ยน การแก้ Task ที่สร้างแล้วต้องใช้ Workflow เดิม':'Original cycle identity remains unchanged. Already-created Tasks must use the existing Task workflow.'}</p></header>
  <div className="bau-form-grid">
   <Field label={th?'ชื่องาน':'Task title'}><input aria-label={th?'ชื่องาน':'Task title'} value={title} maxLength={180} onChange={event=>setTitle(event.target.value)}/></Field>
   <Field label={th?'วันที่เริ่ม':'Start date'}><input type="date" value={startDate} onChange={event=>setStartDate(event.target.value)}/></Field>
   <Field label={th?'ครบกำหนด':'Due date'}><input type="date" value={dueDate} onChange={event=>setDueDate(event.target.value)}/></Field>
   <Context teamId={schedule.teamId}>{context=><Field label={th?'เจ้าของ Task':'Task owner'}><select aria-label={th?'เจ้าของ Task':'Task owner'} value={ownerId} onChange={event=>setOwnerId(event.target.value)}>
    <option value="">{th?'เลือกเจ้าของ':'Choose an owner'}</option>
    {ownerId&&!context.owners.some(row=>row.id===ownerId)&&<option value={ownerId} disabled>{th?'เจ้าของเดิมไม่พร้อมใช้งาน':'Previous owner unavailable'}</option>}
    {context.owners.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>}</Context>
   <Field label={th?'เหตุผล':'Reason'}><textarea aria-label={th?'เหตุผล':'Reason'} rows={2} maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)}/></Field>
  </div>
  {previewed===signature&&changed&&<p role="status">{th?'ร่างการเปลี่ยนรอบนี้: ':'This proposal: '}{title} · {startDate} → {dueDate}. {th?'วันที่จริงและสิทธิ์จะตรวจอีกครั้งตอนบันทึก':'Effective dates and current authorization are rechecked on Save.'}</p>}
  {error&&<p role="alert">{error}</p>}
  <div className="bau-actions">
   <button type="button" className="button secondary" disabled={!changed||!reason.trim()||busy||writer.blocked} onClick={()=>setPreviewed(signature)}>{th?'ดูตัวอย่าง This':'Preview This'}</button>
   <button type="button" className="button primary" disabled={!changed||!reason.trim()||previewed!==signature||busy||writer.blocked} onClick={()=>void apply()}>{th?'บันทึกเฉพาะรอบ':'Save This'}</button>
   <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
  </div>
 </section>;
}
export function BauSkipForm({row,schedule,writer,onApplied,onCancel,onDirtyChange}:Common&{row:BauPreviewRow}){
 const {language}=useI18n(),th=language==='th';
 const [reason,setReason]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{onDirtyChange(Boolean(reason));return()=>onDirtyChange(false);},[reason,onDirtyChange]);
 const apply=async()=>{if(!reason.trim())return;
  setBusy(true);
  try{const result=await writer.write({type:'SKIP_BAU_OCCURRENCE',scheduleId:schedule.id,version:schedule.version,
   originalRecurrenceId:row.originalRecurrenceId,reason:reason.trim()});
   if(result){onDirtyChange(false);onApplied();}
  }finally{setBusy(false);}
 };
 return <section className="bau-edit-panel" role="region" aria-label={th?'ข้ามรอบงาน':'Skip this occurrence'}>
  <h4>{th?'ข้ามรอบเดิม ':'Skip original cycle '}{row.originalRecurrenceId}</h4>
  <p className="muted">{th?'รอบนี้จะไม่สร้าง Task และประวัติยังคงอยู่ ไม่ลบงานเดิม':'No Task will be created for this cycle. Its audit history remains; existing Tasks are never deleted.'}</p>
  <Field label={th?'เหตุผล':'Reason'}><textarea aria-label={th?'เหตุผล':'Reason'} rows={2} maxLength={2000} value={reason} onChange={event=>setReason(event.target.value)}/></Field>
  <div className="bau-actions">
   <button type="button" className="button primary" disabled={writer.blocked||busy||!reason.trim()} onClick={()=>void apply()}>{th?'ยืนยันข้ามรอบ':'Confirm Skip'}</button>
   <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
  </div>
 </section>;
}
export function BauFutureForm({schedule,session,writer,onApplied,onCancel,onDirtyChange}:Common&{session:SessionInfo}){
 const {language}=useI18n(),th=language==='th';
 const original=schedule.definition;
 const [draft,setDraft]=useState<BauScheduleDefinition|null>(()=>original?structuredClone(original):null);
 const [effectiveFrom,setEffectiveFrom]=useState(()=>today(1)),[reason,setReason]=useState('');
 const [preview,setPreview]=useState<BauFuturePreview|null>(null),[choices,setChoices]=useState<BauOverrideDecisions>({});
 const [previewBusy,setPreviewBusy]=useState(false),[error,setError]=useState(''),[dirty,setDirty]=useState(false);
 const controller=useRef<AbortController|null>(null),sequence=useRef(0);
 const abort=()=>{controller.current?.abort();sequence.current++;setPreviewBusy(false);setPreview(null);setChoices({});};
 const edit=(newDraft:BauScheduleDefinition)=>{abort();setDraft(newDraft);setDirty(true);setError('');};
 useEffect(()=>{onDirtyChange(dirty||Boolean(reason));return()=>onDirtyChange(false);},[dirty,reason,onDirtyChange]);
 useEffect(()=>()=>{controller.current?.abort();},[]);
 const window=bauDefaultWindow(),changes:BauFutureChanges=draft?{rule:draft.rule,dueRule:draft.dueRule,task:draft.task}:{};
 const runPreview=async()=>{if(!draft||!effectiveFrom)return;
  abort();const step=sequence.current,request=new AbortController();controller.current=request;
  setPreviewBusy(true);setError('');
  try{const result=await previewRecurringBauFuture(schedule.id,schedule.version,effectiveFrom,changes,{...window},session.csrf,request.signal);
   if(!request.signal.aborted&&sequence.current===step)setPreview(result);
  }catch(cause){if(!request.signal.aborted&&sequence.current===step)setError(cause instanceof Error?cause.message:'Future preview unavailable.');}
  finally{if(sequence.current===step)setPreviewBusy(false);}
 };
 const decisionsComplete=Boolean(preview&&preview.impacted.every(row=>choices[row.originalRecurrenceId]));
 const apply=async()=>{if(!draft||!preview||!decisionsComplete||!reason.trim()||previewBusy)return;
  if(preview.version!==schedule.version||preview.effectiveFrom!==effectiveFrom)return;
  const commandChanges:BauFutureChanges={...changes,...(preview.impacted.length?{overrideDecisions:choices}:{})};
  const result=await writer.write({type:'CHANGE_BAU_FUTURE',scheduleId:schedule.id,version:schedule.version,
   effectiveFrom,changes:commandChanges,reason:reason.trim()});
  if(result){onDirtyChange(false);onApplied();}
 };
 if(!original||!draft)return <p role="alert">{th?'ข้อมูลตารางงานนี้ไม่พร้อมสำหรับแก้ไข Future':'Current schedule definition is unavailable; Future editing is blocked.'}</p>;
 return <section className="bau-edit-panel" role="region" aria-label={th?'แก้ไขตั้งแต่รอบถัดไป':'Future changes'}>
  <h4>{th?'เปลี่ยนรุ่นตารางงานตั้งแต่วันที่กำหนด':'Change Future schedule version'}</h4>
  <p className="muted">{th?'Task ที่สร้างแล้วไม่ถูกแก้ย้อนหลัง ตรวจรายการ exception ที่ได้รับผลกระทบก่อนบันทึก':'Previously generated Tasks will not be rewritten. Review every affected exception before applying.'}</p>
  <Field label={th?'เริ่มใช้ตั้งแต่วันที่เดิม':'Effective from'}><input aria-label={th?'เริ่มใช้ตั้งแต่วันที่เดิม':'Effective from'} type="date" value={effectiveFrom} onChange={event=>{abort();setEffectiveFrom(event.target.value);setDirty(true);setError('');}}/></Field>
  <Context teamId={schedule.teamId}>{context=><BauTemplateFields definition={draft} future context={context} onChange={edit}/>}</Context>
  <Field label={th?'เหตุผล':'Reason'}><textarea aria-label={th?'เหตุผล':'Reason'} maxLength={2000} rows={2} value={reason} onChange={event=>setReason(event.target.value)}/></Field>
  {previewBusy&&<p role="status">{th?'กำลังตรวจผลกระทบ Future…':'Checking Future impacts…'}</p>}
  {error&&<p role="alert">{error}</p>}
  {preview&&<div className="bau-future-preview" role="status">
   <p>{th?'ตัวอย่าง Future: ':'Future preview: '}{draft.task.title} · {preview.items.length} {th?'รอบในหน้านี้':'occurrences on this page'} · {th?'ปฏิทินรุ่น':'Calendar version'} {preview.calendarVersion}</p>
   <p>{th?'Exception ที่ต้องตัดสินใจ: ':'Exceptions requiring decisions: '}{preview.impacted.length}</p>
   {preview.impacted.map(row=><Field key={row.originalRecurrenceId} label={(th?'จัดการ exception ':'Decide exception ')+row.originalRecurrenceId}>
    <select aria-label={(th?'ผลของ exception ':'Exception decision ')+row.originalRecurrenceId} value={choices[row.originalRecurrenceId]??''} onChange={event=>setChoices(values=>({...values,[row.originalRecurrenceId]:event.target.value as 'RETAIN'|'CANCEL'}))}>
     <option value="">{th?'เลือกอย่างชัดเจน':'Choose explicitly'}</option>
     <option value="RETAIN">{th?'เก็บไว้เป็นรอบพิเศษ':'Retain as explicit slot'}</option>
     <option value="CANCEL">{th?'ยกเลิก override (ไม่ลบ Task)':'Cancel override (not a Task)'}</option>
    </select></Field>)}
  </div>}
  <div className="bau-actions">
   <button type="button" className="button secondary" disabled={previewBusy||writer.blocked} onClick={()=>void runPreview()}>{th?'ดูตัวอย่าง Future':'Preview Future'}</button>
   <button type="button" className="button primary" disabled={previewBusy||writer.blocked||!preview||!reason.trim()||!decisionsComplete} onClick={()=>void apply()}>{th?'บันทึกรุ่น Future':'Save Future'}</button>
   <button type="button" className="button secondary" disabled={previewBusy||writer.busy} onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
  </div>
 </section>;
}
