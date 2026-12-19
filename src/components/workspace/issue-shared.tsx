'use client';

import type {CommandResult} from '@/domain/model';
import type {Issue,IssueCommand,IssueView} from '@/domain/issue-model';
import {useI18n} from '@/lib/i18n/provider';
import type {ViewProps} from './shared';

const names:Record<string,string>={
  OPERATION:'งานปฏิบัติการ',BUG:'ข้อผิดพลาด',SUGGESTION:'ข้อเสนอแนะ',FEATURE_REQUEST:'คำขอฟีเจอร์',
  CRITICAL:'วิกฤต',MAJOR:'ร้ายแรง',MODERATE:'ปานกลาง',MINOR:'เล็กน้อย',
  OPEN:'เปิด',ACKNOWLEDGED:'รับเรื่องแล้ว',IN_PROGRESS:'กำลังดำเนินการ',PENDING:'พักรอ',RESOLVED:'แก้ไขแล้ว',
  CLOSED:'ปิดแล้ว',REOPENED:'เปิดอีกครั้ง',REJECTED:'ไม่รับเรื่อง',CANCELLED:'ยกเลิกแล้ว',
  SUBMITTED:'ส่งคำขอแล้ว',UNDER_REVIEW:'กำลังพิจารณา',DEFERRED:'เลื่อนพิจารณา',APPROVED:'อนุมัติแล้ว',
  BACKLOG:'รอพัฒนา',IN_DEVELOPMENT:'กำลังพัฒนา',TESTING:'กำลังทดสอบ',RELEASED:'เผยแพร่แล้ว',
  ASSIGNED_TO:'มอบหมาย',EXTERNAL:'ภายนอก',NOT_STARTED:'ยังไม่เริ่ม',BLOCKED:'ติดปัญหา',IN_REVIEW:'รอตรวจ',DONE:'เสร็จแล้ว',LOW:'ต่ำ',NORMAL:'ปกติ',HIGH:'สูง',URGENT:'เร่งด่วน',SLA_OVERRIDE:'ปรับเวลา SLA',EDIT:'แก้ไขรายละเอียด',
  ASSIGNED:'มอบหมาย',TRIAGE:'คัดแยกงาน',COMMENT:'แสดงความคิดเห็น',MENTION:'กล่าวถึง',REVISE:'แก้ไขความคิดเห็น',
  REDACT:'ปกปิดข้อมูล',RELATE:'เชื่อมโยงงาน',DUPLICATE:'ระบุรายการซ้ำ',TRANSFER:'ขอโอนทีม',ACCEPT:'รับโอน',
  DECLINE:'ไม่รับโอน',ATTACH:'เพิ่มไฟล์แนบ',WATCH:'ติดตาม',UNWATCH:'เลิกติดตาม',RELEASE_FIXED:'แก้ไขในเวอร์ชันที่เผยแพร่',
  ROLLED_BACK:'ย้อนเวอร์ชัน',
};
const statusActions:Record<string,[string,string]>={
  ACKNOWLEDGED:['รับเรื่อง','Acknowledge'],IN_PROGRESS:['เริ่มงาน','Start work'],PENDING:['พักรอ','Put on hold'],
  RESOLVED:['บันทึกวิธีแก้','Resolve'],CLOSED:['ปิดเรื่อง','Close issue'],REOPENED:['เปิดอีกครั้ง','Reopen'],
  REJECTED:['ปฏิเสธ','Reject'],CANCELLED:['ยกเลิกเรื่อง','Cancel issue'],
};

export function useIssueText(){
  const {language,formatTime}=useI18n();
  const t=(th:string,en:string)=>language==='th'?th:en;
  function label(code:string):string{
    if(code.startsWith('FEATURE_')&&code!=='FEATURE_REQUEST')return t('ฟีเจอร์','Feature')+' · '+label(code.slice(8));
    const en=code.replaceAll('_',' ').toLowerCase().replace(/\b\w/g,c=>c.toUpperCase()).replace('Sla','SLA');
    return t(names[code]??en,en);
  }
  function duration(value:number){
    const minutes=Math.max(0,Math.round(value));
    const hours=Math.floor(minutes/60),rest=minutes%60;
    return [hours?hours+t(' ชม.',' h'):'',rest||!hours?rest+t(' นาที',' min'):''].filter(Boolean).join(' ');
  }
  return {t,label,duration,formatTime,action:(key:string)=>statusActions[key]?t(...statusActions[key]):label(key)};
}

export interface IssueContext extends ViewProps {
  view:IssueView;
  error:string;
  run:(cmd:IssueCommand,files?:File[])=>Promise<CommandResult|null>;
  reload:()=>void;
  clearError:()=>void;
  team:(id:string)=>string;
  member:(id:string)=>string;
  open:(id:string)=>void;
}

export interface IssueProps {ctx:IssueContext;issue:Issue}

export function Badge({code}:{code:string}){
  const {label}=useIssueText();
  return <span className="il-badge" data-code={code}>{label(code)}</span>;
}

export function IssueAlert({message}:{message:string}){
  return message?<p className="error-banner" role="alert">{message}</p>:null;
}

export function Reason({required=true}:{required?:boolean}){
  const {t}=useIssueText();
  return <label className="form-field"><span>{t('เหตุผล','Reason')}{required?' *':''}</span>
    <textarea name="reason" required={required} maxLength={500} rows={2}/>
  </label>;
}

export const field=(form:FormData,key:string)=>String(form.get(key)??'').trim();
export const asStrings=(form:FormData,key:string)=>form.getAll(key).map(String);

export function CheckList({name,title,options,selected=[],empty}:{name:string;title:string;options:{id:string;name:string}[];selected?:string[];empty:string}){
  const {t}=useIssueText();
  return <details className="il-options">
    <summary>{title} · {t('เลือกได้หลายรายการ','Select multiple')}</summary>
    <div>{options.length?options.map(option=><label className="check-field" key={option.id}>
      <input name={name} type="checkbox" defaultChecked={selected.includes(option.id)} value={option.id}/>{option.name}
    </label>):<small>{empty}</small>}</div>
  </details>;
}
