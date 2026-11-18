'use client';
import {useState,type ReactNode} from 'react';
import {useI18n} from '@/lib/i18n/provider';
import type {BauRecurrenceRule,BauDueRule} from '@/domain/bau-recurrence';
import type {BauScheduleDefinition} from '@/domain/bau-model';
import type {BauEditorContext} from '@/domain/bau-view';
import {bauWeekdays,describeBauRule,describeBauDueRule,switchBauRuleKind} from '@/domain/bau-presentation';
import {Field} from './shared';

function BauField({name,label,hint,errors,children}:{name:string;label:string;hint?:string;errors:Record<string,string>;children:ReactNode}){
 return <Field label={label} hint={hint}>{children}{errors[name]&&<small className="bau-field-error" id={'bau-'+name+'-error'}>{errors[name]}</small>}</Field>;
}
const validation=(name:string,label:string,errors:Record<string,string>)=>({name,'aria-label':label,'aria-invalid':errors[name]?true:undefined,'aria-describedby':errors[name]?'bau-'+name+'-error':undefined});

function ListInput({label,values,onChange,hint}:{label:string;values:Array<string|number>;onChange:(values:string[])=>void;hint?:string}){
 const [raw,setRaw]=useState(values.join(', '));
 return <Field label={label} hint={hint}><textarea rows={2} value={raw} onChange={event=>{
  setRaw(event.target.value);onChange(event.target.value.split(/[\n,]/).map(value=>value.trim()).filter(Boolean));
 }}/></Field>;
}
export function BauRuleFields({rule,onChange,errors={}}:{rule:BauRecurrenceRule;onChange:(rule:BauRecurrenceRule)=>void;errors?:Record<string,string>}){
 const {language}=useI18n(),th=language==='th';
 const change=(values:Record<string,unknown>)=>onChange({...rule,...values} as BauRecurrenceRule);
 const kinds:Array<[BauRecurrenceRule['kind'],string]>=[['DAILY',th?'รายวัน':'Daily'],['WEEKLY',th?'รายสัปดาห์':'Weekly'],
  ['MONTHLY_DATE',th?'วันที่ของเดือน':'Monthly dates'],['MONTHLY_WEEKDAY',th?'วันลำดับที่ของเดือน':'Monthly weekday'],
  ['MONTHLY_WORKING',th?'วันทำงานแรก/สุดท้ายของเดือน':'First/last working day'],['YEARLY',th?'รายปี':'Yearly'],['CUSTOM',th?'วันที่กำหนดเอง':'Explicit dates']];
 return <fieldset className="bau-fieldset"><legend>{th?'2. การเกิดซ้ำ':'2. Recurrence'}</legend>
  <div className="bau-form-grid">
   <Field label={th?'ความถี่':'Frequency'}><select value={rule.kind} onChange={event=>onChange(switchBauRuleKind(rule,event.target.value as BauRecurrenceRule['kind']))}>
    {kinds.map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></Field>
   <BauField name="anchor" errors={errors} label={th?'วันเริ่มอ้างอิง':'Anchor date'} hint={th?'ใช้วันตามปฏิทินกรุงเทพฯ':'Nominal date in Asia/Bangkok'}><input type="date" required {...validation('anchor',th?'วันเริ่มอ้างอิง':'Anchor date',errors)} value={rule.anchor} onChange={event=>change({anchor:event.target.value})}/></BauField>
   {rule.kind!=='CUSTOM'&&<BauField name="interval" errors={errors} label={rule.kind==='DAILY'?(th?'ทุกกี่วัน':'Every days'):rule.kind==='WEEKLY'?(th?'ทุกกี่สัปดาห์':'Every weeks'):rule.kind==='YEARLY'?(th?'ทุกกี่ปี':'Every years'):(th?'ทุกกี่เดือน':'Every months')} hint={rule.kind.startsWith('MONTHLY')?(th?'3 = รายไตรมาส, 6 = ครึ่งปี':'3 = quarterly; 6 = half-yearly'):undefined}>
    <input {...validation('interval',th?'จำนวนช่วงที่เว้น':'Repeat interval',errors)} type="number" min={1} step={1} required value={Number.isNaN(rule.interval)?'':rule.interval} onChange={event=>change({interval:event.target.value===''?NaN:Number(event.target.value)})}/>
   </BauField>}
   {rule.kind==='DAILY'&&<label className="bau-check"><input type="checkbox" checked={Boolean(rule.workingOnly)} onChange={event=>change({workingOnly:event.target.checked})}/>{th?'เฉพาะวันทำงานตามปฏิทิน Workspace':'Working days in the workspace calendar only'}</label>}
   {rule.kind==='WEEKLY'&&<fieldset className="bau-weekdays"><legend>{th?'วันในสัปดาห์ (เริ่มสัปดาห์วันจันทร์)':'Weekdays (Monday-based weeks)'}</legend>
    {[1,2,3,4,5,6,0].map(day=><label key={day} className="bau-check"><input type="checkbox" checked={rule.weekdays.includes(day)} onChange={event=>change({weekdays:event.target.checked?[...rule.weekdays,day]:rule.weekdays.filter(value=>value!==day)})}/>{bauWeekdays[th?'th':'en'][day]}</label>)}
   </fieldset>}
   {rule.kind==='MONTHLY_DATE'&&<>
    <Field label={th?'วันที่รายเดือน':'Monthly date mode'}><select value={rule.days[0]==='LAST'?'LAST':'DATES'} onChange={event=>change({days:event.target.value==='LAST'?['LAST']:[1]})}>
     <option value="DATES">{th?'วันที่ระบุ 1–31':'Explicit dates 1–31'}</option><option value="LAST">{th?'วันสุดท้ายของเดือน':'Last calendar day'}</option>
    </select></Field>
    {rule.days[0]!=='LAST'&&<ListInput label={th?'วันที่ของเดือน 1–31':'Month dates 1–31'} values={rule.days} onChange={values=>change({days:values.map(Number)})} hint={th?'เดือนที่ไม่มีวันนั้นจะข้าม ไม่เลื่อนเป็นสิ้นเดือน':'Invalid calendar dates are skipped, never clamped to month end.'}/>}
   </>}
   {rule.kind==='MONTHLY_WEEKDAY'&&<>
    <Field label={th?'วันในสัปดาห์':'Monthly weekday'}><select value={rule.weekday} onChange={event=>change({weekday:Number(event.target.value)})}>{[1,2,3,4,5,6,0].map(day=><option key={day} value={day}>{bauWeekdays[th?'th':'en'][day]}</option>)}</select></Field>
    <Field label={th?'ลำดับ':'Ordinal'}><select value={rule.ordinal} onChange={event=>change({ordinal:event.target.value==='LAST'?'LAST':Number(event.target.value)})}>{[1,2,3,4,5,'LAST'].map(value=><option key={value} value={value}>{value==='LAST'?(th?'สุดท้าย':'Last'):String(value)}</option>)}</select></Field>
   </>}
   {rule.kind==='MONTHLY_WORKING'&&<Field label={th?'วันทำงานของเดือน':'Working day position'}><select value={rule.position} onChange={event=>change({position:event.target.value})}><option value="FIRST">{th?'วันทำงานแรก':'First working day'}</option><option value="LAST">{th?'วันทำงานสุดท้าย':'Last working day'}</option></select></Field>}
   {rule.kind==='YEARLY'&&<>
    <BauField name="month" errors={errors} label={th?'เดือน 1–12':'Month 1–12'}><input {...validation('month',th?'เดือน 1–12':'Month 1–12',errors)} type="number" min={1} max={12} step={1} value={rule.month} onChange={event=>change({month:Number(event.target.value)})}/></BauField>
    <BauField name="day" errors={errors} label={th?'วันที่ 1–31':'Day 1–31'}><input {...validation('day',th?'วันที่ 1–31':'Day 1–31',errors)} type="number" min={1} max={31} step={1} value={rule.day} onChange={event=>change({day:Number(event.target.value)})}/></BauField>
   </>}
   {rule.kind==='CUSTOM'&&<ListInput label={th?'วันที่กำหนดเอง':'Explicit recurrence dates'} values={rule.dates} onChange={dates=>change({dates})} hint="YYYY-MM-DD, YYYY-MM-DD"/>}
   <BauField name="count" errors={errors} label={th?'จำนวนรอบสูงสุด (ไม่บังคับ)':'Maximum occurrence count (optional)'} hint={th?'นับรอบวันที่เดิมที่ถูกต้อง ไม่ใช่วันเริ่มหลังปรับเฉพาะรอบ':'Counts valid nominal occurrences, not moved effective starts.'}><input {...validation('count',th?'จำนวนรอบสูงสุด (ไม่บังคับ)':'Maximum occurrence count (optional)',errors)} type="number" min={1} max={5000} step={1} value={rule.count??''} onChange={event=>change({count:event.target.value===''?undefined:Number(event.target.value)})}/></BauField>
   <BauField name="until" errors={errors} label={th?'ถึงวันที่เดิมรวม (ไม่บังคับ)':'Through original date inclusive (optional)'}><input {...validation('until',th?'ถึงวันที่เดิมรวม (ไม่บังคับ)':'Through original date inclusive (optional)',errors)} type="date" value={rule.until??''} onChange={event=>change({until:event.target.value||undefined})}/></BauField>
   <ListInput label={th?'วันเพิ่มเติม (ไม่บังคับ)':'Additional dates (optional)'} values={rule.extraDates??[]} onChange={extraDates=>change({extraDates})} hint="YYYY-MM-DD, YYYY-MM-DD"/>
   <ListInput label={th?'วันที่ยกเว้น (ไม่บังคับ)':'Excluded dates (optional)'} values={rule.excludeDates??[]} onChange={excludeDates=>change({excludeDates})} hint="YYYY-MM-DD, YYYY-MM-DD"/>
  </div>
  <p className="bau-rule-summary">{describeBauRule(rule,language)}</p>
 </fieldset>;
}
export function BauDueFields({rule,onChange,errors={}}:{rule:BauDueRule;onChange:(rule:BauDueRule)=>void;errors?:Record<string,string>}){
 const {language}=useI18n(),th=language==='th';
 return <div className="bau-form-grid">
  <Field label={th?'กฎวันครบกำหนด':'Due rule'}><select value={rule.kind} onChange={event=>onChange(event.target.value==='PERIOD_END'?{kind:'PERIOD_END',period:'MONTH'}:{kind:event.target.value as 'CALENDAR_DAYS'|'WORKING_DAYS',offset:0})}>
   <option value="CALENDAR_DAYS">{th?'จำนวนวันปฏิทินหลังเริ่ม':'Calendar days after start'}</option><option value="WORKING_DAYS">{th?'จำนวนวันทำงานหลังเริ่ม':'Working days after start'}</option><option value="PERIOD_END">{th?'วันสิ้นรอบ':'Period end'}</option>
  </select></Field>
  {rule.kind==='PERIOD_END'?<Field label={th?'สิ้นรอบใด':'Period ending'}><select value={rule.period} onChange={event=>onChange({...rule,period:event.target.value as 'DAY'|'WEEK'|'MONTH'|'YEAR'})}>
   {(['DAY','WEEK','MONTH','YEAR'] as const).map(period=><option key={period} value={period}>{describeBauDueRule({kind:'PERIOD_END',period},language)}</option>)}
  </select></Field>:<BauField name="dueOffset" errors={errors} label={th?'จำนวนวันหลังเริ่ม':'Days after start'}><input {...validation('dueOffset',th?'จำนวนวันหลังเริ่ม':'Days after start',errors)} type="number" min={0} max={3660} step={1} required value={Number.isNaN(rule.offset)?'':rule.offset} onChange={event=>onChange({...rule,offset:event.target.value===''?NaN:Number(event.target.value)})}/></BauField>}
  <p className="bau-wide muted">{describeBauDueRule(rule,language)}</p>
 </div>;
}
export function BauTemplateFields({definition,context,onChange,future=false,errors={}}:{definition:BauScheduleDefinition;context:BauEditorContext;onChange:(definition:BauScheduleDefinition)=>void;future?:boolean;errors?:Record<string,string>}){
 const {language}=useI18n(),th=language==='th',task=definition.task;
 const changeTask=(change:Partial<typeof task>)=>onChange({...definition,task:{...task,...change}});
 const missing=(id:string,rows:Array<{id:string}>)=>id&&!rows.some(row=>row.id===id);
 const ownerOptions=(id:string)=><><option value="">{th?'เลือกเจ้าของงาน':'Choose an owner'}</option>{missing(id,context.owners)&&<option value={id} disabled>{th?'เจ้าของเดิมไม่พร้อมใช้งาน':'Current owner unavailable'}</option>}{context.owners.map(owner=><option key={owner.id} value={owner.id}>{owner.name}</option>)}</>;
 return <>
  <fieldset className="bau-fieldset"><legend>{th?'1. แม่แบบ Task':'1. Task template'}</legend><div className="bau-form-grid">
   <BauField name="taskTitle" errors={errors} label={th?'ชื่องาน':'Task title'}><input required {...validation('taskTitle',th?'ชื่องาน':'Task title',errors)} maxLength={180} value={task.title} onChange={event=>changeTask({title:event.target.value})}/></BauField>
   <BauField name="workstream" errors={errors} label={th?'Workstream':'Workstream'}><select required {...validation('workstream',th?'Workstream':'Workstream',errors)} value={task.workstream} onChange={event=>changeTask({workstream:event.target.value})}>
    <option value="">{th?'เลือก Workstream':'Choose a workstream'}</option>{missing(task.workstream,context.workstreams)&&<option value={task.workstream} disabled>{th?'Workstream เดิมไม่พร้อมใช้งาน':'Current workstream unavailable'}</option>}{context.workstreams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
   </select></BauField>
   <Field label={th?'รายละเอียด':'Description'}><textarea rows={3} maxLength={4000} value={task.description} onChange={event=>changeTask({description:event.target.value})}/></Field>
   <Field label={th?'โครงการ':'Project'}><select value={task.projectId} onChange={event=>changeTask({projectId:event.target.value})}>
    <option value="">{th?'ไม่ผูกโครงการ':'No project'}</option>{missing(task.projectId,context.projects)&&<option value={task.projectId} disabled>{th?'โครงการเดิมไม่พร้อมใช้งาน':'Current project unavailable'}</option>}{context.projects.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
   </select></Field>
   <Field label={th?'ความสำคัญ':'Priority'}><select value={task.priority} onChange={event=>changeTask({priority:event.target.value as typeof task.priority})}>{(['LOW','NORMAL','HIGH','URGENT'] as const).map(value=><option key={value} value={value}>{th?{LOW:'ต่ำ',NORMAL:'ปกติ',HIGH:'สูง',URGENT:'เร่งด่วน'}[value]:value.toLowerCase()}</option>)}</select></Field>
   <BauField name="estimatedHours" errors={errors} label={th?'ชั่วโมงประมาณการ':'Estimated hours'}><input type="number" min={0.01} {...validation('estimatedHours',th?'ชั่วโมงประมาณการ':'Estimated hours',errors)} max={100000} step="any" required value={Number.isNaN(task.estimatedHours)?'':task.estimatedHours} onChange={event=>changeTask({estimatedHours:event.target.value===''?NaN:Number(event.target.value)})}/></BauField>
  </div></fieldset>
  <BauRuleFields rule={definition.rule} onChange={rule=>onChange({...definition,rule})} errors={errors}/>
  <fieldset className="bau-fieldset"><legend>{th?'3. กำหนดส่งและเจ้าของงาน':'3. Due date and ownership'}</legend>
   <div className="bau-form-grid">
    <BauField name="scheduleOwner" errors={errors} label={th?'เจ้าของตารางงาน':'Schedule owner'} hint={future?(th?'แสดงเจ้าของตารางงานปัจจุบัน':'Current schedule owner'):undefined}><select required {...validation('scheduleOwner',th?'เจ้าของตารางงาน':'Schedule owner',errors)} value={definition.ownerId} disabled={future} onChange={event=>onChange({...definition,ownerId:event.target.value})}>{ownerOptions(definition.ownerId)}</select></BauField>
    <BauField name="taskOwner" errors={errors} label={th?'เจ้าของ Task':'Task owner'}><select required {...validation('taskOwner',th?'เจ้าของ Task':'Task owner',errors)} value={task.ownerId} onChange={event=>changeTask({ownerId:event.target.value})}>{ownerOptions(task.ownerId)}</select></BauField>
    <label className="bau-check"><input type="checkbox" checked={task.requiresReview} onChange={event=>changeTask({requiresReview:event.target.checked})}/>{th?'Task ต้องส่งตรวจตาม workflow เดิม':'Requires review in the existing Task workflow'}</label>
   </div>
   <BauDueFields errors={errors} rule={definition.dueRule} onChange={dueRule=>onChange({...definition,dueRule})}/>
  </fieldset>
 </>;
}
