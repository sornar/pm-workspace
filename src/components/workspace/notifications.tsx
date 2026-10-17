'use client';
import Link from 'next/link';
import {Bell,Check,LoaderCircle,X} from 'lucide-react';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {AutomationNotification} from '@/domain/automation-model';
import type {SessionInfo} from '@/domain/model';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {Mutate} from './shared';

interface NotificationPage {items:AutomationNotification[];nextCursor:string|null;unreadCount:number;}

export function Notifications({session,mutate,busy}:{session:SessionInfo;mutate:Mutate;busy:boolean}){
 const {language,formatTime}=useI18n(),[page,setPage]=useState<NotificationPage>({items:[],nextCursor:null,unreadCount:0}),[open,setOpen]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const button=useRef<HTMLButtonElement>(null);
 const load=useCallback(async()=>{setLoading(true);try{setPage(await api<NotificationPage>('/api/notifications?limit=20'));setError('');}catch(e){setError(e instanceof Error?e.message:'Notifications unavailable');}finally{setLoading(false);}},[]);
 useEffect(()=>{void load();},[load,session.actor.id]);
 useEffect(()=>{if(!open)return;const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);button.current?.focus();}};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[open]);
 async function markRead(note:AutomationNotification){if(note.readAt||busy)return;await mutate({type:'MARK_NOTIFICATION_READ',id:note.id,version:note.version});await load();}
 return <div className="notification-center">
  <button ref={button} className="icon-button notification-trigger" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'} aria-expanded={open} onClick={()=>{setOpen(value=>!value);if(!open)void load();}}>
   <Bell size={18}/>{page.unreadCount>0&&<span className="notification-badge" aria-label={`${page.unreadCount} ${language==='th'?'รายการที่ยังไม่อ่าน':'unread'}`}>{page.unreadCount>99?'99+':page.unreadCount}</span>}
  </button>
  {open&&<section className="notification-panel" role="dialog" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'}>
   <div className="notification-panel-head"><div><strong>{language==='th'?'การแจ้งเตือน':'Notifications'}</strong><small>{language==='th'?`${page.unreadCount} รายการที่ยังไม่อ่าน`:`${page.unreadCount} unread`}</small></div><button className="icon-button" aria-label={language==='th'?'ปิดการแจ้งเตือน':'Close notifications'} onClick={()=>{setOpen(false);button.current?.focus();}}><X size={17}/></button></div>
   {loading&&<div className="notification-state" role="status"><LoaderCircle className="spinning" size={18}/>{language==='th'?'กำลังโหลด…':'Loading…'}</div>}
   {error&&<div className="notification-state error-banner" role="alert">{error}</div>}
   {!loading&&!error&&!page.items.length&&<div className="notification-state">{language==='th'?'ยังไม่มีการแจ้งเตือน':'No notifications yet'}</div>}
   {!loading&&!error&&page.items.length>0&&<div className="notification-list">{page.items.map(note=><article className={`notification-item ${note.readAt?'is-read':'is-unread'}`} key={note.id}>
    <div className="notification-copy"><Link href={note.href} onClick={()=>setOpen(false)}><strong>{note.title}</strong><span>{note.summary}</span></Link><small>{formatTime(note.createdAt)}</small></div>
    {!note.readAt&&<button className="button secondary small-button" disabled={busy} onClick={()=>void markRead(note)}><Check size={14}/>{language==='th'?'อ่านแล้ว':'Mark read'}</button>}
   </article>)}</div>}
  </section>}
 </div>;
}
