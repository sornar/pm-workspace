'use client';
import {useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {KpiAggregation,KpiMeasurementInput,KpiObservation} from '@/domain/kpi-period-model';
import type {KpiBackfillPreview,KpiBackfillRequest} from '@/domain/kpi-period-backfill';
import {getKpiBackfillPreview} from '@/lib/kpi-period-client';
import {useI18n} from '@/lib/i18n/provider';
import {Field} from './shared';
import {KpiPeriodAction} from './kpi-period-submit';

interface Draft {
 month:string;kpiId:string;inputKey:string;sourceKey:string;aggregation:KpiAggregation|'';
 value:string;numerator:string;denominator:string;total:string;sampleWeight:string;
 observedAt:string;sequence:string;coverageStart:string;coverageEnd:string;
 reference:string;hash:string;reason:string;attested:boolean;
}
const monthly=/^[0-9]{4}-(0[1-9]|1[0-2])$/;
const quantity=/^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,6})?$/;
const hashPattern=/^[a-fA-F0-9]{64}$/;
const empty=(month:string):Draft=>({month,kpiId:'',inputKey:'',sourceKey:'',aggregation:'',value:'',
 numerator:'',denominator:'',total:'',sampleWeight:'',observedAt:'',sequence:'',
 coverageStart:'',coverageEnd:'',reference:'',hash:'',reason:'',attested:false});
const label=(action:string,th:boolean)=>({
 CREATE_REQUIRED:th?'ต้องสร้างงวดพร้อม manifest ก่อน':'Create required',
 SAVE_READY:th?'พร้อมบันทึก':'Save ready',
 RETURN_REQUIRED:th?'ต้องส่งงวดกลับก่อน':'Return required',
 AMENDMENT_READY:th?'พร้อมส่งคำขอแก้ไข':'Amendment ready',
 CONFLICT:th?'ต้องตรวจสอบความขัดแย้ง':'Conflict'
} as Record<string,string>)[action]??action;

/** Opt-in one certified source at a time: preview has no writes and confirmation uses existing recovery. */
export function KpiPeriodBackfillForm({teamId,initialMonth,session,onSubmitted,onDirtyChange,onCancel}:{
 teamId:string;initialMonth:string;session:SessionInfo;onSubmitted:()=>void;
 onDirtyChange:(dirty:boolean)=>void;onCancel:()=>void;
}){
 const {language}=useI18n(),th=language==='th';
 const [scheme,setScheme]=useState(''),[startMonth,setStartMonth]=useState(initialMonth),[endMonth,setEndMonth]=useState(initialMonth);
 const [draft,setDraft]=useState<Draft>(()=>empty(initialMonth)),[dirty,setDirty]=useState(false);
 const [preview,setPreview]=useState<KpiBackfillPreview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[outcome,setOutcome]=useState('');
 const generation=useRef(0),activeRequest=useRef<AbortController|null>(null);
 useEffect(()=>{onDirtyChange(dirty);},[dirty,onDirtyChange]);
 useEffect(()=>{
  if(!dirty)return;
  const guard=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',guard);
  return()=>window.removeEventListener('beforeunload',guard);
 },[dirty]);
 useEffect(()=>()=>{generation.current++;activeRequest.current?.abort();},[]);
 const modified=()=>{
  generation.current++;activeRequest.current?.abort();
  setPreview(null);setError('');setOutcome('');setDirty(true);setBusy(false);
 };
 const edit=(change:Partial<Draft>)=>{modified();setDraft(previous=>({...previous,...change}));};
 const editRange=(key:'scheme'|'start'|'end',value:string)=>{
  modified();
  if(key==='scheme')setScheme(value);
  else if(key==='start')setStartMonth(value);
  else setEndMonth(value);
 };
 const quantityValid=draft.aggregation==='RATIO_OF_SUMS'?quantity.test(draft.numerator)&&quantity.test(draft.denominator):
  draft.aggregation==='WEIGHTED_MEAN'?quantity.test(draft.total)&&/^[1-9][0-9]*$/.test(draft.sampleWeight):
  draft.aggregation==='LAST'?quantity.test(draft.value)&&draft.observedAt.length>0&&/^[0-9]+$/.test(draft.sequence):
  draft.aggregation==='SUM'?quantity.test(draft.value):false;
 const coverageValid=(!draft.coverageStart&&!draft.coverageEnd)||
  Boolean(draft.coverageStart&&draft.coverageEnd&&draft.coverageStart<draft.coverageEnd);
 const valid=Boolean(teamId&&scheme.trim()&&monthly.test(startMonth)&&monthly.test(endMonth)&&monthly.test(draft.month)&&
  startMonth<=draft.month&&draft.month<=endMonth&&Number.isSafeInteger(Number(draft.kpiId))&&Number(draft.kpiId)>0&&
  draft.inputKey.trim()&&draft.sourceKey.trim()&&draft.reference.trim()&&hashPattern.test(draft.hash)&&draft.attested&&
  draft.reason.trim()&&quantityValid&&coverageValid);
 const measurement:KpiMeasurementInput=(()=>{
  const observation:KpiObservation={inputKey:draft.inputKey.trim(),sourceKey:draft.sourceKey.trim()};
  if(draft.aggregation==='RATIO_OF_SUMS'){observation.numerator=draft.numerator;observation.denominator=draft.denominator;}
  if(draft.aggregation==='WEIGHTED_MEAN'){observation.total=draft.total;observation.sampleWeight=Number(draft.sampleWeight);}
  if(draft.aggregation==='SUM'||draft.aggregation==='LAST')observation.value=draft.value;
  if(draft.aggregation==='LAST'){observation.observedAt=draft.observedAt;observation.sequence=Number(draft.sequence);}
  if(draft.coverageStart&&draft.coverageEnd)observation.coverage={start:draft.coverageStart,endExclusive:draft.coverageEnd};
  return {kpiId:Number(draft.kpiId),observation,evidence:{reference:draft.reference.trim(),contentHash:draft.hash.trim().toLowerCase()},
   attested:draft.attested,reason:draft.reason.trim()};
 })();
 const request:KpiBackfillRequest={teamId,periodSchemeId:scheme.trim(),startMonth,endMonth,
  sources:[{month:draft.month,measurement}]};
 const runPreview=async()=>{
  if(!valid||busy)return;
  const next=++generation.current,controller=new AbortController();
  activeRequest.current?.abort();activeRequest.current=controller;
  setBusy(true);setPreview(null);setError('');setOutcome('');
  try{
   const result=await getKpiBackfillPreview(request,session.csrf,controller.signal);
   if(!controller.signal.aborted&&generation.current===next)setPreview(result);
  }catch(error){
   if(!controller.signal.aborted&&generation.current===next)setError(error instanceof Error?error.message:'Preview unavailable');
  }finally{if(generation.current===next)setBusy(false);}
 };
 const item=preview?.items[0],ready=Boolean(item&&(item.action==='SAVE_READY'||item.action==='AMENDMENT_READY')&&
  item.cycleId!==null&&item.version!==null);
 const confirmed=()=>{
  setDirty(false);setPreview(null);
  setOutcome(item?.action==='AMENDMENT_READY'
   ?(th?'ส่งคำขอแก้ไขแล้ว':'Amendment requested'):(th?'บันทึกข้อมูลแล้ว':'Measurement saved'));
  onSubmitted();
 };
 return <section className="panel kpi-period-backfill" role="region" aria-label={th?'นำข้อมูล KPI ย้อนหลัง':'KPI backfill'}>
  <h3>{th?'ตรวจข้อมูลย้อนหลังจากแหล่งที่รับรอง':'Backfill certified source'}</h3>
  <p className="muted">{th?'ระบุข้อมูลที่ตรวจรับจากแหล่งที่มาจริง Preview ไม่บันทึกข้อมูล การยืนยันทำทีละรายการ ไม่สร้างงวดหรือแก้ผลประกาศอัตโนมัติ':
   'Provide explicit certified inputs. Preview makes no writes. Confirm each source separately; missing cycles and published results are never silently overwritten.'}</p>
  <div className="kpi-period-backfill-fields">
   <Field label={th?'รหัสชุดงวด':'Period scheme ID'}><input value={scheme} onChange={e=>editRange('scheme',e.target.value)}/></Field>
   <Field label={th?'เดือนเริ่ม':'Start month'}><input type="month" value={startMonth} onChange={e=>editRange('start',e.target.value)}/></Field>
   <Field label={th?'เดือนสิ้นสุด':'End month'}><input type="month" value={endMonth} onChange={e=>editRange('end',e.target.value)}/></Field>
   <Field label={th?'เดือนของแหล่งข้อมูล':'Source month'}><input type="month" value={draft.month} onChange={e=>edit({month:e.target.value})}/></Field>
   <Field label="KPI ID"><input type="number" min={1} step={1} value={draft.kpiId} onChange={e=>edit({kpiId:e.target.value})}/></Field>
   <Field label={th?'รหัส Input':'Input key'}><input value={draft.inputKey} onChange={e=>edit({inputKey:e.target.value})}/></Field>
   <Field label={th?'สูตรรวมผลของ KPI':'Aggregation'}><select value={draft.aggregation} onChange={e=>edit({aggregation:e.target.value as KpiAggregation|'',value:'',numerator:'',denominator:'',total:'',sampleWeight:''})}>
    <option value="">{th?'เลือกสูตรที่รับรอง':'Select certified formula'}</option>
    {(['SUM','RATIO_OF_SUMS','WEIGHTED_MEAN','LAST'] as const).map(v=><option key={v} value={v}>{v}</option>)}
   </select></Field>
   {(draft.aggregation==='SUM'||draft.aggregation==='LAST')&&<Field label={th?'ค่า':'Value'}><input inputMode="decimal" value={draft.value} onChange={e=>edit({value:e.target.value})}/></Field>}
   {draft.aggregation==='RATIO_OF_SUMS'&&<>
    <Field label={th?'ตัวเศษ':'Numerator'}><input inputMode="decimal" value={draft.numerator} onChange={e=>edit({numerator:e.target.value})}/></Field>
    <Field label={th?'ตัวส่วน':'Denominator'}><input inputMode="decimal" value={draft.denominator} onChange={e=>edit({denominator:e.target.value})}/></Field>
   </>}
   {draft.aggregation==='WEIGHTED_MEAN'&&<>
    <Field label={th?'ผลรวม':'Total'}><input inputMode="decimal" value={draft.total} onChange={e=>edit({total:e.target.value})}/></Field>
    <Field label={th?'จำนวน/น้ำหนักตัวอย่าง':'Sample weight'}><input type="number" min={1} step={1} value={draft.sampleWeight} onChange={e=>edit({sampleWeight:e.target.value})}/></Field>
   </>}
   {draft.aggregation==='LAST'&&<>
    <Field label={th?'เวลาข้อมูล (ISO มี timezone)':'Observed at (ISO with timezone)'}><input value={draft.observedAt} placeholder="2026-10-31T07:00:00+07:00" onChange={e=>edit({observedAt:e.target.value})}/></Field>
    <Field label={th?'ลำดับที่แน่นอน':'Sequence'}><input type="number" min={0} step={1} value={draft.sequence} onChange={e=>edit({sequence:e.target.value})}/></Field>
   </>}
   <Field label={th?'รหัสแหล่งข้อมูล':'Source key'}><input value={draft.sourceKey} onChange={e=>edit({sourceKey:e.target.value})}/></Field>
   <Field label={th?'วันแรกที่ครอบคลุม (ถ้ากำหนด)':'Coverage start (if defined)'}><input type="date" value={draft.coverageStart} onChange={e=>edit({coverageStart:e.target.value})}/></Field>
   <Field label={th?'วันสิ้นสุดที่ไม่รวม (ถ้ากำหนด)':'Coverage end exclusive (if defined)'}><input type="date" value={draft.coverageEnd} onChange={e=>edit({coverageEnd:e.target.value})}/></Field>
   <Field label={th?'หลักฐานอ้างอิง':'Evidence reference'}><input value={draft.reference} onChange={e=>edit({reference:e.target.value})}/></Field>
   <Field label={th?'ค่าแฮช SHA-256':'SHA-256 content hash'}><input value={draft.hash} onChange={e=>edit({hash:e.target.value})}/></Field>
   <Field label={th?'เหตุผลในการนำเข้าหรือแก้ไข':'Correction reason'}><input value={draft.reason} onChange={e=>edit({reason:e.target.value})}/></Field>
  </div>
  <label className="kpi-period-backfill-attest"><input type="checkbox" checked={draft.attested} onChange={e=>edit({attested:e.target.checked})}/>{th?'ข้าพเจ้ารับรองแหล่งข้อมูลนี้':'I attest this source'}</label>
  <div className="kpi-period-backfill-actions">
   <button className="button secondary" type="button" onClick={()=>void runPreview()} disabled={!valid||busy}>{busy?(th?'กำลังตรวจสอบ…':'Previewing…'):(th?'ดูตัวอย่างย้อนหลัง':'Preview backfill')}</button>
   <button className="button secondary" type="button" onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
  </div>
  {!valid&&dirty&&<p className="muted">{th?'ต้องระบุข้อมูลที่รับรอง รหัส KPI และสูตร/ค่าให้ครบก่อน Preview':'Complete the certified source, KPI identity and formula values before preview.'}</p>}
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button className="button secondary" type="button" onClick={()=>void runPreview()} disabled={!valid||busy}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
  {outcome&&<p role="status">{outcome}</p>}
  {item&&<section className="kpi-period-backfill-result" aria-label={th?'ผล Preview':'Backfill preview result'}>
   <h4>{label(item.action,th)}</h4>
   <p>{item.month} · {th?'รุ่นข้อมูล ':'Version '}{item.version??'—'} · {th?'ประกาศ revision ':'Published revision '}{item.publishedRevision??'—'}</p>
   <p role="status">{th?'ยังไม่มีการเขียนข้อมูลจาก Preview':'No write made by this preview'}</p>
   {item.reason&&<p className="muted">{item.reason}</p>}
   {ready&&item.cycleId!==null&&item.version!==null&&<KpiPeriodAction
     label={th?'ยืนยันแหล่งข้อมูลนี้':'Confirm this source'}
     id={item.cycleId} session={session} onSubmitted={confirmed} availability={{allowed:true,reason:null}}
     command={item.action==='AMENDMENT_READY'
      ?{type:'REQUEST_KPI_AMENDMENT',version:item.version,reason:measurement.reason,changes:[measurement]}
      :{type:'SAVE_KPI_MEASUREMENT',version:item.version,...measurement}}
    />}
   {item.action==='CREATE_REQUIRED'&&<p className="muted">{th?'ให้ผู้จัดการสร้างงวดและยืนยัน manifest ก่อน แล้วค่อย Preview ใหม่':'A manager must create and validate the frozen period manifest before retrying.'}</p>}
  </section>}
 </section>;
}
