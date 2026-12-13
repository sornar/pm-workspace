import Link from 'next/link';
import {useCallback,useState} from 'react';
import {ArrowUpRight} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';
import type {OverviewPage} from '@/domain/overview-view';
import type {Task} from '@/domain/model';
import {officeSignals,publishedPerformance} from '@/domain/office-signals';
import {getKpiPeriod,getKpiPeriods} from '@/lib/kpi-period-client';
import {useScopedRead} from './use-scoped-read';
import {roomTitles,type Room} from './office-layout';
import type {Display} from './office-materials';

export function useOffice(overview:OverviewPage,items:Task[],capacity:number|undefined,room:Room,th:boolean){
 const {active,riskProjects,blocked,bau}=officeSignals(overview,items);
 const [periodId,setPeriod]=useState('');
 const readPeriods=useCallback((signal:AbortSignal)=>getKpiPeriods({limit:20},signal),[]);
 const periods=useScopedRead('office-periods',room==='KPI'?readPeriods:null,overview.checkedAt,'KPI');
 const published=periods.data?.items.filter(p=>p.publishedRevision!==null).sort((a,b)=>b.period.month.localeCompare(a.period.month))??[];
 const period=published.find(p=>p.id===periodId)??published[0];
 const previous=period&&published.find(p=>p.period.month<period.period.month&&p.teamId===period.teamId&&p.periodSchemeId===period.periodSchemeId);
 const id=period?.id,prior=previous?.id;
 const read=useCallback((signal:AbortSignal)=>getKpiPeriod(id!,signal),[id]);
 const compare=useCallback((signal:AbortSignal)=>getKpiPeriod(prior!,signal),[prior]);
 const current=useScopedRead(id??'',id?read:null,overview.checkedAt,'KPI');
 const earlier=useScopedRead(prior??'',prior?compare:null,overview.checkedAt,'KPI');
 const performance=current.data?publishedPerformance(current.data,earlier.data??undefined):[];
 const below=performance.filter(p=>p.below).length;
 const display=(name:Room,stat:number|string,caption:string,alert=false):Display=>({title:roomTitles[name][th?1:0],stat:String(stat),caption,alert});
 const {openRisks,awaitingDecisions}=overview.governance;
 const displays:Record<Room,Display>={
  Team:display('Team',items.length,th?'งานที่โหลดตามตัวกรอง':'Tasks in this selection'),
  Executive:display('Executive',openRisks,th?'ความเสี่ยงที่ยังเปิด':'Open project risks',!!openRisks),
  Projects:display('Projects',riskProjects.length,th?'โปรเจกต์ที่มีงานล่าช้าหรือติดปัญหา':'Projects with overdue or blocked work',!!riskProjects.length),
  Review:display('Review',overview.metrics.overdue,th?'งานเกินกำหนด':'Overdue tasks',!!overview.metrics.overdue),
  KPI:display('KPI',performance.some(p=>p.score!==null)?below:'—',th?'ต่ำกว่าเป้าในงวดที่เลือก':'Below target in selected period',!!below),
  Operations:display('Operations',bau.length,th?'งาน BAU ที่โหลดตามตัวกรอง':'BAU tasks in this selection'),
 };
 const ratio=(room:Room,part:number,total:number,caption:string)=>{
  if(total>0&&part>=0&&part<=total){displays[room].ratio=part/total;displays[room].basis=caption+' '+total}
 };
 ratio('Projects',riskProjects.length,active.length,th?'จากทั้งหมด':'Of');
 ratio('Review',overview.metrics.overdue,overview.metrics.open,th?'งานเปิด':'Open');
 const scored=performance.filter(row=>row.score!==null).length;
 if(scored){
  displays.KPI.secondary=String(scored);
  displays.KPI.basis=th?'มีคะแนน':'Scored';
 }
 ratio('Operations',bau.length,items.length,th?'โหลดแล้ว':'Loaded');
 const visible=new Set(overview.members.map(m=>m.id));
 const owners=new Set(items.map(t=>t.ownerId).filter(id=>id&&visible.has(id)));
 displays.Team.secondary=String(owners.size);
 displays.Team.basis=th?'ผู้รับผิดชอบที่เห็น':'Visible owners';
 displays.Executive.secondary=String(awaitingDecisions);
 displays.Executive.basis=th?'รอตัดสินใจ':'Decisions';
 return {displays,active,riskProjects,blocked,bau,capacity,openRisks,awaitingDecisions,periods,period,published,setPeriod,current,earlier,previous,performance};
}

interface PanelProps{
 room:Room;office:ReturnType<typeof useOffice>;overview:OverviewPage;onOpenTask:(id:string)=>void;
}
export function OfficePanel({room,office,overview,onOpenTask}:PanelProps){
 const {language,formatDate}=useI18n(),th=language==='th';
 const {displays,active,riskProjects,blocked,bau,capacity,openRisks,awaitingDecisions,periods,period,published,setPeriod,current,earlier,previous,performance}=office;
 const {metrics}=overview,display=displays[room];
 const link=(href:string,text:string,n?:number)=><Link href={href} prefetch={false} className="office-link"><span>{text}</span>{n!==undefined&&<b>{n}</b>}<ArrowUpRight size={15} aria-hidden="true"/></Link>;
 const task=(t:{id:string;title:string;dueDate:string})=><button type="button" className="office-row" key={t.id} onClick={()=>onOpenTask(t.id)}>{t.title}<small>{formatDate(t.dueDate)}</small></button>;
 const executiveActions=[
  {href:'/governance',label:th?'ตรวจทะเบียนความเสี่ยง':'Review open risks',count:openRisks},
  {href:'/tasks?queue=overdue',label:th?'ตรวจงานเกินกำหนด':'Review overdue tasks',count:metrics.overdue},
  {href:'/tasks?queue=open&status=BLOCKED',label:th?'แก้งานติดปัญหา':'Resolve blocked tasks',count:blocked},
  {href:'/governance',label:th?'เรื่องรอตัดสินใจ':'Pending decisions',count:awaitingDecisions},
  {href:'/fte',label:capacity===undefined?(th?'FTE · ยังไม่มีข้อมูล':'FTE · data unavailable'):(th?'ตรวจสมาชิกที่เกินกำลังรองรับ':'Review members over capacity'),count:capacity},
  {href:'/tasks?queue=upcoming',label:th?'ใกล้ถึงกำหนด':'Upcoming deadlines',count:metrics.upcoming},
 ];
 const first=executiveActions.find(row=>row.count!==undefined&&row.count>0);
 const action=(row:typeof executiveActions[number])=>link(row.href,row.label,row.count);
 const [,late,stuck,decision,load,upcoming]=executiveActions.map(action);
 return <section className="office-panel" aria-label={display.title}>
  <div className="office-summary" aria-live="polite">
   <small>{room==='Team'||room==='Operations'?(th?'เฉพาะงานที่โหลด':'LOADED TASKS'):room==='KPI'?(th?'งวดที่ประกาศแล้ว':'PUBLISHED PERIOD'):(th?'ภาพรวมตามสิทธิ์ของคุณ':'YOUR OVERVIEW')}</small>
   <h3>{display.title}</h3>
   <div><strong className={display.alert?'office-attention':''}>{display.stat}</strong><span>{display.caption}{display.basis&&<small>{display.secondary?display.secondary+' · ':''}{display.basis}</small>}</span></div>
  </div>
  {room==='Executive'&&<>
   {first&&<div className="office-priority"><small>{th?'แนะนำให้ตรวจรายการนี้ก่อน':'Suggested first review'}</small>{action(first)}</div>}
   {executiveActions.filter(row=>row!==first).map(row=><div key={row.label}>{action(row)}</div>)}
   {link('/kpi/periods',th?'ตรวจผล KPI รายงวด':'Review KPI performance')}
   {link('/portfolio',th?'ภาพรวมพอร์ตโครงการ':'Portfolio performance')}
   {link('/outcomes',th?'เป้าหมายและ KPI ที่เชื่อมโยง':'Objectives and linked KPIs')}
   {overview.attention.map(task)}
  </>}
  {room==='Projects'&&<>
   {link('/projects',th?'โปรเจกต์ทั้งหมด':'All projects')}
   {link('/projects?section=plans',th?'แผนและงานที่ขึ้นต่อกัน':'Plans and dependencies')}
   {link('/tasks?view=gantt',th?'กำหนดการ Gantt':'Gantt timeline')}
   {[...riskProjects,...active.filter(p=>!riskProjects.includes(p))].map(({project,tracking:t})=><article key={project.id}>
    {link('/project-review?project='+encodeURIComponent(project.id),project.title)}
    <small>{t.progress==null?'—':t.progress+'%'} · {t.overdue} {th?'เกินกำหนด':'overdue'} · {t.blocked} {th?'ติดปัญหา':'blocked'}</small>
    {t.nextTask&&task(t.nextTask)}
   </article>)}
  </>}
  {room==='Team'&&<>{load}{link('/mine',th?'งานของฉัน':'My assignments')}{link('/activity',th?'กิจกรรมทีม':'Team activity')}</>}
  {room==='Review'&&<>
   {link('/project-review',th?'เปิดรายงานรายสัปดาห์':'Weekly Project Review')}
   {late}{stuck}{decision}{upcoming}
   {link('/reviews',th?'งานรอการตรวจ':'Review queue',metrics.review)}
   {link('/actions',th?'รายการที่ต้องดำเนินการ':'Action items')}
   {overview.attention.map(task)}
  </>}
  {room==='Operations'&&<>
   {link('/tasks/recurring',th?'จัดการงานประจำตามรอบ':'Recurring activities')}
   {link('/tasks?queue=open&workType=BAU',th?'งาน BAU ที่ยังเปิดทั้งหมด':'All open BAU tasks')}
   {link('/tasks?queue=upcoming&workType=BAU',th?'งาน BAU ใกล้ถึงกำหนด':'Upcoming BAU deadlines')}
   {link('/tasks?queue=overdue&workType=BAU',th?'งาน BAU เกินกำหนด':'Overdue BAU tasks')}
   {bau.map(task)}
  </>}
  {room==='KPI'&&<>
   {link('/kpi',th?'แดชบอร์ด KPI':'KPI dashboard')}{link('/kpi/periods',th?'ทุกงวดและประวัติ':'All periods and history')}
   {periods.data&&<small>{th?'ประกาศแล้ว':'Published'} {published.length} · {th?'โหลดแล้ว':'Loaded'} {periods.data.items.length} / {periods.data.total}</small>}
   {period&&<label className="form-field">{th?'เลือกงวด':'Reporting period'}<select value={period.id} onChange={e=>setPeriod(e.target.value)}>{published.map(p=><option key={p.id} value={p.id}>{p.period.month} · {p.teamId} · {p.periodSchemeId}</option>)}</select></label>}
   {(periods.loading||current.loading)&&<p role="status">{th?'กำลังโหลด KPI…':'Loading KPI…'}</p>}
   {[periods,current,earlier].map((r,i)=>r.error?<button className="button secondary" key={i} onClick={r.retry}>{i===2?(th?'ลองโหลดงวดก่อนอีกครั้ง':'Retry previous period'):(th?'ลองโหลด KPI อีกครั้ง':'Retry KPI')}</button>:null)}
   {periods.data&&!period&&<p>{th?'ไม่มีงวดที่ประกาศในหน้านี้':'No published period on this page.'}</p>}
   {period&&link('/kpi/periods?period='+encodeURIComponent(period.id),(th?'เปิดงวด · รุ่น ':'Open period · revision ')+period.publishedRevision)}
   {performance.map(({row,score,before,below})=><article key={row.kpiId}>
    {link('/kpi?kpi='+row.kpiId,row.title)}
    <small>{th?'จริง / เป้าหมาย':'Actual / target'} · {row.aggregate.actual??'—'} / {row.target} {row.unit}</small>
    <p className={below?'office-attention':''}>{score===null?(th?'ยังไม่มีคะแนน':'Not scored'):(below?(th?'ต่ำกว่าเป้า · ':'Below target · '):'')+score.toFixed(1)+'%'}</p>
    {previous&&before!==null&&<small>{previous.period.month} · {before.toFixed(1)}%</small>}
    {below&&link('/outcomes?kpi='+row.kpiId,th?'ตรวจงานที่เชื่อมโยง':'Inspect linked delivery')}
   </article>)}
  </>}
 </section>;
}
