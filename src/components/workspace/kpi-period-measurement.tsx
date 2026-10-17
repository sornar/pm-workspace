'use client';
import {useEffect,useState} from 'react';
import type {KpiEditorRow,KpiEditorSlot,KpiActionAvailability} from '@/domain/kpi-period-edit-view';
import type {KpiObservation} from '@/domain/kpi-period-model';
import type {SessionInfo} from '@/domain/model';
import {useI18n} from '@/lib/i18n/provider';
import {KpiPeriodAction} from './kpi-period-submit';
import {Field} from './shared';

/** One slot and its source evidence, never an inferred value from the published aggregate. */
export function KpiPeriodMeasurementForm({id,version,row,slot,session,onSaved,amendment=false}:{id:string;version:number;row:KpiEditorRow;slot:KpiEditorSlot;session:SessionInfo;onSaved:()=>void;amendment?:boolean}){
 const {language}=useI18n(),th=language==='th',prior=slot.measurement;
 const observation=prior?.observation;
 const [editing,setEditing]=useState(false),[dirty,setDirty]=useState(false);
 const [sourceKey,setSourceKey]=useState(observation?.sourceKey??'');
 const [value,setValue]=useState(String(observation?.value??''));
 const [numerator,setNumerator]=useState(String(observation?.numerator??''));
 const [denominator,setDenominator]=useState(String(observation?.denominator??''));
 const [total,setTotal]=useState(String(observation?.total??''));
 const [sampleCount,setSampleCount]=useState(String(observation?.sampleWeight??''));
 const [observedAt,setObservedAt]=useState(observation?.observedAt??'');
 const [sequence,setSequence]=useState(String(observation?.sequence??''));
 const [reference,setReference]=useState(prior?.evidence.reference??'');
 const [hash,setHash]=useState(prior?.evidence.contentHash??'');
 const [reason,setReason]=useState('');
 const [attested,setAttested]=useState(false);
 useEffect(()=>{
  if(!editing||!dirty)return;
  const protect=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',protect);
  return()=>window.removeEventListener('beforeunload',protect);
 },[editing,dirty]);
 const update=(set:(value:string)=>void)=>(event:React.ChangeEvent<HTMLInputElement>)=>{set(event.target.value);setDirty(true);};
 const quantityOk=/^(?:0|[1-9][0-9]{0,13})(?:[.][0-9]{1,6})?$/;
 const amountValid=row.aggregation==='RATIO_OF_SUMS'?quantityOk.test(numerator)&&quantityOk.test(denominator)
  :row.aggregation==='WEIGHTED_MEAN'?quantityOk.test(total)&&/^(?:0|[1-9][0-9]*)$/.test(sampleCount)&&Number.isSafeInteger(Number(sampleCount))
  :quantityOk.test(value);
 const snapshotValid=row.aggregation!=='LAST'||(observedAt.trim()!==''&&/^(?:0|[1-9][0-9]*)$/.test(sequence));
 const valid=sourceKey.trim().length>0&&reference.trim().length>0&&/^[a-f0-9]{64}$/i.test(hash)&&amountValid&&snapshotValid&&(!(amendment||prior)||reason.trim().length>0);
 const canSave=(amendment||slot.canSave)&&valid&&(!amendment||attested);
 const availability:KpiActionAvailability={allowed:canSave,reason:!amendment&&!slot.canSave?slot.saveReason:canSave?null:(th?'กรอกปริมาณ แหล่งข้อมูล SHA-256 และเหตุผลการแก้ไขให้ครบ':'Enter valid quantities, source evidence, SHA-256 hash and correction reason.')};
 const values:KpiObservation={inputKey:slot.inputKey,sourceKey,
  ...(row.aggregation==='RATIO_OF_SUMS'?{numerator,denominator}:row.aggregation==='WEIGHTED_MEAN'?{total,sampleWeight:Number(sampleCount)}:{value}),
  ...(row.aggregation==='LAST'?{observedAt,sequence:Number(sequence)}:{}),
  ...(slot.coverage?{coverage:slot.coverage}:{})};
 return <div className="kpi-period-measurement-form">
  <button type="button" className="button secondary small-button" disabled={!amendment&&!slot.canSave} aria-expanded={editing} onClick={()=>{
   if(editing&&dirty&&!window.confirm(th?'ทิ้งข้อมูลที่ยังไม่บันทึกหรือไม่?':'Discard unsaved measurement changes?'))return;
   setEditing(open=>!open);setDirty(false);
  }}>{editing?(th?'ปิดการแก้ไข':'Cancel edit'):amendment?(th?'ขอแก้ไขข้อมูล':'Request correction'):(th?'แก้ไขข้อมูล':'Edit measurement')}</button>
  {!amendment&&!slot.canSave&&<p className="muted">{slot.saveReason}</p>}
  {editing&&<div className="kpi-period-measurement-fields">
   <Field label={th?'รหัสแหล่งข้อมูล':'Source key'}><input autoFocus value={sourceKey} onChange={update(setSourceKey)}/></Field>
   {row.aggregation==='RATIO_OF_SUMS'?<>
    <Field label={th?'ตัวเศษ':'Numerator'}><input inputMode="decimal" value={numerator} onChange={update(setNumerator)}/></Field>
    <Field label={th?'ตัวส่วน':'Denominator'}><input inputMode="decimal" value={denominator} onChange={update(setDenominator)}/></Field>
   </>:row.aggregation==='WEIGHTED_MEAN'?<>
    <Field label={th?'ผลรวมที่รับรอง':'Certified total'}><input inputMode="decimal" value={total} onChange={update(setTotal)}/></Field>
    <Field label={th?'จำนวนตัวอย่าง':'Sample count'}><input inputMode="numeric" value={sampleCount} onChange={update(setSampleCount)}/></Field>
   </>:<Field label={th?'ค่า':'Value'}><input inputMode="decimal" value={value} onChange={update(setValue)}/></Field>}
   {row.aggregation==='LAST'&&<>
    <Field label={th?'เวลาที่สังเกต (พร้อม timezone)':'Observed at (with timezone)'}><input value={observedAt} onChange={update(setObservedAt)}/></Field>
    <Field label={th?'ลำดับ':'Sequence'}><input inputMode="numeric" value={sequence} onChange={update(setSequence)}/></Field>
   </>}
   <Field label={th?'หลักฐานอ้างอิง':'Evidence reference'}><input value={reference} onChange={update(setReference)}/></Field>
   <Field label={th?'แฮช SHA-256 ของหลักฐาน':'SHA-256 content hash'}><input value={hash} onChange={update(setHash)} maxLength={64}/></Field>
   <Field label={th?'เหตุผลการแก้ไข':'Correction reason'}><input value={reason} onChange={update(setReason)}/></Field>
   <Field label={th?'รับรองหลักฐานแหล่งข้อมูล':'I attest this source'}><input type="checkbox" checked={attested} onChange={event=>{setAttested(event.target.checked);setDirty(true);}}/></Field>
   <KpiPeriodAction id={id} command={amendment?{type:'REQUEST_KPI_AMENDMENT',version,reason,changes:[{kpiId:row.kpiId,observation:values,evidence:{reference,contentHash:hash},attested,reason}]}:
    {type:'SAVE_KPI_MEASUREMENT',version,kpiId:row.kpiId,observation:values,evidence:{reference,contentHash:hash},attested,reason}} availability={availability} session={session}
    onSubmitted={()=>{setDirty(false);setEditing(false);onSaved();}}/>
  </div>}
 </div>;
}
