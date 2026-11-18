'use client';
import {useId} from 'react';
import type {KpiAggregation} from '@/domain/kpi-period-model';
import type {Language} from '@/lib/i18n/provider';
import {Field} from './shared';

const createOrder:readonly KpiAggregation[]=['RATIO_OF_SUMS','WEIGHTED_MEAN','SUM','LAST'];
const backfillOrder:readonly KpiAggregation[]=['SUM','RATIO_OF_SUMS','WEIGHTED_MEAN','LAST'];
const descriptions:Record<KpiAggregation,Record<Language,{label:string;help:string}>>={
 SUM:{
  th:{label:'ผลรวม',help:'รวมค่าตัวเลขที่บันทึกไว้ในงวด'},
  en:{label:'Sum',help:'Adds the recorded numeric values for the period.'}
 },
 RATIO_OF_SUMS:{
  th:{label:'อัตราส่วนของผลรวม (%)',help:'นำผลรวมตัวเศษหารด้วยผลรวมตัวส่วน แล้วคูณ 100 หากผลรวมตัวส่วนเป็นศูนย์จะแสดงว่าไม่มีกิจกรรม'},
  en:{label:'Ratio of sums (%)',help:'Divides the sum of numerators by the sum of denominators, then multiplies by 100. A zero total denominator means no activity.'}
 },
 WEIGHTED_MEAN:{
  th:{label:'ค่าเฉลี่ยถ่วงน้ำหนัก',help:'รวมผลรวมที่รับรอง หรือค่าคูณน้ำหนักของแต่ละรายการ แล้วหารด้วยน้ำหนักรวม หากน้ำหนักรวมเป็นศูนย์จะแสดงว่าไม่มีกิจกรรม'},
  en:{label:'Weighted mean',help:'Adds each certified total or value times its sample weight, then divides by the total weight. A zero total weight means no activity.'}
 },
 LAST:{
  th:{label:'ค่าที่สังเกตล่าสุด',help:'ใช้ค่าที่มีเวลาล่าสุด หากเวลาเดียวกันมีค่าต่างกันจะถือว่าข้อมูลไม่ถูกต้อง'},
  en:{label:'Latest observation',help:'Uses the observation with the latest timestamp. Conflicting values at the same timestamp are invalid.'}
 }
};

/** Labels explain the existing formulas; option values remain the domain codes. */
export function KpiPeriodAggregationField({value,onChange,language,variant}:{value:string;onChange:(value:KpiAggregation|'')=>void;language:Language;variant:'create'|'backfill'}){
 const descriptionId=useId(),th=language==='th';
 const info=Object.hasOwn(descriptions,value)?descriptions[value as KpiAggregation][language]:null;
 const options=variant==='create'?createOrder:backfillOrder;
 const label=th?(variant==='create'?'สูตรรวมผล':'สูตรรวมผลของ KPI'):'Aggregation';
 const placeholder=th?(variant==='create'?'เลือกสูตร':'เลือกสูตรที่รับรอง'):(variant==='create'?'Select formula':'Select certified formula');
 return <div className="kpi-period-aggregation">
  <Field label={label}><select value={value} aria-describedby={info?descriptionId:undefined} onChange={event=>onChange(event.target.value as KpiAggregation|'')}>
   <option value="">{placeholder}</option>
   {options.map(option=><option key={option} value={option}>{descriptions[option][language].label}</option>)}
  </select></Field>
  {info&&<small id={descriptionId}>{info.help}</small>}
 </div>;
}
