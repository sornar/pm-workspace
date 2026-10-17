'use client';
import {AlertTriangle} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';

export interface FteTotals {BAU:number;PROJECT:number;ADHOC:number;total:number;}
export interface FteWorkTypeMix {BAU:{actual:number;plan:number};PROJECT:{actual:number;plan:number};ADHOC:{actual:number;plan:number};}
export interface FteCapacityRow {memberId:string;memberName:string;teamIds:string[];capacityHours:number|null;plan:FteTotals;actual:FteTotals;planFte:number|null;actualFte:number|null;utilization:number|null;utilizationBasis:'ACTUAL'|'PLAN'|null;status:'AVAILABLE'|'BALANCED'|'NEAR_CAPACITY'|'OVER_CAPACITY'|null;warning:string|null;}
export interface FteTrendRow {weekStart:string;capacityHours:number;actualHours:number;plannedHours:number;actualFte:number|null;planFte:number|null;utilization:number|null;}
export interface FteSummarySignals {capacityHours:number;actualHours:number;plannedHours:number;actualFte:number|null;planFte:number|null;utilization:number|null;workTypeMix:FteWorkTypeMix;overCapacityMembers:number;overEstimateTasks:number;}
export interface FteSummaryView {weekStart:string;filteredUtilization:boolean;memberOptions:{id:string;name:string}[];rows:FteCapacityRow[];signals:FteSummarySignals;trend:FteTrendRow[];}

const hours=(value:number)=>`${Number.isInteger(value)?value:value.toFixed(1)}h`;
const pair=(actual:number,plan:number)=>`${hours(actual)} | ${hours(plan)}`;
const pct=(value:number|null)=>value===null?'—':`${Math.round(value*100)}%`;

export function FteCapacityBoard({summary,onMember,canOpenMember}:{summary:FteSummaryView;onMember?:(memberId:string)=>void;canOpenMember?:(memberId:string)=>boolean}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const statusLabel=(status:FteCapacityRow['status'])=>status?({AVAILABLE:t('พร้อมรับงาน','Available'),BALANCED:t('สมดุล','Balanced'),NEAR_CAPACITY:t('ใกล้เต็มความจุ','Near capacity'),OVER_CAPACITY:t('เกินความจุ','Over capacity')}[status]):t('ไม่พร้อมคำนวณ','Capacity unavailable');
 const remaining=(row:FteCapacityRow)=>{if(row.capacityHours===null)return '—';const value=row.capacityHours-row.plan.total;return value>=0?t(`${hours(value)} คงเหลือ`,`${hours(value)} left`):t(`${hours(Math.abs(value))} เกิน`,`${hours(Math.abs(value))} over`);};
 return <section className="panel fte-board-panel">
  <div className="panel-heading"><div><h2>{t('ความจุสมาชิก','Member Capacity')}</h2><p>{t('ใช้จริง = Actual · จัดสรรแล้ว = Plan · เทียบกับความจุรายสัปดาห์','Used = credited Actual · Allocated = Plan · against weekly effective capacity.')}</p>{summary.filteredUtilization&&<p className="fte-filter-context" role="status">{t('เฉพาะงานที่ตรงตัวกรอง โดยยังใช้ความจุเต็มสัปดาห์เป็นฐาน ค่าคงเหลือในมุมมองนี้ไม่ใช่เวลาว่างรวมของสมาชิก','Matching work only; the denominator is full weekly capacity. Remaining capacity in this view is not the member’s total free capacity.')}</p>}</div><span className="count-pill">{summary.rows.length} {t('คน','members')}</span></div>
  {summary.rows.length===0?<div className="empty-state"><h3>{t('ยังไม่มีสมาชิกในมุมมองนี้','No members in this view')}</h3><p>{t('ตรวจตัวกรองหรือกำหนดความจุสมาชิกในการตั้งค่า','Check filters or configure member capacity in Settings.')}</p></div>:<div className="table-scroll fte-table-scroll" tabIndex={0} role="region" aria-label={t('เลื่อนตารางความจุสมาชิก','Scrollable member capacity')}>
   <table className="fte-capacity-table" aria-label={t('ความจุสมาชิก','Member Capacity')}><thead><tr>
    <th scope="col">{t('สมาชิก','Member')}</th><th scope="col">{t('ความจุ','Capacity')}</th><th scope="col">{t('ใช้จริง','Used')}</th><th scope="col">{t('จัดสรรแล้ว','Allocated')}</th><th scope="col">{summary.filteredUtilization?t('ความจุคงเหลือในมุมมองนี้','Capacity remaining in this view'):t('แผนคงเหลือ','Plan remaining')}</th><th scope="col">{t('สถานะ','Status')}</th><th scope="col">{t('รวม ใช้จริง | แผน','Total Actual | Plan')}</th><th scope="col">{t('BAU ใช้จริง | แผน','BAU Actual | Plan')}</th><th scope="col">{t('โปรเจกต์ ใช้จริง | แผน','Project Actual | Plan')}</th><th scope="col">{t('ADHOC ใช้จริง | แผน','ADHOC Actual | Plan')}</th>
   </tr></thead><tbody>{summary.rows.map(row=><tr key={row.memberId}>
    <td>{onMember&&(!canOpenMember||canOpenMember(row.memberId))?<button className="fte-member-link" onClick={()=>onMember(row.memberId)}>{row.memberName}</button>:row.memberName}</td>
    <td>{row.capacityHours===null?t('ยังไม่กำหนด','Not configured'):hours(row.capacityHours)}</td>
    <td className="fte-capacity-used"><strong>{pct(row.actualFte)}</strong><small>{row.capacityHours===null?'—':`${hours(row.actual.total)} / ${hours(row.capacityHours)}`}</small></td>
    <td className="fte-capacity-allocated"><strong>{pct(row.planFte)}</strong><small>{row.capacityHours===null?'—':`${hours(row.plan.total)} / ${hours(row.capacityHours)}`}</small></td>
    <td className="fte-capacity-remaining">{remaining(row)}</td>
    <td><span className={`fte-capacity-status fte-${row.status?.toLowerCase()??'unknown'}`}>{row.warning&&<AlertTriangle size={13} aria-hidden="true"/>}{statusLabel(row.status)}</span>{row.utilizationBasis&&<small className="fte-utilization-basis">{row.utilizationBasis==='ACTUAL'?t('ฐาน: ใช้จริง','Actual basis'):t('ฐาน: แผน','Plan basis')}</small>}</td>
    <td><strong>{pair(row.actual.total,row.plan.total)}</strong></td><td>{pair(row.actual.BAU,row.plan.BAU)}</td><td>{pair(row.actual.PROJECT,row.plan.PROJECT)}</td><td>{pair(row.actual.ADHOC,row.plan.ADHOC)}</td>
   </tr>)}</tbody></table>
  </div>}
 </section>;
}
