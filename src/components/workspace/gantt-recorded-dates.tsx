'use client';
import {useId,useState} from 'react';
import type {Task,TaskScheduleView} from '@/domain/model';
import {isGanttDate} from '@/domain/gantt';
import {useI18n} from '@/lib/i18n/provider';

export function GanttRecordedDates({task,schedule}:{task:Task;schedule?:TaskScheduleView}){
 const [expanded,setExpanded]=useState(false),contentId=useId();
 const {language,formatDate,formatTime}=useI18n(),th=language==='th';
 const t=(thai:string,english:string)=>th?thai:english;
 const missing=t('ไม่ได้บันทึก','Not recorded');
 const date=(value:string)=>!value?missing:isGanttDate(value)?<time dateTime={value}>{formatDate(value)}</time>:t('วันที่ในรายการไม่ถูกต้อง','Invalid recorded date');
 const timestamp=(value:string)=>!value?missing:/(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value))?<time dateTime={value}>{formatTime(value)}</time>:t('เวลาในรายการไม่ถูกต้อง','Invalid recorded timestamp');
 const current=schedule?.taskId===task.id?schedule:undefined,delivery=current?.latestDelivery;
 const source=current?.workStartedSource==='FTE_ACTUAL'?t('รายการ Actual','Actual entry'):current?.workStartedSource==='STATUS_TRANSITION'?t('การเปลี่ยนสถานะ','Status change'):t('ไม่ทราบแหล่งข้อมูล','Source unavailable');
 const deliveryStatus=delivery?.status==='SUBMITTED'?t('ส่งแล้ว','Submitted'):delivery?.status==='RETURNED'?t('ส่งกลับ','Returned'):delivery?.status==='CLOSED'?t('ปิดแล้ว','Closed'):t('ไม่ทราบสถานะ','Unknown status');
 return <details className="gantt-recorded-dates" onToggle={event=>setExpanded(event.currentTarget.open)}>
  <summary role="button" aria-expanded={expanded} aria-controls={contentId} aria-label={t(`วันที่บันทึกของ ${task.title}`,`Recorded dates for ${task.title}`)}>{t('วันที่บันทึก','Recorded dates')}</summary>
  <div id={contentId} className="gantt-date-detail">
   <p className="gantt-date-section">{t('แผนปัจจุบัน','Current plan')}</p>
   <dl><div><dt>{t('วันเริ่มตามแผน','Planned start')}</dt><dd>{date(task.plannedStartDate)}</dd></div><div><dt>{t('วันครบกำหนด','Due date')}</dt><dd>{date(task.dueDate)}</dd></div></dl>
   {!current?<p className="gantt-date-unavailable">{t('ข้อมูลกำหนดการไม่พร้อมใช้งาน','Schedule information unavailable')}</p>:<>
    <dl><div><dt>{t('วันเริ่มงานที่บันทึก','Recorded work start')}</dt><dd>{date(current.workStartedDate)}{current.workStartedDate&&<small> · {source}</small>}</dd></div></dl>
    {!delivery?<p className="gantt-date-unavailable">{t('ยังไม่มีการส่งงานที่บันทึก','No delivery recorded')}</p>:<>
     <p className="gantt-date-section">{t(`การส่งงานล่าสุด #${delivery.sequence} · ${deliveryStatus}`,`Latest delivery #${delivery.sequence} · ${deliveryStatus}`)}</p>
     <p className="gantt-date-timezone">{t('เวลาส่งงานใช้เขตเวลา Asia/Bangkok','Delivery timestamps use Asia/Bangkok')}</p>
     <dl><div><dt>{t('วันทำงานเสร็จ','Work finished')}</dt><dd>{date(delivery.workFinishedDate)}</dd></div><div><dt>{t('เวลาส่ง','Submitted')}</dt><dd>{timestamp(delivery.submittedAt)}</dd></div><div><dt>{t('เวลาส่งกลับ','Returned')}</dt><dd>{timestamp(delivery.returnedAt)}</dd></div><div><dt>{t('เวลาปิด','Closed')}</dt><dd>{timestamp(delivery.closedAt)}</dd></div></dl>
    </>}
   </>}
  </div>
 </details>;
}
