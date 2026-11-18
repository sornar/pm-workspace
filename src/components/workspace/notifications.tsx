'use client';
import Link from 'next/link';
import {Bell,Check,LoaderCircle,X} from 'lucide-react';
import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import type {AutomationNotification} from '@/domain/automation-model';
import type {SessionInfo} from '@/domain/model';
import {api} from '@/lib/client';
import {isWorkspaceHref} from '@/lib/workspace-href';
import {useI18n} from '@/lib/i18n/provider';
import type {Mutate} from './shared';
import type {TopbarScope} from './topbar-scope';

interface NotificationPage {items:AutomationNotification[];nextCursor:string|null;unreadCount:number;}
const emptyPage:NotificationPage={items:[],nextCursor:null,unreadCount:0};
type NotificationState={token:string|null;page:NotificationPage;loading:boolean;error:string;revision:number;};
type MarkFailure={attempt:number;token:string|null;message:string|null};
type OlderState={loading:boolean;error:'network'|'cursor'|null;loaded:boolean;paused:boolean};
const emptyOlder:OlderState={loading:false,error:null,loaded:false,paused:false};

function mergeNotifications(existing:AutomationNotification[],incoming:AutomationNotification[]):AutomationNotification[]{
 const result=existing.slice(),seen=new Set(result.map(item=>item.id));
 for(const item of incoming)if(!seen.has(item.id)){seen.add(item.id);result.push(item);}
 return result;
}

export function Notifications({session,mutate,busy,scope}:{session:SessionInfo;mutate:Mutate;busy:boolean;scope:TopbarScope}){
 const {language,formatTime}=useI18n(),[state,setState]=useState<NotificationState>({token:null,page:emptyPage,loading:false,error:'',revision:0}),[open,setOpen]=useState(false),[marking,setMarking]=useState<Set<string>>(()=>new Set()),[markFailures,setMarkFailures]=useState<Map<string,MarkFailure>>(()=>new Map()),[older,setOlder]=useState<OlderState>(emptyOlder);
 const button=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),closeButton=useRef<HTMLButtonElement>(null),statusNode=useRef<HTMLDivElement|null>(null),listNode=useRef<HTMLDivElement|null>(null),unreadId=useId();
 const interactions=useRef(0);
 const restoreFocus=useCallback((target:()=>HTMLElement|null)=>{const atRemoval=interactions.current;queueMicrotask(()=>{const active=document.activeElement,next=target();if(interactions.current===atRemoval&&document.hasFocus()&&(!active||active===document.body||active===document.documentElement)&&next?.isConnected&&panel.current?.contains(next))next.focus();});},[]);
 const statusRef=useCallback((node:HTMLDivElement|null)=>{const previous=statusNode.current;statusNode.current=node;if(!node&&previous?.contains(document.activeElement))restoreFocus(()=>statusNode.current??closeButton.current);},[restoreFocus]);
 const listRef=useCallback((node:HTMLDivElement|null)=>{const previous=listNode.current;listNode.current=node;if(!node&&previous?.contains(document.activeElement))restoreFocus(()=>statusNode.current??closeButton.current);},[restoreFocus]);
 const scopeRef=useRef(scope),sequence=useRef(0),markSequence=useRef(0),latestMark=useRef(new Map<string,number>()),flight=useRef<{token:string;controller:AbortController}|null>(null),markFlight=useRef(new Set<string>());
 const olderSequence=useRef(0),olderFlight=useRef<AbortController|null>(null),olderCursors=useRef(new Set<string>()),olderButtonNode=useRef<HTMLButtonElement|null>(null),olderEndNode=useRef<HTMLDivElement|null>(null),depthGoal=useRef(20),paginationNode=useRef<HTMLDivElement|null>(null),actionErrorNode=useRef<HTMLDivElement|null>(null);
 const paginationRef=useCallback((node:HTMLDivElement|null)=>{const previous=paginationNode.current;paginationNode.current=node;if(!node&&previous?.contains(document.activeElement))restoreFocus(()=>statusNode.current??closeButton.current);},[restoreFocus]);
 const actionErrorRef=useCallback((node:HTMLDivElement|null)=>{const previous=actionErrorNode.current;actionErrorNode.current=node;if(!node&&previous?.contains(document.activeElement))restoreFocus(()=>statusNode.current??closeButton.current);},[restoreFocus]);
 const olderButtonRef=useCallback((node:HTMLButtonElement|null)=>{const previous=olderButtonNode.current;olderButtonNode.current=node;if(!node&&previous===document.activeElement)restoreFocus(()=>olderEndNode.current??statusNode.current??closeButton.current??button.current);},[restoreFocus]);
 useLayoutEffect(()=>{scopeRef.current=scope;},[scope]);
 useEffect(()=>{const record=()=>{interactions.current++;};document.addEventListener('focusin',record,true);document.addEventListener('pointerdown',record,true);document.addEventListener('keydown',record,true);return()=>{document.removeEventListener('focusin',record,true);document.removeEventListener('pointerdown',record,true);document.removeEventListener('keydown',record,true);};},[]);
 const load=useCallback(async(replace=false,firstPage=false)=>{
  const binding=scopeRef.current;if(!binding.ready||!binding.token||!binding.isCurrent())return;
  if(flight.current?.token===binding.token&&!replace)return;
  if(firstPage)depthGoal.current=20;
  olderSequence.current++;olderFlight.current?.abort();olderFlight.current=null;olderCursors.current=new Set();setOlder(emptyOlder);
  flight.current?.controller.abort();const controller=new AbortController(),id=++sequence.current,token=binding.token,goal=depthGoal.current;
  flight.current={token,controller};const current=()=>id===sequence.current&&!controller.signal.aborted&&binding.isCurrent()&&scopeRef.current.token===token;
  setState({token,page:emptyPage,loading:true,error:'',revision:id});
  let accumulated:NotificationPage=emptyPage,requests=0,issue:OlderState['error']=null;
  const consumed=new Set<string>();
  try{
   do{
    const cursor=requests?accumulated.nextCursor:null;
    if(cursor!==null){if(typeof cursor!=='string'||!cursor||consumed.has(cursor)){issue='cursor';break;}consumed.add(cursor);}
    const query=new URLSearchParams({limit:String(requests?Math.min(100,Math.max(1,goal-accumulated.items.length)):Math.min(100,Math.max(20,goal)))});
    if(cursor!==null)query.set('cursor',cursor);
    let next:NotificationPage;
    try{next=await api<NotificationPage>(`/api/notifications?${query.toString()}`,{signal:controller.signal});}
    catch(e){if(!current())return;if(requests){if(cursor!==null)consumed.delete(cursor);issue='network';break;}throw e;}
    if(!current())return;
    requests++;accumulated={items:mergeNotifications(accumulated.items,next.items),nextCursor:next.nextCursor,unreadCount:next.unreadCount};
    if(next.nextCursor!==null&&(typeof next.nextCursor!=='string'||!next.nextCursor||consumed.has(next.nextCursor)||next.items.length===0)){issue='cursor';break;}
   }while(goal>20&&accumulated.items.length<goal&&accumulated.nextCursor!==null&&requests<5);
   if(current()){
    olderCursors.current=consumed;
    setState(previous=>current()?{token,page:accumulated,loading:false,error:'',revision:id}:previous);
    setOlder(previous=>current()?{loading:false,error:issue,loaded:goal>20||consumed.size>0,paused:!issue&&requests===5&&accumulated.items.length<goal&&accumulated.nextCursor!==null}:previous);
   }
  }catch(e){if(current())setState(previous=>current()?{token,page:emptyPage,loading:false,error:e instanceof Error&&e.message.trim()?e.message:'Notifications unavailable',revision:id}:previous);}
  finally{if(flight.current?.controller===controller)flight.current=null;}
 },[]);
 useEffect(()=>{const currentSequence=sequence,currentFlight=flight,currentOlderSequence=olderSequence,currentOlderFlight=olderFlight;if(scope.ready)void load();return()=>{currentSequence.current++;currentFlight.current?.controller.abort();currentFlight.current=null;currentOlderSequence.current++;currentOlderFlight.current?.abort();currentOlderFlight.current=null;};},[load,scope.ready,scope.token,session.actor.id]);
 useEffect(()=>{if(!open)return;const onKey=(event:KeyboardEvent)=>{const active=document.activeElement;if(event.key==='Escape'&&(active===button.current||panel.current?.contains(active))){setOpen(false);button.current?.focus();}};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[open]);
 const ready=scope.ready&&scope.isCurrent(),current=ready&&state.token===scope.token,page=current?state.page:emptyPage;
 const loading=current&&state.loading,error=current?state.error:'';
 const olderError=older.error??(page.nextCursor!==null&&(typeof page.nextCursor!=='string'||page.nextCursor.length===0)?'cursor':null);
 const showUnread=current&&!loading&&!error&&page.unreadCount>0;
 const onlyFailure=markFailures.size===1?[...markFailures.entries()][0]:null;
 const failureDetail=onlyFailure&&onlyFailure[1].token===scope.token&&current&&!loading&&!error&&page.items.some(note=>note.id===onlyFailure[0])?onlyFailure[1].message:null;
 const actionError=ready&&markFailures.size?(failureDetail||(language==='th'?'ยังยืนยันผลการอ่านการแจ้งเตือนบางรายการไม่ได้ โปรดตรวจสอบก่อนลองอีกครั้ง':'Some notifications could not be confirmed. Review them before trying again.')):'';
 async function loadOlder(){
  const binding=scopeRef.current,cursor=page.nextCursor,revision=state.revision;
  if(!current||loading||error||older.loading||olderError==='cursor'||!cursor||!binding.ready||!binding.token||state.token!==binding.token||!binding.isCurrent()||flight.current||olderFlight.current||revision!==sequence.current)return;
  if(olderCursors.current.has(cursor))return;
  const controller=new AbortController(),id=++olderSequence.current,token=binding.token;
  olderFlight.current=controller;
  const isCurrent=()=>id===olderSequence.current&&revision===sequence.current&&!controller.signal.aborted&&binding.isCurrent();
  setOlder(previous=>({...previous,loading:true,error:null}));
  try{
   const query=new URLSearchParams({limit:'20',cursor});
   const next=await api<NotificationPage>(`/api/notifications?${query.toString()}`,{signal:controller.signal});
   if(!isCurrent())return;
   olderCursors.current.add(cursor);
   const invalid=next.nextCursor!==null&&(typeof next.nextCursor!=='string'||!next.nextCursor||olderCursors.current.has(next.nextCursor)||next.items.length===0);
   const items=mergeNotifications(page.items,next.items);depthGoal.current=Math.max(depthGoal.current,items.length);
   setState(previous=>isCurrent()&&previous.token===token&&previous.revision===revision&&previous.page.nextCursor===cursor?{...previous,page:{items:mergeNotifications(previous.page.items,next.items),nextCursor:next.nextCursor,unreadCount:next.unreadCount}}:previous);
   setOlder(previous=>isCurrent()?{loading:false,error:invalid?'cursor':null,loaded:true,paused:false}:previous);
  }catch{
   if(isCurrent())setOlder(previous=>isCurrent()?{...previous,loading:false,error:'network'}:previous);
  }finally{if(olderFlight.current===controller)olderFlight.current=null;}
 }
 async function markRead(note:AutomationNotification){
  const binding=scope;if(!current||!binding.token||!binding.isCurrent()||note.readAt||busy)return;
  const key=JSON.stringify([binding.token,note.id]);if(markFlight.current.has(key))return;
  const attempt=++markSequence.current;latestMark.current.set(note.id,attempt);markFlight.current.add(key);setMarking(previous=>new Set(previous).add(key));
  try{const result=await mutate({type:'MARK_NOTIFICATION_READ',id:note.id,version:note.version},undefined,{scopeGuard:binding.isCurrent});
   if(!result){if(binding.isOwnerCurrent()&&latestMark.current.get(note.id)===attempt)setMarkFailures(previous=>{const next=new Map(previous);next.set(note.id,{attempt,token:binding.isCurrent()?binding.token:null,message:null});return next;});return;}
   if(binding.isOwnerCurrent()){
    if(latestMark.current.get(note.id)===attempt)setMarkFailures(previous=>{const failure=previous.get(note.id);if(!failure||failure.attempt>attempt)return previous;const next=new Map(previous);next.delete(note.id);return next;});
    void load(true);
   }
  }
  catch(e){if(binding.isOwnerCurrent()&&latestMark.current.get(note.id)===attempt){const message=binding.isCurrent()?(e instanceof Error&&e.message.trim()?e.message:'Unable to mark notification read'):null;
   setMarkFailures(previous=>{const failure=previous.get(note.id);if(failure&&failure.attempt>attempt)return previous;const next=new Map(previous);next.set(note.id,{attempt,token:binding.isCurrent()?binding.token:null,message});return next;});}}
  finally{if(latestMark.current.get(note.id)===attempt)latestMark.current.delete(note.id);markFlight.current.delete(key);setMarking(previous=>{if(!previous.has(key))return previous;const next=new Set(previous);next.delete(key);return next;});}
 }
 return <div className="notification-center">
  <button ref={button} className="icon-button notification-trigger" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'} aria-describedby={showUnread?unreadId:undefined} aria-expanded={open} onClick={()=>{setOpen(value=>!value);if(!open)void load();}}>
   <Bell size={18}/>{showUnread&&<span className="notification-badge" aria-hidden="true">{page.unreadCount>99?'99+':page.unreadCount}</span>}
  </button>
  {showUnread&&<span id={unreadId} className="sr-only">{language==='th'?`จำนวนรายการที่ยังไม่อ่านที่รายงานล่าสุด ${page.unreadCount} รายการ`:`Latest reported unread count: ${page.unreadCount}`}</span>}
  {open&&<section ref={panel} className="notification-panel" role="dialog" aria-label={language==='th'?'การแจ้งเตือน':'Notifications'}>
   <div className="notification-panel-head"><div><strong>{language==='th'?'การแจ้งเตือน':'Notifications'}</strong>{current&&!loading&&!error&&<small>{language==='th'?`จำนวนที่ยังไม่อ่านที่รายงานล่าสุด: ${page.unreadCount} รายการ`:`Latest reported unread count: ${page.unreadCount}.`}</small>}</div><button ref={closeButton} className="icon-button" aria-label={language==='th'?'ปิดการแจ้งเตือน':'Close notifications'} onClick={()=>{setOpen(false);button.current?.focus();}}><X size={17}/></button></div>
   {current&&!loading&&!error&&<div className="notification-pagination-message">{language==='th'?'รายการที่โหลดอาจมาจากคำขอต่างเวลากันและอาจเปลี่ยนแปลงได้':'Loaded notifications may come from different requests and can change.'}</div>}
   {!ready&&<div ref={statusRef} tabIndex={-1} className="notification-state" role="status">{scope.refreshing?(language==='th'?'กำลังตรวจสอบสิทธิ์…':'Checking your access…'):(language==='th'?'ยังตรวจสอบสิทธิ์ไม่ได้':'Unable to verify your access.')}{!scope.refreshing&&<button type="button" className="button secondary small-button" onClick={()=>{statusNode.current?.focus();scope.onRetry();}}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}</div>}
   {ready&&(!current||loading)&&<div ref={statusRef} tabIndex={-1} className="notification-state" role="status"><LoaderCircle className="spinning" size={18}/>{language==='th'?'กำลังโหลด…':'Loading…'}</div>}
   {error&&<div ref={statusRef} tabIndex={-1} className="notification-state error-banner" role="alert">{error}<button type="button" className="button secondary small-button" onClick={()=>{statusNode.current?.focus();void load();}}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button></div>}
   {actionError&&<div ref={actionErrorRef} className="notification-state error-banner notification-action-error" role="alert">{actionError}<button type="button" className="button secondary small-button" onClick={()=>void load(true)}>{language==='th'?'รีเฟรชสถานะ':'Refresh status'}</button><button type="button" className="button secondary small-button" onClick={()=>{closeButton.current?.focus();setMarkFailures(new Map());}}>{language==='th'?'ปิดข้อความแจ้งเตือน':'Dismiss notice'}</button></div>}
   {current&&!loading&&!error&&!page.items.length&&<div className="notification-state">{language==='th'?'ยังไม่มีการแจ้งเตือน':'No notifications yet'}</div>}
   {current&&!loading&&!error&&page.items.length>0&&<div ref={listRef} className="notification-list">{page.items.map(note=><article className={`notification-item ${note.readAt?'is-read':'is-unread'}`} key={note.id}>
    <div className="notification-copy">{isWorkspaceHref(note.href)?<Link href={note.href} onClick={event=>{if(!scope.ready||!scope.isCurrent()){event.preventDefault();return;}if((event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)&&panel.current?.contains(document.activeElement))button.current?.focus();setOpen(false);}} onAuxClick={event=>{if(!scope.ready||!scope.isCurrent())event.preventDefault();}}><strong>{note.title}</strong><span>{note.summary}</span></Link>:<div><strong>{note.title}</strong><span>{note.summary}</span></div>}{scope.token!==null&&markFailures.get(note.id)?.token===scope.token&&<small>{language==='th'?'ยังไม่ยืนยันผล':'Not confirmed'}</small>}<small>{formatTime(note.createdAt)}</small></div>
    {!note.readAt&&<button className="button secondary small-button" aria-disabled={busy||marking.has(JSON.stringify([scope.token,note.id]))} onClick={()=>void markRead(note)}><Check size={14}/>{language==='th'?'อ่านแล้ว':'Mark read'}</button>}
   </article>)}</div>}
   {current&&!loading&&!error&&(page.nextCursor!==null||older.loaded||olderError)&&<div ref={paginationRef} className="notification-pagination">
    {olderError&&<div className="notification-pagination-message" role="alert">{olderError==='cursor'?(language==='th'?'รายการก่อนหน้าอาจไม่ครบ กรุณารีเฟรชรายการแจ้งเตือน':'Older notifications may be incomplete. Refresh notifications to continue.'):(language==='th'?'โหลดรายการก่อนหน้าไม่ได้ ลองอีกครั้งหรือรีเฟรชรายการแจ้งเตือน':'Unable to load older notifications. Try again or refresh notifications.')}</div>}
    {older.loading&&<div className="notification-pagination-message" role="status" aria-live="polite">{language==='th'?'กำลังโหลดรายการก่อนหน้า…':'Loading older notifications…'}</div>}
    {older.paused&&!olderError&&<div className="notification-pagination-message" role="status">{language==='th'?'หยุดกู้คืนรายการชั่วคราว กดโหลดรายการก่อนหน้าเพื่อดำเนินการต่อ':'Restoration paused. Load older to continue.'}</div>}
    <div className="notification-pagination-actions">
     {page.nextCursor!==null&&olderError!=='cursor'&&<button ref={olderButtonRef} type="button" className="button secondary small-button" aria-disabled={older.loading} onClick={()=>void loadOlder()}>{olderError==='network'?(language==='th'?'ลองอีกครั้ง':'Retry'):(language==='th'?'โหลดรายการก่อนหน้า':'Load older')}</button>}
     {olderError&&<button type="button" className="button secondary small-button" onClick={()=>void load(true,true)}>{language==='th'?'รีเฟรชการแจ้งเตือน':'Refresh notifications'}</button>}
    </div>
    {older.loaded&&!olderError&&page.nextCursor===null&&<div ref={olderEndNode} tabIndex={-1} className="notification-pagination-message" role="status">{language==='th'?'ไม่มีการแจ้งเตือนก่อนหน้านี้':'No older notifications'}</div>}
   </div>}
  </section>}
 </div>;
}
