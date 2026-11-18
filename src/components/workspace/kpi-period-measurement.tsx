'use client';
import {useState} from 'react';
import type {KpiEditorRow,KpiEditorSlot,KpiActionAvailability} from '@/domain/kpi-period-edit-view';
import type {KpiObservation} from '@/domain/kpi-period-model';
import type {SessionInfo} from '@/domain/model';
import {useI18n} from '@/lib/i18n/provider';
import {KpiPeriodAction} from './kpi-period-submit';
import {Field} from './shared';
import type {PeriodDraftMemory} from './kpi-period-draft-memory';
import {useKpiPeriodScope} from './kpi-period-scope';
import {useKpiPeriodDraft} from './use-kpi-period-draft';

/** One slot and its source evidence, never an inferred value from the published aggregate. */
export function KpiPeriodMeasurementForm({id,version,row,slot,session,memory,binding,onSaved,amendment=false}:{id:string;version:number;row:KpiEditorRow;slot:KpiEditorSlot;session:SessionInfo;memory:PeriodDraftMemory;binding:string;onSaved:()=>void;amendment?:boolean}){
 const {language}=useI18n(),th=language==='th',prior=slot.measurement;
 const observation=prior?.observation,scope=useKpiPeriodScope(),owner={workspaceId:session.workspaceId??session.mode,actorId:session.actor.id};
 const initial={sourceKey:observation?.sourceKey??'',value:String(observation?.value??''),numerator:String(observation?.numerator??''),denominator:String(observation?.denominator??''),total:String(observation?.total??''),sampleCount:String(observation?.sampleWeight??''),observedAt:observation?.observedAt??'',sequence:String(observation?.sequence??''),reference:prior?.evidence.reference??'',hash:prior?.evidence.contentHash??'',reason:'',attested:false};
 const draft=useKpiPeriodDraft({memory,owner,period:id,form:JSON.stringify(['measurement',row.kpiId,slot.inputKey]),binding,scope,initial});
 const {sourceKey,value,numerator,denominator,total,sampleCount,observedAt,sequence,reference,hash,reason,attested}=draft.fields;
 const [editing,setEditing]=useState(false),editingShown=editing||draft.dirty;
 const update=(key:Exclude<keyof typeof initial,'attested'>)=>(event:React.ChangeEvent<HTMLInputElement>)=>{draft.update(key,event.target.value);};
 const quantityOk=/^(?:0|[1-9][0-9]{0,13})(?:[.][0-9]{1,6})?$/;
 const amountValid=row.aggregation==='RATIO_OF_SUMS'?quantityOk.test(numerator)&&quantityOk.test(denominator)
  :row.aggregation==='WEIGHTED_MEAN'?quantityOk.test(total)&&/^(?:0|[1-9][0-9]*)$/.test(sampleCount)&&Number.isSafeInteger(Number(sampleCount))
  :quantityOk.test(value);
 const snapshotValid=row.aggregation!=='LAST'||(observedAt.trim()!==''&&/^(?:0|[1-9][0-9]*)$/.test(sequence));
 const valid=sourceKey.trim().length>0&&reference.trim().length>0&&/^[a-f0-9]{64}$/i.test(hash)&&amountValid&&snapshotValid&&(!(amendment||prior)||reason.trim().length>0);
 const canSave=draft.ready&&(amendment||slot.canSave)&&valid&&(!amendment||attested);
 const availability:KpiActionAvailability={allowed:canSave,reason:!amendment&&!slot.canSave?slot.saveReason:canSave?null:(th?'กรอกปริมาณ แหล่งข้อมูล SHA-256 และเหตุผลการแก้ไขให้ครบ':'Enter valid quantities, source evidence, SHA-256 hash and correction reason.')};
 const values:KpiObservation={inputKey:slot.inputKey,sourceKey,
  ...(row.aggregation==='RATIO_OF_SUMS'?{numerator,denominator}:row.aggregation==='WEIGHTED_MEAN'?{total,sampleWeight:Number(sampleCount)}:{value}),
  ...(row.aggregation==='LAST'?{observedAt,sequence:Number(sequence)}:{}),
  ...(slot.coverage?{coverage:slot.coverage}:{})};
 return <div className="kpi-period-measurement-form">
  <button type="button" className="button secondary small-button" disabled={!draft.ready||!editingShown&&!amendment&&!slot.canSave} aria-expanded={editingShown} onClick={()=>{
   if(editingShown&&draft.dirty&&!window.confirm(th?'ทิ้งข้อมูลที่ยังไม่บันทึกหรือไม่?':'Discard unsaved measurement changes?'))return;
   if(editingShown&&draft.dirty&&!draft.discard(draft.revision??0))return;
   setEditing(!editingShown);
  }}>{editingShown?(th?'ปิดการแก้ไข':'Cancel edit'):amendment?(th?'ขอแก้ไขข้อมูล':'Request correction'):(th?'แก้ไขข้อมูล':'Edit measurement')}</button>
  {draft.unavailable&&<p className="warning-banner" role="alert">{th?'ไม่สามารถเปิดฉบับร่างนี้ได้':'This draft cannot be opened in the current context.'}</p>}
  {!amendment&&!slot.canSave&&<p className="muted">{slot.saveReason}</p>}
  {editingShown&&draft.ready&&<div className="kpi-period-measurement-fields">
   <Field label={th?'รหัสแหล่งข้อมูล':'Source key'}><input autoFocus value={sourceKey} onChange={update('sourceKey')}/></Field>
   {row.aggregation==='RATIO_OF_SUMS'?<>
    <Field label={th?'ตัวเศษ':'Numerator'}><input inputMode="decimal" value={numerator} onChange={update('numerator')}/></Field>
    <Field label={th?'ตัวส่วน':'Denominator'}><input inputMode="decimal" value={denominator} onChange={update('denominator')}/></Field>
   </>:row.aggregation==='WEIGHTED_MEAN'?<>
    <Field label={th?'ผลรวมที่รับรอง':'Certified total'}><input inputMode="decimal" value={total} onChange={update('total')}/></Field>
    <Field label={th?'จำนวนตัวอย่าง':'Sample count'}><input inputMode="numeric" value={sampleCount} onChange={update('sampleCount')}/></Field>
   </>:<Field label={th?'ค่า':'Value'}><input inputMode="decimal" value={value} onChange={update('value')}/></Field>}
   {row.aggregation==='LAST'&&<>
    <Field label={th?'เวลาที่สังเกต (พร้อม timezone)':'Observed at (with timezone)'}><input value={observedAt} onChange={update('observedAt')}/></Field>
    <Field label={th?'ลำดับ':'Sequence'}><input inputMode="numeric" value={sequence} onChange={update('sequence')}/></Field>
   </>}
   <Field label={th?'หลักฐานอ้างอิง':'Evidence reference'}><input value={reference} onChange={update('reference')}/></Field>
   <Field label={th?'แฮช SHA-256 ของหลักฐาน':'SHA-256 content hash'}><input value={hash} onChange={update('hash')} maxLength={64}/></Field>
   <Field label={th?'เหตุผลการแก้ไข':'Correction reason'}><input value={reason} onChange={update('reason')}/></Field>
   <Field label={th?'รับรองหลักฐานแหล่งข้อมูล':'I attest this source'}><input type="checkbox" checked={attested} onChange={event=>{draft.update('attested',event.target.checked);}}/></Field>
   <KpiPeriodAction id={id} command={amendment?{type:'REQUEST_KPI_AMENDMENT',version,reason,changes:[{kpiId:row.kpiId,observation:values,evidence:{reference,contentHash:hash},attested,reason}]}:
    {type:'SAVE_KPI_MEASUREMENT',version,kpiId:row.kpiId,observation:values,evidence:{reference,contentHash:hash},attested,reason}} availability={availability} session={session}
    isDraftCurrent={draft.isRevision} onSubmitted={()=>{if(draft.discard(draft.revision??0))setEditing(false);onSaved();}}/>
  </div>}
 </div>;
}
