'use client';
import {useEffect,useState} from 'react';
import type {KpiCatalogSource,KpiPeriodCatalogPage} from '@/domain/kpi-period-edit-view';
import type {KpiAggregation,KpiDirection,KpiCycleDefinition} from '@/domain/kpi-period-model';
import type {SessionInfo} from '@/domain/model';
import {getKpiPeriodCatalog} from '@/lib/kpi-period-client';
import {useI18n} from '@/lib/i18n/provider';
import {Field} from './shared';
import {KpiPeriodAction} from './kpi-period-submit';

type Draft={source:KpiCatalogSource;aggregation:KpiAggregation|'';direction:KpiDirection|'';target:string;weight:string;editorId:string;inputKey:string;sourceContract:string};
const quantity=/^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,6})?$/;

export function KpiPeriodCreateForm({teamId,initialMonth,session,onCreated,onDirtyChange,onCancel}:{teamId:string;initialMonth:string;session:SessionInfo;onCreated:(id:string)=>void;onDirtyChange:(dirty:boolean)=>void;onCancel:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const [id]=useState(()=> 'period-'+crypto.randomUUID());
 const [month,setMonth]=useState(initialMonth),[scheme,setScheme]=useState('');
 const [rows,setRows]=useState<Draft[]>([]),[offset,setOffset]=useState(0);
 const [catalog,setCatalog]=useState<KpiPeriodCatalogPage|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [refresh,setRefresh]=useState(0),[dirty,setDirty]=useState(false);
 useEffect(()=>{onDirtyChange(dirty);},[dirty,onDirtyChange]);
 useEffect(()=>{
  if(!dirty)return;
  const protect=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',protect);
  return()=>window.removeEventListener('beforeunload',protect);
 },[dirty]);
 useEffect(()=>{
  const controller=new AbortController();
  setCatalog(null);setLoading(true);setError('');
  void getKpiPeriodCatalog({teamId,offset,limit:20},controller.signal).then(result=>{
   if(!controller.signal.aborted){setCatalog(result);setLoading(false);}
  }).catch((cause:unknown)=>{
   if(!controller.signal.aborted){setError(cause instanceof Error?cause.message:'KPI catalog unavailable');setLoading(false);}
  });
  return()=>controller.abort();
 },[teamId,offset,refresh]);
 const edit=(index:number,patch:Partial<Draft>)=>{
  setRows(previous=>previous.map((row,i)=>i===index?{...row,...patch}:row));setDirty(true);
 };
 const add=(source:KpiCatalogSource)=>{
  setRows(previous=>previous.some(row=>row.source.id===source.id)?previous:[...previous,{source,aggregation:'',direction:'',target:String(source.target),weight:'',editorId:'',inputKey:'',sourceContract:''}]);
  setDirty(true);
 };
 const weightTotal=rows.reduce((total,row)=>total+(/^\d+$/.test(row.weight)?Number(row.weight):0),0);
 const validMonth=/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month);
 const valid=validMonth&&scheme.trim().length>0&&rows.length>0&&weightTotal===10000&&rows.every(row=>
  row.aggregation!==''&&row.direction!==''&&quantity.test(row.target)&&/^\d+$/.test(row.weight)&&Number(row.weight)>0&&
  Number.isSafeInteger(Number(row.weight))&&Boolean(catalog?.members.some(member=>member.id===row.editorId))&&
  row.inputKey.trim().length>0&&row.sourceContract.trim().length>0);
 const manifest:KpiCycleDefinition[]=rows.map(row=>({
  kpiId:row.source.id,definitionVersion:row.source.definitionVersion,title:row.source.title,unit:row.source.unit,
  aggregation:row.aggregation as KpiAggregation,direction:row.direction as KpiDirection,
  sourceTarget:row.source.target,target:row.target,weightBps:Number(row.weight),editorIds:[row.editorId],
  slots:[{inputKey:row.inputKey.trim(),required:true,sourceContract:row.sourceContract.trim()}]
 }));
 return <section role="region" aria-label={th?'สร้างงวด KPI':'Create KPI period'} className="panel kpi-period-create">
  <h3>{th?'สร้างงวด KPI จากรายการที่ตรวจสอบสิทธิ์แล้ว':'Create KPI period from authorized catalog'}</h3>
  <p className="muted">{th?'กำหนดสูตร เป้าหมาย น้ำหนัก ผู้บันทึก และแหล่งข้อมูลอย่างชัดเจน ไม่คัดลอกค่า Actual อัตโนมัติ':'Choose each formula, target, score weight, assigned editor and input source explicitly. No current Actual is copied.'}</p>
  <div className="kpi-period-create-fields">
   <Field label={th?'เดือน':'Month'}><input type="month" value={month} onChange={event=>{setMonth(event.target.value);setDirty(true);}}/></Field>
   <Field label={th?'รหัสชุดงวด':'Period scheme ID'}><input value={scheme} onChange={event=>{setScheme(event.target.value);setDirty(true);}}/></Field>
  </div>
  {loading&&<p role="status">{th?'กำลังโหลดทะเบียน KPI…':'Loading KPI catalog…'}</p>}
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button type="button" className="button secondary" onClick={()=>setRefresh(v=>v+1)}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
  {catalog&&<div className="kpi-period-create-catalog">
   <h4>{th?'เลือก KPI ที่จะรวมในงวด':'Select KPIs for this period'}</h4>
   {catalog.items.map(item=><div key={item.id} className="kpi-period-create-choice"><span>{item.title} ({item.unit})</span><button type="button" className="button secondary small-button" disabled={rows.some(row=>row.source.id===item.id)} onClick={()=>add(item)}>{th?'เพิ่ม ':'Add '}{item.title}</button></div>)}
   {catalog.total===0&&<p>{th?'ไม่พบ KPI ในทีมนี้':'No KPIs in this Team'}</p>}
   {catalog.total>catalog.limit&&<nav aria-label={th?'หน้ารายการ KPI':'KPI catalog pages'} className="kpi-period-pagination"><button className="button secondary" disabled={offset===0} onClick={()=>setOffset(v=>Math.max(0,v-20))}>{th?'ก่อนหน้า':'Previous'}</button><span>{offset+1}–{Math.min(offset+catalog.items.length,catalog.total)} / {catalog.total}</span><button className="button secondary" disabled={offset+catalog.limit>=catalog.total} onClick={()=>setOffset(v=>v+20)}>{th?'ถัดไป':'Next'}</button></nav>}
  </div>}
  {rows.map((row,index)=><fieldset key={row.source.id} className="kpi-period-create-definition">
   <legend>{row.source.title} · {row.source.unit}</legend>
   <div className="kpi-period-create-fields">
    <Field label={th?'สูตรรวมผล':'Aggregation'}><select value={row.aggregation} onChange={event=>edit(index,{aggregation:event.target.value as KpiAggregation})}><option value="">{th?'เลือกสูตร':'Select formula'}</option>{(['RATIO_OF_SUMS','WEIGHTED_MEAN','SUM','LAST'] as const).map(value=><option key={value} value={value}>{value}</option>)}</select></Field>
    <Field label={th?'ทิศทางคะแนน':'Direction'}><select value={row.direction} onChange={event=>edit(index,{direction:event.target.value as KpiDirection})}><option value="">{th?'เลือกทิศทาง':'Select direction'}</option><option value="HIGHER_IS_BETTER">{th?'ค่าสูงดีกว่า':'Higher is better'}</option><option value="LOWER_IS_BETTER">{th?'ค่าต่ำดีกว่า':'Lower is better'}</option></select></Field>
    <Field label={th?'เป้าหมาย':'Target'}><input value={row.target} inputMode="decimal" onChange={event=>edit(index,{target:event.target.value})}/></Field>
    <Field label={th?'น้ำหนัก (basis points)':'Weight (basis points)'}><input type="number" min={1} max={10000} step={1} value={row.weight} onChange={event=>edit(index,{weight:event.target.value})}/></Field>
    <Field label={th?'ผู้บันทึกที่ได้รับมอบหมาย':'Assigned editor'}><select value={row.editorId} onChange={event=>edit(index,{editorId:event.target.value})}><option value="">{th?'เลือกสมาชิก':'Select member'}</option>{catalog?.members.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
    <Field label={th?'รหัสข้อมูลนำเข้า':'Input key'}><input value={row.inputKey} onChange={event=>edit(index,{inputKey:event.target.value})}/></Field>
    <Field label={th?'เงื่อนไขแหล่งข้อมูล':'Source contract'}><input value={row.sourceContract} onChange={event=>edit(index,{sourceContract:event.target.value})}/></Field>
   </div>
   <button type="button" className="button secondary small-button" onClick={()=>{setRows(previous=>previous.filter((_,i)=>i!==index));setDirty(true);}}>{th?'ลบ ':'Remove '}{row.source.title}</button>
  </fieldset>)}
  <p role="status">{th?'น้ำหนักรวม ':'Total score weight: '}{weightTotal}/10000</p>
  {catalog&&<KpiPeriodAction id={id} command={{type:'CREATE_KPI_CYCLE',id,teamId,periodSchemeId:scheme.trim(),month,manifest}}
   availability={{allowed:valid,reason:valid?null:(th?'ระบุเดือน รหัสงวด KPI ผู้บันทึก แหล่งข้อมูล และน้ำหนักรวม 10000 ให้ครบ':'Choose a month, scheme, KPIs, editors, sources and weights totaling 10000.')}}
   session={session} onSubmitted={()=>{setDirty(false);onCreated(id);}}/>}
  <button type="button" className="button secondary" onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
 </section>;
}
