'use client';
import Link from 'next/link';
import type {Project,WorkspaceData} from '@/domain/model';
import {projectTracking} from '@/domain/selectors';
import {useI18n} from '@/lib/i18n/provider';
import {Avatar,Empty} from './shared';
import type {WeeklyFte} from './weekly-fte';

const hours=(value:number)=>`${Number.isInteger(value)?value:value.toFixed(1)}h`;

export function WeeklyFteNotice({weekly}:{weekly:WeeklyFte}){
 const {language}=useI18n();
 if(!weekly.error)return null;
 return <div className="warning-banner project-effort-notice" role="alert"><span>{language==='th'?'ยังโหลดชั่วโมง FTE สัปดาห์นี้ไม่สำเร็จ':'Weekly FTE hours could not be loaded'}</span><button className="button secondary small-button" disabled={weekly.loading} onClick={weekly.retry}>{language==='th'?'ลองโหลดชั่วโมงอีกครั้ง':'Retry weekly hours'}</button></div>;
}

export function ProjectTrackingFacts({project,data,weekly}:{project:Project;data:WorkspaceData;weekly:WeeklyFte}){
 const {language,formatDate}=useI18n(),th=language==='th';
 const tracking=projectTracking(project.id,data.tasks),owner=data.members.find(member=>member.id===project.ownerId);
 const memberName=(id:string)=>data.members.find(member=>member.id===id)?.name??(th?'ไม่มีข้อมูลชื่อในขอบเขตนี้':'Name unavailable in this scope');
 const projectQuery=`project=${encodeURIComponent(project.id)}`;
 const available=Array.isArray(weekly.summary?.projectEffort),effort=weekly.summary?.projectEffort?.find(row=>row.projectId===project.id);
 const noEntries=available&&!effort?.planEntryCount&&!effort?.actualEntryCount;
 return <div className="project-tracking-facts">
  <div className="project-tracking-owner"><Avatar small name={owner?.name??'?'}/><div><span>{th?'ผู้รับผิดชอบโปรเจกต์':'Project owner'}</span><strong>{memberName(project.ownerId)}</strong></div></div>
  <div className="project-tracking-dates"><span>{th?'เริ่ม':'Start'}: {formatDate(project.startDate)}</span><span>{th?'เป้าหมายโปรเจกต์':'Project target'}: {formatDate(project.dueDate)}</span></div>
  {tracking.total?<><dl className="project-tracking-counts"><div><dt>{th?'งานเสร็จตามจำนวน':'Completed tasks'}</dt><dd>{tracking.done} / {tracking.total}</dd></div><div><dt>{th?'งานที่ยังเปิด':'Open tasks'}</dt><dd>{tracking.open}</dd></div></dl><div className="progress-track" role="progressbar" aria-label={th?'สัดส่วนงานเสร็จตามจำนวน':'Task completion by count'} aria-valuenow={tracking.progress??0} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${tracking.done} / ${tracking.total}`}><span style={{width:`${tracking.progress??0}%`}}/></div>{!tracking.open&&<p className="muted">{th?'งานที่แสดงเสร็จทั้งหมดแล้ว':'All listed tasks are done'}</p>}</>:<p className="muted">{th?'ยังไม่มีงานที่นำมาคำนวณ':'No active tasks'}</p>}
  <small className="muted">{th?'นับเฉพาะงานที่คุณดูได้ ไม่รวมงานยกเลิก':'Counts use tasks you can view, excluding cancelled work'}</small>
  <div className="project-tracking-signals">
   <Link href={`/tasks?${projectQuery}&queue=overdue`} className={`count-pill ${tracking.overdue?'project-signal-overdue':''}`}>{th?'งานเกินกำหนด':'Overdue tasks'}: {tracking.overdue}</Link>
   <Link href={`/tasks?${projectQuery}&status=BLOCKED`} className={`count-pill ${tracking.blocked?'project-signal-blocked':''}`}>{th?'งานติดปัญหา':'Blocked tasks'}: {tracking.blocked}</Link>
   <Link href={`/tasks?${projectQuery}&status=IN_REVIEW`} className="count-pill">{th?'งานรอตรวจ':'Tasks in review'}: {tracking.review}</Link>
   {!!tracking.unscheduled&&<span className="count-pill">{th?'งานเปิดที่ยังไม่ระบุ Due':'Open tasks without a due date'}: {tracking.unscheduled}</span>}
  </div>
  <div className="project-next-task"><span>{th?'กำหนดส่งงานถัดไป':'Next task deadline'}</span>{tracking.nextTask?<><Link className="text-link" href={`/tasks?task=${encodeURIComponent(tracking.nextTask.id)}`}>{tracking.nextTask.title}</Link><small>{formatDate(tracking.nextTask.dueDate)} · {memberName(tracking.nextTask.ownerId)}</small></>:<small>{th?'ไม่มีงานเปิดที่มีกำหนดส่งตั้งแต่วันนี้เป็นต้นไป':'No open task due today or later'}</small>}</div>
  <div className="project-weekly-effort" role="group" aria-label={th?'ชั่วโมงโปรเจกต์รายสัปดาห์':'Weekly project effort'}><span>{th?'ชั่วโมง FTE สัปดาห์':'FTE hours, week starting'} {weekly.weekStart}</span>{weekly.loading?<p>{th?'กำลังโหลดชั่วโมงรายสัปดาห์…':'Loading weekly hours…'}</p>:!available?<p>{th?'ยังไม่มีข้อมูลชั่วโมงรายสัปดาห์':'Weekly hours unavailable'}</p>:<><dl><div><dt>{th?'ชั่วโมง Plan':'Plan hours'}</dt><dd>{effort?.planEntryCount?hours(effort.plannedHours):(th?'ไม่มีรายการ':'No entries')}</dd></div><div><dt>{th?'ชั่วโมง Actual':'Actual hours'}</dt><dd>{effort?.actualEntryCount?hours(effort.actualHours):(th?'ไม่มีรายการ':'No entries')}</dd></div></dl>{noEntries&&<small>{th?'ไม่มีรายการ Plan หรือ Actual ที่บันทึกในสัปดาห์นี้':'No Plan or Actual entries recorded this week'}</small>}<small className="muted">{th?'รวมชั่วโมงที่บันทึกของงานในโปรเจกต์ตามขอบเขตที่คุณดูได้':'Recorded effort for project tasks within your access scope'}</small></>}</div>
  <Link className="button secondary project-review-entry" href={`/project-review?${projectQuery}&weekStart=${encodeURIComponent(weekly.weekStart)}`}>{th?'ทบทวนรายสัปดาห์':'Weekly review'}</Link>
 </div>;
}

export function ProjectOverview({data,weekly}:{data:WorkspaceData;weekly:WeeklyFte}){
 const {language}=useI18n(),th=language==='th',projects=data.projects.filter(project=>!project.archived);
 return <section className="panel project-overview" aria-label={th?'การติดตามโปรเจกต์':'Project tracking'}><div className="panel-heading"><div><h2>{th?'การติดตามโปรเจกต์':'Project tracking'}</h2><p>{th?'งานที่ยังเปิด จุดที่ต้องติดตาม และชั่วโมงรายสัปดาห์':'Open work, follow-up signals and weekly effort'}</p></div><Link href="/projects" className="text-link">{th?'ดูโปรเจกต์ทั้งหมด':'All projects'}</Link></div><WeeklyFteNotice weekly={weekly}/>{projects.length?<div className="project-overview-grid">{projects.map(project=><article key={project.id} className="project-overview-card"><header><h3>{project.title}</h3><Link href={`/tasks?project=${encodeURIComponent(project.id)}`} className="text-link">{th?'ดูงาน':'View tasks'}</Link></header><ProjectTrackingFacts project={project} data={data} weekly={weekly}/></article>)}</div>:<Empty title={th?'ยังไม่มีโปรเจกต์':'No projects yet'} description={th?'งานประจำยังติดตามได้โดยไม่ต้องสร้างโปรเจกต์':'Routine work can be tracked without a project'}/>}</section>;
}
