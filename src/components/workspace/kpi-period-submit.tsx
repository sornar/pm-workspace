'use client';
import {useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {KpiActionAvailability} from '@/domain/kpi-period-edit-view';
import type {KpiPeriodCommand} from '@/domain/kpi-period-model';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {getKpiPeriodBoundOutcome,sendKpiPeriodCommand} from '@/lib/kpi-period-client';
import {ApiError} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {useKpiPeriodScope} from './kpi-period-scope';

/** The server checks the real transition on POST; this only exposes the server's current preflight. */
export function KpiPeriodAction({id,command,availability,session,onSubmitted,label,isDraftCurrent,onAccessDenied}:{id:string;command:Extract<KpiPeriodCommand,{type:'CREATE_KPI_CYCLE'|'SUBMIT_KPI_CYCLE'|'REVIEW_KPI_MEASUREMENT'|'SAVE_KPI_MEASUREMENT'|'CLOSE_KPI_CYCLE'|'REQUEST_KPI_AMENDMENT'|'DECIDE_KPI_AMENDMENT'}>;availability:KpiActionAvailability;session:SessionInfo;onSubmitted:()=>void;label?:string;isDraftCurrent?:()=>boolean;onAccessDenied?:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const scope=useKpiPeriodScope();
 const [locks,setLocks]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const alive=useRef(false),flight=useRef(false);
 useEffect(()=>{alive.current=true;setLocks(Boolean(navigator.locks));return()=>{alive.current=false;};},[]);
 const submit=async()=>{
  if(flight.current||busy||!availability.allowed||!locks||!scope.ready||!scope.isCurrent()||isDraftCurrent&&!isDraftCurrent())return;
  flight.current=true;
  const ownsScope=()=>alive.current&&scope.isCurrent(),owns=()=>ownsScope()&&(!isDraftCurrent||isDraftCurrent());
  // The action button may unmount when the user edits; the owning form still handles a current denial.
  const noteDenied=(error:unknown)=>{if(scope.isCurrent()&&error instanceof ApiError&&(error.status===401||error.status===403))onAccessDenied?.();};
  setBusy(true);setMessage('');
  const announce=()=>window.dispatchEvent(new Event('pm-kpi-period-journal-changed'));
  const key=kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id);
  try{
   const storage={
    getItem:(name:string)=>localStorage.getItem(name),
    setItem:(name:string,value:string)=>{localStorage.setItem(name,value);announce();},
    removeItem:(name:string)=>{localStorage.removeItem(name);announce();}
   };
   const recovery=createKpiPeriodRecovery({
    storage,key,owner:{workspaceId:session.workspaceId??session.mode,actorId:session.actor.id},owns,
    lock:navigator.locks?function<T>(name:string,work:()=>Promise<T>):Promise<T>{return new Promise<T>((resolve,reject)=>{void navigator.locks.request(name,work).then(resolve,reject);});}:undefined,
    send:async(envelope,csrf)=>{try{return await sendKpiPeriodCommand(envelope,csrf);}catch(error){noteDenied(error);throw error;}},
    outcome:async envelope=>{try{return await getKpiPeriodBoundOutcome(envelope,session.csrf);}catch(error){noteDenied(error);throw error;}}
   });
   await recovery.write({requestId:crypto.randomUUID(),cycleId:id,command},session.csrf);
   if(owns()){setMessage(command.type==='SUBMIT_KPI_CYCLE'?(th?'ส่งเข้าตรวจแล้ว':'Submitted for review'):
    command.type==='CREATE_KPI_CYCLE'?(th?'สร้างงวดแล้ว':'Cycle created'):
    command.type==='SAVE_KPI_MEASUREMENT'?(th?'บันทึกข้อมูลแล้ว':'Measurement saved'):
    command.type==='CLOSE_KPI_CYCLE'?(th?'ปิดงวดและประกาศผลแล้ว':'Period published'):
    command.type==='REQUEST_KPI_AMENDMENT'?(th?'ส่งคำขอแก้ไขแล้ว':'Amendment requested'):
    command.type==='DECIDE_KPI_AMENDMENT'?(command.approved?(th?'อนุมัติการแก้ไขแล้ว':'Amendment approved'):(th?'ไม่อนุมัติการแก้ไข':'Amendment rejected')):(th?'ตรวจรับข้อมูลแล้ว':'Measurement accepted'));onSubmitted();}
  }catch(error){
   if(owns())setMessage(error instanceof Error?error.message:(th?'ยังไม่ทราบผลการส่ง':'Submit outcome is not confirmed'));
  }finally{flight.current=false;if(alive.current)setBusy(false);}
 };
 return <div className="kpi-period-submit">
  <button type="button" className="button primary" disabled={!scope.ready||!locks||busy||!availability.allowed} onClick={()=>void submit()}>
   {label&&!busy?label:command.type==='SUBMIT_KPI_CYCLE'?(busy?(th?'กำลังส่ง…':'Submitting…'):(th?'ส่งตรวจ':'Submit for review')):
   command.type==='CREATE_KPI_CYCLE'?(busy?(th?'กำลังสร้างงวด…':'Creating cycle…'):(th?'สร้างงวด':'Create cycle')):
   command.type==='SAVE_KPI_MEASUREMENT'?(busy?(th?'กำลังบันทึก…':'Saving…'):(th?'บันทึกข้อมูล':'Save measurement')):
   command.type==='CLOSE_KPI_CYCLE'?(busy?(th?'กำลังปิดงวด…':'Publishing…'):(th?'ปิดงวดและประกาศผล':'Close and publish')):
   command.type==='REQUEST_KPI_AMENDMENT'?(busy?(th?'กำลังส่งคำขอ…':'Requesting…'):(th?'ขอแก้ไขผล':'Request amendment')):
   command.type==='DECIDE_KPI_AMENDMENT'?(busy?(th?'กำลังตัดสิน…':'Deciding…'):command.approved?(th?'อนุมัติการแก้ไข':'Approve amendment'):(th?'ไม่อนุมัติการแก้ไข':'Reject amendment')):
   (busy?(th?'กำลังตรวจรับ…':'Accepting…'):(th?'ตรวจรับข้อมูล':'Accept measurement'))}
  </button>
  {!locks&&<p className="muted">{th?'เบราว์เซอร์นี้ไม่รองรับ Web Locks จึงไม่สามารถส่งคำขอใหม่ได้':'Web Locks are required to send a new request.'}</p>}
  {!availability.allowed&&<p className="muted">{availability.reason}</p>}
  {message&&<p role="status">{message}</p>}
 </div>;
}
