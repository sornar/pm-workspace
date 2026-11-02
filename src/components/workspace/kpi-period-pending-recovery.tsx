'use client';
import {useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import {parseKpiPeriodEnvelope} from '@/domain/kpi-period-envelope';
import {createRecoveryJournal} from '@/lib/recovery-journal';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {getKpiPeriodOutcome,sendKpiPeriodCommand} from '@/lib/kpi-period-client';
import {useI18n} from '@/lib/i18n/provider';

/** Show only the current actor's journal. A lost POST is never retried automatically. */
export function KpiPeriodPendingRecovery({session}:{session:SessionInfo}){
 const {language}=useI18n(),th=language==='th';
 const key=kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id);
 const alive=useRef(false);
 const [requestId,setRequestId]=useState(''),[journalError,setJournalError]=useState('');
 const [feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false);
 const inspect=()=>{
  if(!alive.current)return;
  try{
   const pending=createRecoveryJournal(localStorage,key,parseKpiPeriodEnvelope).read();
   setRequestId(pending?.requestId??'');
   setJournalError('');
  }catch{
   // Keep corrupt or inaccessible journals intact; never guess whether a POST committed.
   setRequestId('');setJournalError(th?'ไม่สามารถอ่านคำขอที่รอตรวจสอบได้ กรุณาเก็บข้อมูลเดิมไว้':'The pending request journal cannot be read. Do not clear it.');
  }
 };
 useEffect(()=>{
  alive.current=true;
  const onChanged=()=>inspect();
  onChanged();
  window.addEventListener('storage',onChanged);
  window.addEventListener('pm-kpi-period-journal-changed',onChanged);
  return()=>{alive.current=false;window.removeEventListener('storage',onChanged);window.removeEventListener('pm-kpi-period-journal-changed',onChanged);};
 // A changed session identity remounts this component via its key in WorkspaceApp.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,th]);
 const recovery=()=>createKpiPeriodRecovery({
  storage:localStorage,key,owns:()=>alive.current,
  lock:navigator.locks?function<T>(name:string,work:()=>Promise<T>):Promise<T>{return new Promise<T>((resolve,reject)=>{void navigator.locks.request(name,work).then(resolve,reject);});}:undefined,
  send:sendKpiPeriodCommand,outcome:getKpiPeriodOutcome,
 });
 const check=async(retry:boolean)=>{
  if(busy)return;setBusy(true);setFeedback('');
  try{
   const writer=recovery();
   const outcome=retry?{status:'completed' as const,result:await writer.retry(session.csrf)}:await writer.check();
   if(alive.current)setFeedback(outcome.status==='completed'
    ?(th?'ยืนยันผลคำขอเดิมแล้ว':'Original request confirmed')
    :(th?'ยังไม่พบผลบันทึกคำขอเดิม โปรดอย่าสร้างคำขอใหม่':'No committed result found. Keep the original request ID.'));
  }catch(error){
   if(alive.current)setFeedback(error instanceof Error?error.message:(th?'ตรวจสอบผลไม่สำเร็จ':'Could not check the original result'));
  }finally{if(alive.current){inspect();setBusy(false);}}
 };
 if(!requestId&&!journalError&&!feedback)return null;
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
