import Link from 'next/link';
import {useCallback,useEffect,useState} from 'react';
import {ArrowUpRight,Armchair,UsersRound} from 'lucide-react';
import {linkedIndicators,ownerWeek,type AgendaContext} from '@/domain/agenda-context';
import type {OutcomePortfolioPage} from '@/domain/outcome-view';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {capacityLabel} from './capacity-label';
import {useScopedRead} from './use-scoped-read';
import type {AgendaReads} from './weekly-fte';
import './agenda-connections.css';

interface Props {
 context:AgendaContext;
 weekStart:string;
 weekly:AgendaReads;
 onVisit:()=>void;
}

function OwnerHours({value,weekStart,filtered}:{value:NonNullable<ReturnType<typeof ownerWeek>>;weekStart:string;filtered:boolean}){
 const {language,formatDate}=useI18n(),th=language==='th';
 const format=(n:number|null)=>n===null?'—':n.toLocaleString(th?'th-TH':'en-GB',{maximumFractionDigits:2})+(th?' ชม.':'h');
 const fields=[[th?'ตามแผน':'Planned',value.planned],[th?'ใช้จริง':'Actual',value.actual],[th?'ความจุ':'Capacity',value.capacity]] as const;
 return <>
  <div className="owner-week">{th?'สัปดาห์เริ่ม':'Week of'} {formatDate(weekStart)}</div>
  <dl className="owner-hours">
   {fields.map(([label,amount])=><div key={label}><dt>{label}</dt><dd>{format(amount)}</dd></div>)}
  </dl>
  {value.utilization!==null&&<div className="owner-meter" aria-hidden="true" data-over={value.status==='OVER_CAPACITY'}>
    <i style={{width:Math.min(100,value.utilization*100)+'%'}}/>
  </div>}
  <div className="owner-utilization">
   <strong>{capacityLabel(value.status,th)}</strong>
   {value.utilization!==null&&<span>{Math.round(value.utilization*100)}% · {value.basis==='ACTUAL'?(th?'จากเวลาจริง':'Actual basis'):(th?'จากแผน':'Plan basis')}</span>}
  </div>
  <p className="agenda-note">{filtered
   ?(th?'ชั่วโมงของทีมที่เลือก เทียบกับความจุเต็มสัปดาห์ของผู้รับผิดชอบ':'Selected team hours against the owner’s full weekly capacity.')
   :(th?'รวมงานทุกทีมที่ดูได้ตลอดสัปดาห์ของผู้รับผิดชอบ':'Owner’s week across all teams you can view.')}</p>
  <Link href={value.href} prefetch={false}>{th?'เปิดรายงาน FTE':'Open FTE report'}<ArrowUpRight size={15} aria-hidden="true"/></Link>
 </>;
}

export function AgendaConnections({context,weekStart,weekly,onVisit}:Props){
 const {language}=useI18n(),th=language==='th';
 const {owner,teamFilter,taskId}=context;
 const filter=teamFilter?{team:teamFilter}:undefined;
 const query=new URLSearchParams({task:taskId,...filter}).toString();
 const hoursQuery=new URLSearchParams({weekStart,...filter}).toString();
 const {onAgendaDenied,agendaNeedsFreshRead}=weekly;
 const shared=!teamFilter&&!agendaNeedsFreshRead&&weekStart===weekly.weekStart;
 // No extra reads on entering the office. Read independent sources in parallel only
 // for the expanded row. A new topic, page, team or refresh discards this component.
 const readHours=useCallback((signal:AbortSignal)=>
  api<NonNullable<AgendaReads['summary']>>('/api/fte/summary?'+hoursQuery,{signal}),[hoursQuery]);
 const readLinks=useCallback((signal:AbortSignal)=>
  api<OutcomePortfolioPage>('/api/outcomes?'+query+'&limit=8',{signal}),[query]);
 const outcomes=useScopedRead(query,readLinks,weekStart,'Outcomes');
 const readWeek=owner&&!shared&&!outcomes.denied&&!weekly.denied;
 const scoped=useScopedRead(hoursQuery,readWeek?readHours:null,weekStart,'FTE');
 const hours=shared?{...weekly,data:weekly.summary}:scoped;
 // Check after the responses arrive, and again before moving to the desk.
 // An unchanged session can lose a team while a topic is open.
 const [visiting,setVisiting]=useState(false);
 const loaded=outcomes.data&&(!owner||hours.data);
 const access=useScopedRead(visiting?'desk':'row',loaded?weekly.verifyReadScope:null,outcomes.data,'Access');
 const denied=outcomes.denied||hours.denied||weekly.denied||access.denied||access.data===false;
 useEffect(()=>{if(visiting&&access.data&&!denied)onVisit()},[visiting,access.data,denied,onVisit]);
 useEffect(()=>{if(denied)onAgendaDenied()},[denied,onAgendaDenied]);
 if(denied)return <p role="status">{th?'ตรวจสิทธิ์อีกครั้งโดยรีเฟรชหน้า':'Refresh the page to check access again.'}</p>;
 const value=ownerWeek(hours.data,context,weekStart);
 const indicators=linkedIndicators(outcomes.data?.items??[],context);
 const retry=(run:()=>void)=><button type="button" className="text-link" onClick={run}>{th?'ลองอีกครั้ง':'Try again'}</button>;
 // Keep both datasets concealed until their current reads succeed.
 if(outcomes.loading||owner&&hours.loading||access.loading)return <p role="status">{th?'กำลังโหลด…':'Loading…'}</p>;
 if(outcomes.error)return <div role="status">{th?'โหลด KPI ไม่ได้':'KPIs unavailable'} {retry(outcomes.retry)}</div>;
 if(owner&&hours.error)return <div role="status">{th?'โหลดภาระงานไม่ได้':'Workload unavailable'} {retry(hours.retry)}</div>;
 if(!access.data)return <div role="status">{th?'ตรวจสิทธิ์ไม่สำเร็จ':'Could not check access'} {retry(access.retry)}</div>;
 return <>
  <div className="owner-team"><UsersRound size={15} aria-hidden="true"/>{context.team}</div>
  {owner&&<strong className="owner-name">{owner.name}</strong>}
  {!owner?<p>{th?'ไม่มีชื่อผู้รับผิดชอบในขอบเขตนี้':'Owner unavailable in this selection.'}</p>
   :value?<OwnerHours value={value} weekStart={weekStart} filtered={Boolean(teamFilter)}/>
   :<p>{th?'ไม่มีข้อมูล FTE สำหรับสัปดาห์นี้':'No FTE data for this week.'}</p>}
  {owner&&outcomes.data&&hours.data&&<button type="button" className="visit-desk" onClick={()=>setVisiting(true)}>
   <Armchair size={17} aria-hidden="true"/>{th?'ไปที่โต๊ะผู้รับผิดชอบ':'Visit owner’s desk'}
  </button>}
  <h5>{th?'KPI ที่เชื่อมโยง':'Linked KPIs'}</h5>

    {indicators.length===0&&<p>{th?'ไม่พบ KPI ที่เชื่อมโยงในรายการนี้':'No visible links on this page.'}</p>}
    {indicators.map(item=><Link key={item.id} href={'/outcomes?kpi='+item.id} prefetch={false}>
     <span>{item.name}<small>{item.via==='task'?(th?'ผูกกับงานนี้':'Linked to task'):(th?'ผ่านโปรเจกต์':'Via project')}</small></span>
     <ArrowUpRight size={15} aria-hidden="true"/>
    </Link>)}
    {outcomes.data?.nextCursor&&<Link href={'/outcomes?'+query} prefetch={false}>
     {th?'ดูรายการที่เชื่อมโยงทั้งหมด':'View all links'}<ArrowUpRight size={15} aria-hidden="true"/>
    </Link>}
 </>;
}
