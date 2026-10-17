'use client';
import {useMemo,useState,type FormEvent} from 'react';
import {ChevronLeft,ChevronRight,Plus,Save,Trash2} from 'lucide-react';
import {EventCalendar,useEventCalendarNavigation} from '@/components/ui/reui-event-calendar';
import {useI18n} from '@/lib/i18n/provider';
import {addWorkingDays,isWorkingDay,shiftCalendarDate,type CalendarData} from '@/domain/work-calendar';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {Field,type ViewProps} from './shared';
import {clientWorkspaceAdmin} from '@/lib/access-client';

const DEFAULT_CALENDAR:CalendarData={version:0,exceptions:[],effectiveFrom:''};
const MONTH_VIEWS:['month']=['month'];
const NO_INTERACTIONS={drag:false,resize:false,selectSlot:false} as const;
const BANGKOK='Asia/Bangkok';

function bangkokDate(date:Date){
 return new Intl.DateTimeFormat('en-CA',{timeZone:BANGKOK,year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
function monthTitle(date:Date,language:'th'|'en'){
 return new Intl.DateTimeFormat(language==='th'?'th-TH':'en-GB',{timeZone:BANGKOK,month:'long',year:'numeric'}).format(date);
}
function weekday(date:string){
 return new Date(date+'T00:00:00Z').getUTCDay();
}

export function WorkCalendar(props:ViewProps){
 const calendar=props.data.calendar??DEFAULT_CALENDAR;
 return <CalendarEditor key={calendar.version} {...props} calendar={calendar}/>;
}

function WorkCalendarMonth({draft,exceptions,language,today,selectedDate,editable,onSelect}:{draft:CalendarData;exceptions:CalendarData['exceptions'];language:'th'|'en';today:string;selectedDate:string;editable:boolean;onSelect:(date:string)=>void}){
 const {date,visibleRange,next,prev,today:goToday}=useEventCalendarNavigation();
 const start=bangkokDate(visibleRange.start),activeMonth=bangkokDate(date).slice(0,7);
 const days=useMemo(()=>Array.from({length:42},(_,index)=>shiftCalendarDate(start,index)),[start]);
 const labels=language==='th'?['จ.','อ.','พ.','พฤ.','ศ.','ส.','อา.']:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
 const t=(th:string,en:string)=>language==='th'?th:en;
 return <div className="reui-work-calendar-month">
  <div className="reui-event-calendar-nav">
   <button type="button" className="icon-button" aria-label={t('เดือนก่อนหน้า','Previous month')} onClick={prev}><ChevronLeft size={17}/></button>
   <button type="button" className="button secondary small-button reui-event-calendar-today" onClick={goToday}>{t('วันนี้','Today')}</button>
   <div className="reui-event-calendar-nav-title" aria-live="polite">{monthTitle(date,language)}</div>
   <button type="button" className="icon-button" aria-label={t('เดือนถัดไป','Next month')} onClick={next}><ChevronRight size={17}/></button>
  </div>
  <div className="reui-event-calendar-grid" role="group" aria-label={t('ตารางปฏิทินรายเดือน','Monthly calendar grid')}>
   {labels.map(label=><div key={label} className="reui-event-calendar-weekday">{label}</div>)}
   {days.map(day=>{
    const exception=exceptions.find(row=>row.date===day),work=isWorkingDay(day,draft),outside=!day.startsWith(activeMonth),selected=selectedDate===day;
    const className=`reui-event-calendar-day${work?'':' is-off'}${outside?' is-outside':''}${selected?' is-selected':''}${day===today?' is-today':''}${exception?' has-exception':''}`;
    const content=<><time className="reui-event-calendar-date" dateTime={day}>{Number(day.slice(8))}</time><span className="reui-event-calendar-state">{exception?.name??(work?t('ทำงาน','Work'):t('หยุด','Off'))}</span></>;
    return editable?<div key={day} className="reui-event-calendar-cell"><button type="button" data-work-calendar-date={day} className={className} aria-label={`${t('เลือก','Select')} ${day}`} aria-pressed={selected} onClick={()=>onSelect(day)}>{content}</button></div>:<div key={day} data-work-calendar-date={day} className={className} aria-label={`${day} · ${exception?.name??(work?t('ทำงาน','Work'):t('หยุด','Off'))}`}>{content}</div>;
   })}
  </div>
 </div>;
}

function CalendarEditor({data,session,busy,mutate,calendar}:ViewProps&{calendar:CalendarData}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const today=bangkokDate(new Date()),currentWeek=bangkokWeekStart(today),pm=clientWorkspaceAdmin(data,session);
 const [exceptions,setExceptions]=useState(calendar.exceptions),[selectedDate,setSelectedDate]=useState(''),[name,setName]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState('');
 const draft={...calendar,exceptions,effectiveFrom:calendar.effectiveFrom||currentWeek};
 const changed=JSON.stringify(exceptions)!==JSON.stringify(calendar.exceptions),selectedException=selectedDate?exceptions.find(row=>row.date===selectedDate):undefined,selectedLocked=!!selectedDate&&selectedDate<currentWeek;
 const affected=data.tasks.filter(task=>task.dueDate>=today&&!['DONE','CANCELLED'].includes(task.status)&&!isWorkingDay(task.dueDate,calendar));

 function selectDate(date:string){
  const exception=exceptions.find(row=>row.date===date);
  setSelectedDate(date);setName(exception?.name??'');setWorking(exception?.working??[0,6].includes(weekday(date)));setError('');
 }
 function add(event:FormEvent){
  event.preventDefault();if(!selectedDate)return;
  if(selectedDate<currentWeek){setError(t('แก้ไขสัปดาห์ที่ผ่านมาไม่ได้','Past weeks cannot be changed.'));return;}
  setExceptions(rows=>[...rows.filter(row=>row.date!==selectedDate),{date:selectedDate,name:name.trim(),working}].sort((a,b)=>a.date.localeCompare(b.date)));setError('');
 }
 function removeSelected(){
  if(!selectedDate)return;
  if(selectedDate<currentWeek){setError(t('แก้ไขสัปดาห์ที่ผ่านมาไม่ได้','Past weeks cannot be changed.'));return;}
  setExceptions(rows=>rows.filter(row=>row.date!==selectedDate));setName('');setWorking([0,6].includes(weekday(selectedDate)));setError('');
 }
 async function save(){try{await mutate({type:'SAVE_WORK_CALENDAR',version:calendar.version,exceptions});setError('');}catch(e){setError(e instanceof Error?e.message:'Save failed');}}
 async function move(task:typeof data.tasks[number]){const next=addWorkingDays(task.dueDate,0,calendar);if(!window.confirm(t(`ยืนยันเลื่อน "${task.title}" จาก ${task.dueDate} เป็น ${next}?`,`Move "${task.title}" from ${task.dueDate} to ${next}?`)))return;try{await mutate({type:'UPDATE_TASK',id:task.id,version:task.version,patch:{dueDate:next}});setError('');}catch(e){setError(e instanceof Error?e.message:'Update failed');}}

 return <section className="panel work-calendar-panel" aria-label={t('ปฏิทินทำงาน','Work calendar')}>
  <div className="panel-heading"><div><h2>{t('ปฏิทินทำงาน','Work calendar')}</h2><p>{t('จันทร์–ศุกร์ 09:00–18:00 · พัก 12:00–13:00 · ทำงาน 8 ชั่วโมง/วัน','Monday–Friday 09:00–18:00 · Lunch 12:00–13:00 · 8 hours/day')}</p></div></div>
  {error&&<div className="error-banner work-calendar-error" role="alert">{error}</div>}
  <div className="work-calendar-content">
   <section className="work-calendar-section work-calendar-preview" aria-labelledby="work-calendar-preview-heading">
    <div className="work-calendar-section-heading"><div><h3 id="work-calendar-preview-heading">{t('ภาพรวมปฏิทิน','Calendar preview')}</h3><p>{t('เลือกวันที่เพื่อเพิ่มหรือแก้ข้อยกเว้น ไม่มีวันหยุดราชการที่เพิ่มอัตโนมัติ','Select a date to add or edit an exception. No official holidays are prefilled.')}</p></div></div>
    <EventCalendar defaultView="month" views={MONTH_VIEWS} defaultDate={new Date()} timeZone={BANGKOK} weekStartsOn={1} fixedWeeks showOutsideDays defaultInteractions={NO_INTERACTIONS} className="pm-event-calendar">
     <WorkCalendarMonth draft={draft} exceptions={exceptions} language={language} today={today} selectedDate={selectedDate} editable={pm} onSelect={selectDate}/>
    </EventCalendar>
    <p className="work-calendar-help">{t('สีพื้นเทา = วันหยุด · ความจุรายสัปดาห์ = ค่าพื้นฐาน ÷ 5 × จำนวนวันทำงาน ส่วนค่าที่กำหนดรายสัปดาห์เป็นชั่วโมงสุทธิ','Gray = nonworking · Weekly capacity = baseline ÷ 5 × working days. Weekly overrides are final net hours.')}</p>
    <p className="work-calendar-meta">{t('มีผลตั้งแต่สัปดาห์','Effective from week')} {calendar.effectiveFrom||currentWeek} · v{calendar.version} · {t('การบันทึกอยู่ในประวัติการเปลี่ยนแปลง','Changes are recorded in activity history')}</p>
   </section>
   {pm&&<section className="work-calendar-section work-calendar-editor" aria-labelledby="work-calendar-editor-heading">
    <div className="work-calendar-section-heading"><div><h3 id="work-calendar-editor-heading">{t('วันหยุดและวันทำงานพิเศษ','Calendar exceptions')}</h3><p>{t('คลิกวันที่ในปฏิทิน แก้รายละเอียด แล้วเพิ่มหรืออัปเดตฉบับร่างก่อนกดบันทึกปฏิทิน','Click a date, edit its details, then add or update the draft before saving the calendar.')}</p></div></div>
    {selectedDate?<><div className="work-calendar-selected"><strong>{t('วันที่ที่เลือก','Selected date')} · {selectedDate}</strong>{selectedLocked&&<span className="work-calendar-lock">{t('สัปดาห์ที่ผ่านมาแก้ไขไม่ได้','Past weeks cannot be changed')}</span>}</div>
     <form className="form-grid work-calendar-form" onSubmit={add}><Field label={t('ชื่อวันหยุด/วันทำงานพิเศษ','Holiday / special workday name')}><input required disabled={selectedLocked} maxLength={160} value={name} onChange={e=>setName(e.target.value)}/></Field><Field label={t('ประเภท','Type')}><select disabled={selectedLocked} value={working?'work':'off'} onChange={e=>setWorking(e.target.value==='work')}><option value="off">{t('วันหยุดเต็มวัน','Full-day holiday')}</option><option value="work">{t('วันทำงานพิเศษ 8 ชั่วโมง','Special workday (8h)')}</option></select></Field><button className="button secondary" disabled={busy||selectedLocked||!name.trim()}><Plus size={16}/>{t('เพิ่ม / อัปเดตข้อยกเว้น','Add / update exception')}</button>{selectedException&&<button type="button" className="button secondary" disabled={busy||selectedLocked} onClick={removeSelected}><Trash2 size={16}/>{t('ลบข้อยกเว้น','Remove exception')}</button>}</form>
    </>:<p className="info-banner">{t('เลือกวันที่ในปฏิทินเพื่อแก้ไขข้อยกเว้น วันธรรมดาจะเริ่มเป็นวันหยุด และวันเสาร์–อาทิตย์จะเริ่มเป็นวันทำงานพิเศษ','Select a date in the calendar to edit an exception. Weekdays default to a holiday; weekends default to a special workday.')}</p>}
    {exceptions.length>0&&<ul className="work-calendar-exceptions">{exceptions.map(row=><li key={row.date}><span><time dateTime={row.date}>{row.date}</time> · {row.name} · {row.working?t('ทำงาน','Working'):t('หยุด','Holiday')}</span><button type="button" className="button secondary small-button" disabled={busy||row.date<currentWeek} onClick={()=>{setSelectedDate(row.date);setName(row.name);setWorking(row.working);setExceptions(rows=>rows.filter(value=>value.date!==row.date));}} aria-label={`${t('ลบ','Remove')} ${row.name} ${row.date}`}>{t('ลบ','Remove')}</button></li>)}</ul>}
    {(data.calendarOverrideCount??0)>0&&<p className="info-banner">{t('มีการกำหนด Capacity รายสัปดาห์แล้ว โปรดทบทวนค่าหลังเปลี่ยนวันหยุด ระบบคงชั่วโมงสุทธิเหล่านั้นไว้','Weekly capacity overrides exist. Review them after changing holidays; their final net hours are preserved.')}</p>}
    <div className="work-calendar-save-row"><button type="button" className="button primary" disabled={busy||(!changed&&calendar.version>0)} onClick={()=>void save()}><Save size={16}/>{t('บันทึกปฏิทิน','Save calendar')}</button></div>
   </section>}
   {affected.length>0&&<section className="work-calendar-section work-calendar-impact" aria-labelledby="work-calendar-impact-heading"><div className="work-calendar-section-heading"><div><h3 id="work-calendar-impact-heading">{t('ตรวจสอบวันครบกำหนดที่ตรงกับวันหยุด','Review due dates on nonworking days')}</h3><p>{t('วันครบกำหนดเดิมไม่เปลี่ยนอัตโนมัติ PM ยืนยันย้ายทีละรายการได้หลังบันทึกปฏิทิน','Existing due dates stay unchanged. After saving the calendar, PM can confirm each move.')}</p></div></div><ul className="work-calendar-impact-list">{affected.map(task=><li key={task.id}><span>{task.title} · {task.dueDate} → {addWorkingDays(task.dueDate,0,calendar)}</span>{pm&&<button className="button secondary small-button" disabled={busy||changed} onClick={()=>void move(task)}>{t('ตรวจสอบและยืนยันย้าย','Review and confirm move')}</button>}</li>)}</ul></section>}
  </div>
 </section>;
}
