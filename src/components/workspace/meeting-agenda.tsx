import Link from 'next/link';
import {ArrowUpRight,ChevronDown,GitFork,UsersRound} from 'lucide-react';
import {useId,useState} from 'react';
import type {WorkplaceWorker} from '@/domain/work-map';
import type {WeeklyFte} from './weekly-fte';
import {agendaContext} from '@/domain/agenda-context';
import {AgendaConnections} from './agenda-connections';
import {deskChoices,DeskFilters,ReturnToRoom,type Choice} from './desk-filters';
import {agendaFilters,agendaForReason,type AgendaFilter,type MeetingAgenda} from '@/domain/meeting-agenda';
import {useI18n} from '@/lib/i18n/provider';

interface Props{
 agenda:MeetingAgenda;
 choices:Choice<AgendaFilter>[];
 filter:AgendaFilter;
 onFilter:(reason:AgendaFilter)=>void;
 onOpenTask:(id:string)=>void;
 onReturn:()=>void;
 includeAll?:()=>void;
 loaded:number;
 total:number;
 weekStart:string;
 teamId:string;
 workers:WorkplaceWorker[];
 weekly:WeeklyFte;
}

function agendaLabels(th:boolean):Record<AgendaFilter,string>{
 return th?{ALL:'ทุกหัวข้อ',BLOCKED:'ติดปัญหา',OVERDUE:'เกินกำหนด',IN_REVIEW:'รอตรวจ'}
  :{ALL:'All topics',BLOCKED:'Blocked',OVERDUE:'Overdue',IN_REVIEW:'In review'};
}
export function agendaChoices(agenda:MeetingAgenda,filter:AgendaFilter,th:boolean){
 return deskChoices(agendaFilters,agendaLabels(th),{ALL:agenda.total,...agenda.counts},filter);
}

export function MeetingAgendaView({agenda,choices,filter,onFilter,onOpenTask,onReturn,includeAll,loaded,total,weekStart,teamId,workers,weekly}:Props){
 const {language,formatDate}=useI18n(),th=language==='th',labels=agendaLabels(th);
 const groups=agendaForReason(agenda,filter);
 const panelId=useId();
 const [expanded,setExpanded]=useState<{agenda:MeetingAgenda;filter:AgendaFilter;id:string}|null>(null);
 const selected=expanded?.agenda===agenda&&expanded.filter===filter?expanded.id:null;
 if(expanded&&!selected)setExpanded(null);
 const context=selected?agendaContext(workers,selected,teamId):null;
 const count=choices.find(choice=>choice.active)!.count;
 const title=th?'วาระประชุม':'Meeting agenda';
 return <section className="meeting-agenda" aria-label={title}>
  <header><UsersRound aria-hidden="true" size={19}/><h3>{title}</h3></header>
  <div className="agenda-scope">
   <span>{th?'ตามตัวกรองในผัง':'Map selection'} · {loaded} / {total}</span>
   {includeAll&&<button type="button" className="text-link" onClick={includeAll}>{th?'รวมทุกสถานะที่ยังเปิด':'Include all open statuses'}</button>}
  </div>
  {loaded<total&&<p className="agenda-partial">{th?'นับเฉพาะงานที่โหลดในหน้านี้ ลองกรองทีมเพื่อดูงานที่เหลือ':'Partial results. Counts use the loaded page. Narrow the team filter to see other tasks.'}</p>}
  <DeskFilters kind="agenda" title={th?'หัวข้อที่จะคุย':'Discussion topics'} choices={choices} onFilter={reason=>{setExpanded(null);onFilter(reason)}}/>
  <p className="agenda-count" role="status">{labels[filter]} · {count}{th?' งาน':count===1?' task':' tasks'}</p>
  {agenda.total<agenda.counts.BLOCKED+agenda.counts.OVERDUE+agenda.counts.IN_REVIEW&&
   <p className="agenda-note">{th?'งานเดียวอาจมีหลายหัวข้อ ยอดรวมไม่นับซ้ำ':'A task can have several topics. The total counts it once.'}</p>}
  {groups.length===0&&<p className="agenda-empty">{th?'ไม่มีงานตรงกับหัวข้อนี้ในรายการที่โหลด':'No matching items on this page.'}</p>}
  {groups.map(group=><section className="agenda-project" key={group.key}>
   <h4>{group.name??(group.kind==='routine'?(th?'ไม่ผูกโปรเจกต์':'No project'):(th?'ข้อมูลโปรเจกต์ไม่พร้อมใช้งาน':'Project details unavailable'))}</h4>
   {group.kind==='project'&&!group.href&&<p className="agenda-note">{th?'ยังไม่มีรายงานในขอบเขตที่เลือก':'Review unavailable for this selection.'}</p>}
   {group.href&&<Link className="agenda-review" href={group.href} prefetch={false}>
    <span>{th?'ทบทวนโปรเจกต์':'Review project'}</span>
    <span className="sr-only">{' '+group.name}</span>
    <ArrowUpRight size={16} aria-hidden="true"/>
   </Link>}
   <ul>{group.items.map(item=><li key={item.id}>
    <button type="button" data-agenda-task={item.id} onClick={()=>onOpenTask(item.id)}>
     <strong>{item.title}</strong>
     <span>{item.reasons.map(r=><span key={r} data-topic={r}>{labels[r]}</span>)}{item.dueDate&&<time dateTime={item.dueDate}>{formatDate(item.dueDate)}</time>}</span>
    </button>
    <button type="button" className="agenda-connect" aria-expanded={selected===item.id}
     aria-controls={selected===item.id?panelId:undefined}
     aria-label={(th?'ภาระงานและ KPI ของ ':'Workload and KPIs for ')+item.title}
     onClick={()=>setExpanded(selected===item.id?null:{agenda,filter,id:item.id})}>
     <GitFork size={15} aria-hidden="true"/>{th?'ภาระงานและ KPI':'Workload and KPIs'}<ChevronDown size={16} aria-hidden="true"/>
    </button>
    {selected===item.id&&<div id={panelId} className="agenda-connections">
     {context?<AgendaConnections context={context} weekStart={weekStart} weekly={weekly}/>
      :<p>{th?'ไม่พบงานในขอบเขตนี้':'Task unavailable in this selection.'}</p>}
    </div>}
   </li>)}</ul>
  </section>)}
  {groups.some(g=>g.href)&&<p className="agenda-note">{th?'รายงานเปิดงานทุกสถานะตามสิทธิ์ในโปรเจกต์และทีมที่เลือก สัปดาห์ FTE เริ่ม ':'Review includes all permitted statuses for the project and selected team. FTE week starts '}{formatDate(weekStart)}</p>}
  <ReturnToRoom onReturn={onReturn}/>
 </section>;
}
