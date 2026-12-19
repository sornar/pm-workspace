'use client';
import Link from 'next/link';
import {Bell,Check,LoaderCircle,X} from 'lucide-react';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {IssueNotification} from '@/domain/issue-model';
import type {AutomationNotification} from '@/domain/automation-model';
import type {SessionInfo} from '@/domain/model';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {Mutate} from './shared';

interface NotificationPage {awaiting?:number;issues?:IssueNotification[];items:AutomationNotification[];nextCursor:string|null;unreadCount:number;}

export function Notifications({session,mutate,busy,onIssueCount}:{onIssueCount?:(value:number)=>void;session:SessionInfo;mutate:Mutate;busy:boolean}){
 const {language,formatTime}=useI18n(),[page,setPage]=useState<NotificationPage>({items:[],nextCursor:null,unreadCount:0}),[open,setOpen]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const button=useRef<HTMLButtonElement>(null);
 const load=useCallback(async()=>{setLoading(true);try{const next=await api<NotificationPage>('/api/notifications?limit=20&issues=1');setPage(next);onIssueCount?.(next.awaiting??0);setError('');}catch(e){setError(e instanceof Error?e.message:'Notifications unavailable');}finally{setLoading(false);}},[onIssueCount]);
 useEffect(()=>{void load();const reload=()=>{if(document.visibilityState==='visible')void load();};
  window.addEventListener('issues-changed',reload);document.addEventListener('visibilitychange',reload);
  return ()=>{window.removeEventListener('issues-changed',reload);document.removeEventListener('visibilitychange',reload);};},[load,session.actor.id]);
 useEffect(()=>{if(!open)return;const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);button.current?.focus();}};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[open]);
 async function markRead(note:AutomationNotification){if(note.readAt||busy)return;await mutate({type:'MARK_NOTIFICATION_READ',id:note.id,version:note.version});await load();}
 const labels:Record<string,string>={ASSIGNED:'ได้รับมอบหมาย',MENTION:'มีคนกล่าวถึงคุณ',COMMENT:'ความคิดเห็นใหม่',IN_PROGRESS:'กำลังดำเนินการ',ACKNOWLEDGED:'รับเรื่องแล้ว',RESOLVED:'แก้ไขแล้ว',CLOSED:'ปิดแล้ว',REOPENED:'เปิดอีกครั้ง',PENDING:'รอดำเนินการ',CANCELLED:'ยกเลิก',REJECTED:'ปฏิเสธ',TRANSFER:'โอนทีม',RELEASE_FIXED:'เผยแพร่รุ่นที่แก้ไขแล้ว',ROLLED_BACK:'ย้อนรุ่นแล้ว',REMINDER_3:'รอยืนยัน 3 วัน',REMINDER_5:'รอยืนยัน 5 วัน',ESCALATION_7:'แจ้ง PM หลังรอ 7 วัน'};
 const describe=(action:string)=>{
  const match=/^SLA_(ACK|RESOLUTION)_(75|90|OVERDUE)$/.exec(action);
  if(!match)return language==='th'?labels[action]??action.replaceAll('_',' '):action.replaceAll('_',' ');
  const target=language==='th'?(match[1]==='ACK'?'รับเรื่อง':'แก้ไข'):(match[1]==='ACK'?'Acknowledgment':'Resolution');
  return target+' · SLA '+(match[2]==='OVERDUE'?(language==='th'?'เกินกำหนด':'overdue'):match[2]+'%');
 };
 async function readIssue(id:string){
  try{await mutate({type:'issue.read',notificationIds:[id]},undefined,{deferRefresh:true});await load();}
  catch{setError(language==='th'?'ยังทำเครื่องหมายว่าอ่านแล้วไม่ได้':'Unable to mark as read.');}
 }
 return <div className="notification-center">
  <button ref={button} className="icon-button notification-trigger" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'} aria-expanded={open} onClick={()=>{setOpen(value=>!value);if(!open)void load();}}>
   <Bell size={18}/>{page.unreadCount>0&&<span className="notification-badge" aria-label={`${page.unreadCount} ${language==='th'?'รายการที่ยังไม่อ่าน':'unread'}`}>{page.unreadCount>99?'99+':page.unreadCount}</span>}
  </button>
  {open&&<section className="notification-panel" role="dialog" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'}>
   <div className="notification-panel-head"><div><strong>{language==='th'?'การแจ้งเตือน':'Notifications'}</strong><small>{language==='th'?`${page.unreadCount} รายการที่ยังไม่อ่าน`:`${page.unreadCount} unread`}</small></div><button className="icon-button" aria-label={language==='th'?'ปิดการแจ้งเตือน':'Close notifications'} onClick={()=>{setOpen(false);button.current?.focus();}}><X size={17}/></button></div>
   {loading&&<div className="notification-state" role="status"><LoaderCircle className="spinning" size={18}/>{language==='th'?'กำลังโหลด…':'Loading…'}</div>}
   {error&&<div className="notification-state error-banner" role="alert">{error}</div>}
   {!loading&&!error&&!page.items.length&&!page.issues?.length&&<div className="notification-state">{language==='th'?'ยังไม่มีการแจ้งเตือน':'No notifications yet'}</div>}
   {!loading&&!error&&(page.items.length>0||!!page.issues?.length)&&<div className="notification-list">
     {page.issues?.map(note=><article className="notification-item is-unread" key={'issue-'+note.id}>
      <div className="notification-copy"><Link href={'/issues?issue='+encodeURIComponent(note.issueId)} onClick={()=>setOpen(false)}><strong>{note.issueId}</strong><span>{describe(note.action)}</span></Link><small>{formatTime(note.at)}</small></div>
      <button className="button secondary small-button" disabled={busy} onClick={()=>void readIssue(note.id)}><Check size={14}/>{language==='th'?'อ่านแล้ว':'Mark read'}</button>
     </article>)}
     {page.items.map(note=><article className={`notification-item ${note.readAt?'is-read':'is-unread'}`} key={note.id}>
    <div className="notification-copy"><Link href={note.href} onClick={()=>setOpen(false)}><strong>{note.title}</strong><span>{note.summary}</span></Link><small>{formatTime(note.createdAt)}</small></div>
    {!note.readAt&&<button className="button secondary small-button" disabled={busy} onClick={()=>void markRead(note)}><Check size={14}/>{language==='th'?'อ่านแล้ว':'Mark read'}</button>}
   </article>)}</div>}
  </section>}
 </div>;
}
