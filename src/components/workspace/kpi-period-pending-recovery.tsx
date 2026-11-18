'use client';
import {useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {getKpiPeriodBoundOutcome,sendKpiPeriodCommand} from '@/lib/kpi-period-client';
import {useI18n} from '@/lib/i18n/provider';
import type {KpiPeriodScope} from './kpi-period-scope';

/** Show only the current actor's journal. A lost POST is never retried automatically. */
export function KpiPeriodPendingRecovery({session,scope}:{session:SessionInfo;scope:KpiPeriodScope}){
 const {language}=useI18n(),th=language==='th';
 const key=kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id);
 const alive=useRef(false),flight=useRef(false);
 const [requestId,setRequestId]=useState(''),[journalError,setJournalError]=useState('');
 const [feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false);
 const inspect=(guard:()=>boolean)=>{
  if(!alive.current||!guard())return;
  try{
   const pending=recovery(guard).pending();
   if(!guard())return;
   setRequestId(pending?.requestId??'');
   setJournalError('');
  }catch{
   if(!guard())return;
   // Keep corrupt or inaccessible journals intact; never guess whether a POST committed.
   setRequestId('');setJournalError(th?'ไม่สามารถอ่านคำขอที่รอตรวจสอบได้ กรุณาเก็บข้อมูลเดิมไว้':'The pending request journal cannot be read. Do not clear it.');
  }
 };
 useEffect(()=>{
  alive.current=true;
  const guard=scope.isCurrent,onChanged=()=>inspect(guard);
  if(scope.ready){onChanged();window.addEventListener('storage',onChanged);window.addEventListener('pm-kpi-period-journal-changed',onChanged);}
  return()=>{alive.current=false;window.removeEventListener('storage',onChanged);window.removeEventListener('pm-kpi-period-journal-changed',onChanged);};
 // A changed session identity remounts this component via its key in WorkspaceApp.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,th,scope.ready,scope.generation]);
 const recovery=(guard:()=>boolean)=>createKpiPeriodRecovery({
  storage:localStorage,key,owner:{workspaceId:session.workspaceId??session.mode,actorId:session.actor.id},owns:()=>alive.current&&guard(),
  lock:navigator.locks?function<T>(name:string,work:()=>Promise<T>):Promise<T>{return new Promise<T>((resolve,reject)=>{void navigator.locks.request(name,work).then(resolve,reject);});}:undefined,
  send:sendKpiPeriodCommand,outcome:envelope=>getKpiPeriodBoundOutcome(envelope,session.csrf),
 });
 const check=async(retry:boolean)=>{
  if(flight.current||busy||!scope.ready||!scope.isCurrent())return;flight.current=true;const guard=scope.isCurrent;setBusy(true);setFeedback('');
  try{
   const writer=recovery(guard);
   const outcome=retry?{status:'completed' as const,result:await writer.retry(session.csrf)}:await writer.check();
   if(alive.current&&guard())setFeedback(outcome.status==='completed'
    ?(th?'ยืนยันผลคำขอเดิมแล้ว':'Original request confirmed')
    :(th?'ยังไม่พบผลบันทึกคำขอเดิม โปรดอย่าสร้างคำขอใหม่':'No committed result found. Keep the original request ID.'));
  }catch(error){
   if(alive.current&&guard())setFeedback(error instanceof Error?error.message:(th?'ตรวจสอบผลไม่สำเร็จ':'Could not check the original result'));
  }finally{flight.current=false;if(alive.current){setBusy(false);window.dispatchEvent(new Event('pm-kpi-period-journal-changed'));}}
 };
 if(!scope.ready||!scope.isCurrent()||!requestId&&!journalError&&!feedback)return null;
 return <section className="warning-banner" role="status" aria-label="KPI pending request">
  <strong>{th?'คำขอ KPI รายงวดยังรอยืนยันผล':'KPI period request needs confirmation'}</strong>
  {requestId&&<><p>{th?'ตรวจสอบผลคำขอเดิมก่อนส่งซ้ำ ห้ามสร้าง Request ID ใหม่':'Check the original result before an explicit retry. Do not create a new request ID.'}</p><code className="request-id">{requestId}</code></>}
  {journalError&&<p role="alert">{journalError}</p>}
  {feedback&&<p>{feedback}</p>}
  {requestId&&<div className="kpi-period-recovery-actions">
   <button type="button" className="button secondary small-button" disabled={busy||!navigator.locks} onClick={()=>void check(false)}>{th?'ตรวจผลคำขอเดิม':'Check original result'}</button>
   <button type="button" className="button secondary small-button" disabled={busy||!navigator.locks} onClick={()=>void check(true)}>{th?'ส่งคำขอเดิมซ้ำเมื่อยังไม่สำเร็จ':'Explicit retry of same request'}</button>
  </div>}
 </section>;
}
