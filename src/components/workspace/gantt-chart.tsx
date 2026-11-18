'use client';
import {useI18n} from '@/lib/i18n/provider';
import {Fragment,useEffect,useRef,useState,type CSSProperties} from 'react';
import {ChevronDown,ChevronLeft,ChevronRight,CalendarDays} from 'lucide-react';
import type {Task,WorkspaceData} from '@/domain/model';
import {STATUS_LABEL} from '@/domain/model';
import {addDays,bangkokDate,isOverdue} from '@/domain/selectors';
import {ganttEntry,ganttPlacement,ganttTicks,ganttWindow,dayDistance,type GanttZoom} from '@/domain/gantt';
import {projectTaskGroups} from '@/domain/task-hierarchy';
import {Empty,memberName,workstreamName} from './shared';
import {GanttRecordedDates} from './gantt-recorded-dates';

export function GanttChart({tasks,data,onOpenTask,collapsedProjects,onToggleProject}:{tasks:Task[];data:WorkspaceData;onOpenTask:(id:string)=>void;collapsedProjects:ReadonlySet<string>;onToggleProject:(id:string)=>void}){
 const {tr,language,formatDate:thaiDate}=useI18n();

 const today=bangkokDate();const [zoom,setZoom]=useState<GanttZoom>('day'),[anchor,setAnchor]=useState(today);
 const window=ganttWindow(anchor,zoom),ticks=ganttTicks(window,zoom),trackWidth=window.days*window.dayWidth;
 const groups=projectTaskGroups(tasks,data),scheduledGroups=groups.map(group=>({...group,entries:group.tasks.map(ganttEntry).filter(entry=>entry!==null)})),entries=scheduledGroups.flatMap(group=>group.entries),unscheduled=tasks.filter(t=>!ganttEntry(t));
 const groupKey=(id:string)=>id||'routine',projectLabel=(title:string)=>title||tr('งานประจำ — ไม่ผูกโปรเจกต์');
 const visible=entries.filter(e=>ganttPlacement(e,window)).length;
 const todayLeft=today>=window.start&&today<=window.end?(dayDistance(window.start,today)+0.5)*window.dayWidth:null;
 const scroll=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const element=scroll.current;if(!element)return;
  const labelWidth=parseFloat(getComputedStyle(element).getPropertyValue('--gantt-label-width'))||250;
  element.scrollLeft=todayLeft===null?0:Math.max(0,todayLeft-(element.clientWidth-labelWidth)/2);
 },[anchor,zoom,todayLeft,entries.length]);
 function move(direction:number){setAnchor(zoom==='month'?`${Number(anchor.slice(0,4))+direction}-07-01`:addDays(anchor,direction*window.days));}
 if(!tasks.length)return <Empty title={tr("ไม่พบงานในมุมมองนี้")} description={tr("ลองปรับตัวกรองเพื่อดูงานบน Gantt Chart")}/>;
 return <section className="gantt-view" aria-label="Gantt Chart">
  <div className="gantt-toolbar"><div><h3><CalendarDays size={18}/> Gantt Chart</h3><p>{tr("ช่วงเวลา Planned Start → กำหนดส่ง · เวลาไทย")}</p></div>
   <div className="gantt-controls"><label className="sr-only" htmlFor="gantt-zoom">{tr("สเกลเวลา")}</label><select id="gantt-zoom" value={zoom} onChange={e=>setZoom(e.target.value as GanttZoom)}><option value="day">{tr("รายวัน")}</option><option value="week">{tr("รายสัปดาห์")}</option><option value="month">{tr("รายเดือน")}</option></select>
    <button className="icon-button" aria-label={tr("ช่วงเวลาก่อนหน้า")} onClick={()=>move(-1)}><ChevronLeft size={18}/></button><button className="button secondary small-button" onClick={()=>setAnchor(today)}>{tr("วันนี้")}</button><button className="icon-button" aria-label={tr("ช่วงเวลาถัดไป")} onClick={()=>move(1)}><ChevronRight size={18}/></button>
   </div>
  </div>
  <div className="gantt-range" aria-live="polite"><span>{thaiDate(window.start)} – {thaiDate(window.end)}</span><span>{visible}{tr(" งานในช่วงที่แสดง · ")}{entries.length}{tr(" งานมีกำหนดส่ง · ")}{unscheduled.length}{tr(" งานยังไม่ระบุกำหนดส่ง")}</span></div>
  <div className="gantt-legend"><span><i className="gantt-legend-bar"/>{tr(" ช่วง Planned Start ถึงกำหนดส่ง")}</span><span>{tr("◆ กำหนดส่งวันเดียว")}</span><span><i className="gantt-legend-today"/>{tr(" วันนี้")}</span><span>{tr("สีแสดงสถานะงาน · กรอบแดงคือเกินกำหนด")}</span></div>
  {entries.length>0&&<p className="gantt-scroll-hint">{tr("เลื่อนแนวนอนเพื่อดูวันเพิ่มเติม · เลือกชื่อหรือแถบงานเพื่อเปิดรายละเอียด")}</p>}
  {entries.length?<div ref={scroll} className="gantt-scroll" role="region" aria-label={tr("ไทม์ไลน์งาน เลื่อนแนวนอนเพื่อดูวันเพิ่มเติม")} tabIndex={0}>
   <table className="gantt-table" style={{width:`calc(${trackWidth}px + var(--gantt-label-width))`,'--gantt-day-width':`${window.dayWidth}px`} as CSSProperties}>
    <colgroup><col style={{width:'var(--gantt-label-width)'}}/><col style={{width:trackWidth}}/></colgroup>
    <thead><tr><th scope="col" className="gantt-label-cell">{tr("งาน / ผู้รับผิดชอบ")}</th><th scope="col" className="gantt-axis-cell"><span className="sr-only">{tr("ไทม์ไลน์จาก Planned Start ถึงกำหนดส่ง")}</span><div className="gantt-axis" style={{width:trackWidth}}>
     {ticks.map(t=><span className="gantt-tick" key={t.date} style={{left:t.left,width:t.width}} title={thaiDate(t.date)}>{zoom==='month'?new Intl.DateTimeFormat(language==='th'?'th-TH':'en-GB',{month:'short',timeZone:'UTC'}).format(new Date(`${t.date}T00:00:00Z`)):zoom==='week'?thaiDate(t.date):<>{Number(t.date.slice(8))}<small>{t.date.endsWith('-01')||t.date===window.start?new Intl.DateTimeFormat(language==='th'?'th-TH':'en-GB',{month:'short',timeZone:'UTC'}).format(new Date(`${t.date}T00:00:00Z`)):''}</small></>}</span>)}
     {todayLeft!==null&&<span className="gantt-today-heading" style={{left:todayLeft}} title={tr("วันนี้ {0}",{"0":thaiDate(today)})}>{tr("วันนี้")}</span>}
    </div></th></tr></thead>
    {scheduledGroups.filter(group=>group.entries.length).map(group=>{const key=groupKey(group.id),label=projectLabel(group.title),collapsed=collapsedProjects.has(key),contentId=`gantt-project-group-${key}`;return <Fragment key={key}><tbody><tr className="gantt-project-row"><th scope="rowgroup" className="gantt-label-cell"><button className="project-group-toggle" aria-expanded={!collapsed} aria-controls={contentId} aria-label={language==='th'?`${collapsed?'ขยาย':'ยุบ'}กลุ่มโปรเจกต์ ${label}`:`${collapsed?'Expand':'Collapse'} project group ${label}`} onClick={()=>onToggleProject(group.id)}>{collapsed?<ChevronRight size={16}/>:<ChevronDown size={16}/>}<span>{label}</span><span className="count-pill">{group.entries.length}</span></button></th><td/></tr></tbody><tbody id={contentId} className="gantt-project-content" hidden={collapsed}>{group.entries.map(entry=>{const {task}=entry,placement=ganttPlacement(entry,window);const caption=`${task.title} · ${tr(STATUS_LABEL[task.status])} · ${entry.reason?tr("กำหนดส่ง {0} · {1}",{"0":thaiDate(entry.end),"1":tr(entry.reason)}):tr("Planned Start {0} → กำหนดส่ง {1}",{"0":thaiDate(entry.start),"1":thaiDate(entry.end)})}`;return <tr key={task.id}><th scope="row" className="gantt-label-cell"><button className="task-title" onClick={()=>onOpenTask(task.id)}>{task.title}</button>{task.parentTaskId&&<small>↳ {tr("งานย่อยของ")}: {data.tasks.find(p=>p.id===task.parentTaskId)?.title}</small>}<small>{workstreamName(data,task.workstream)} · {memberName(data,task.ownerId)}</small><span className={`status-badge status-${task.status.toLowerCase()}`}>{tr(STATUS_LABEL[task.status])}</span><GanttRecordedDates task={task} schedule={data.taskSchedules?.[task.id]}/></th><td className="gantt-track-cell"><div className={`gantt-track ${zoom==='day'?'gantt-daily':''}`} style={{width:trackWidth}}>{todayLeft!==null&&<span aria-hidden="true" className="gantt-today-line" style={{left:todayLeft}}/>}{placement?<button className={`gantt-bar status-${task.status.toLowerCase()} ${entry.milestone?'gantt-milestone':''} ${isOverdue(task)?'gantt-overdue':''} ${placement.clippedStart?'gantt-clipped-start':''} ${placement.clippedEnd?'gantt-clipped-end':''}`} style={{left:placement.left,width:Math.max(entry.milestone?12:4,placement.width)}} title={caption} aria-label={tr("เปิดงาน {0}",{"0":caption})} onClick={()=>onOpenTask(task.id)}>{entry.milestone?'◆':<span>{placement.clippedStart?'‹ ':''}{task.title}{placement.clippedEnd?' ›':''}</span>}</button>:<button className="gantt-outside text-link" onClick={()=>setAnchor(entry.end)}>{tr("ไปยังกำหนดส่ง ")}{thaiDate(entry.end)}</button>}</div></td></tr>;})}</tbody></Fragment>;})}
   </table>
  </div>:<div className="gantt-no-dates"><p>{tr("ยังไม่มีงานที่มีกำหนดส่งสำหรับแสดงบนไทม์ไลน์")}</p></div>}
  {entries.some(e=>e.reason)&&<p className="gantt-note">{tr("◆ งานที่ยังไม่มี Planned Start หรือช่วงแผนไม่ถูกต้อง จะแสดงเป็นจุดกำหนดส่ง")}</p>}
  {unscheduled.length>0&&<div className="gantt-unscheduled"><h3>{tr("ยังไม่ระบุกำหนดส่ง ")}<span className="count-pill">{unscheduled.length}</span></h3><p>{tr("เลือกงานเพื่อดูรายละเอียดและระบุกำหนดส่งตามสิทธิ์ของคุณ")}</p><div>{projectTaskGroups(unscheduled,data).map(group=><section key={group.id||"routine"}><h4 className="project-group-heading">{group.title||tr("งานประจำ — ไม่ผูกโปรเจกต์")}</h4><ul>{group.tasks.map(task=><li key={task.id}><button className="task-title" onClick={()=>onOpenTask(task.id)}>{task.title}</button>{task.parentTaskId&&<small>↳ {tr("งานย่อยของ")}: {data.tasks.find(p=>p.id===task.parentTaskId)?.title}</small>}<small>{workstreamName(data,task.workstream)} · {memberName(data,task.ownerId)}</small><GanttRecordedDates task={task} schedule={data.taskSchedules?.[task.id]}/></li>)}</ul></section>)}</div></div>}
 </section>;
}


