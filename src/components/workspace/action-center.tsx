'use client';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {ActionCategory,ActionItem,ActionKind,ActionPage} from '@/domain/action-center';
import {bangkokDate} from '@/domain/selectors';
import {api,getTaskContext,type TaskContext,type WorkspaceBootstrap} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {Empty} from './shared';

type PageGate={phase:'inactive'|'first'|'ready'|'more'|'first-error'|'more-error';next:string|null;failedCursor:string|null};

const ACTION_KIND_LABEL:Record<ActionKind,{th:string;en:string}>={
 TASK_OVERDUE:{th:'งานเกินกำหนด',en:'Overdue task'},
 TASK_BLOCKED:{th:'งานติดปัญหา',en:'Blocked task'},
 TASK_REVIEW:{th:'งานรอตรวจ',en:'Task review'},
 TASK_REWORK:{th:'งานส่งกลับให้แก้ไข',en:'Returned task'},
 DUE_CHANGE_REVIEW:{th:'คำขอเปลี่ยน Due',en:'Due change review'},
 FTE_CAPACITY_REQUEST:{th:'คำขอ Capacity',en:'Capacity request'},
 FTE_PLAN_REQUEST:{th:'คำขอ Plan',en:'Plan request'},
 FTE_OWNER_REVIEW:{th:'การตรวจ FTE ของเจ้าของงาน',en:'FTE owner review'},
 FTE_WEEK_CLOSE:{th:'ปิดสัปดาห์ FTE',en:'FTE week close'},
 GOVERNANCE_DECISION:{th:'การตัดสินใจโครงการ',en:'Governance decision'},
 SIGNUP_REVIEW:{th:'คำขอสมัครสมาชิก',en:'Signup review'},
 PROVISIONING_DEPROVISION_BLOCKED:{th:'การระงับสิทธิ์จาก Provisioning ติดเงื่อนไข',en:'Blocked provisioning deprovision'}
};

const ACTION_REASON:Record<Exclude<ActionKind,'FTE_OWNER_REVIEW'|'PROVISIONING_DEPROVISION_BLOCKED'>,{th:string;en:string}>={
 TASK_OVERDUE:{th:'งานยังไม่เสร็จและเลยกำหนดส่ง',en:'Open task past its due date'},
 TASK_BLOCKED:{th:'สถานะงานปัจจุบันเป็นติดปัญหา',en:'Current task status is Blocked'},
 TASK_REVIEW:{th:'งานถูกส่งตรวจและยังรอผลการตรวจ',en:'Submitted task awaiting review'},
 TASK_REWORK:{th:'การส่งงานล่าสุดถูกส่งกลับให้แก้ไข',en:'Latest delivery was returned for rework'},
 DUE_CHANGE_REVIEW:{th:'คำขอเปลี่ยนกำหนดส่งยังรอการพิจารณา',en:'Due date change request awaiting review'},
 FTE_CAPACITY_REQUEST:{th:'คำขอปรับ Capacity ยังรอการพิจารณา',en:'Capacity adjustment request awaiting review'},
 FTE_PLAN_REQUEST:{th:'คำขอปรับชั่วโมง Plan ยังรอการพิจารณา',en:'Plan hours adjustment request awaiting review'},
 FTE_WEEK_CLOSE:{th:'รายการรายสัปดาห์อยู่ในสถานะพร้อมรอการตรวจจาก PM',en:'Weekly sheet is ready for PM review'},
 GOVERNANCE_DECISION:{th:'ข้อเสนอการตัดสินใจยังไม่ได้บันทึกผล',en:'Proposed decision awaiting an outcome'},
 SIGNUP_REVIEW:{th:'คำขอสมัครสมาชิกยังรอการพิจารณา',en:'Signup request awaiting review'}
};
function actionReason(item:ActionItem,language:'th'|'en'){
 if(item.kind==='FTE_OWNER_REVIEW')return item.summary==='Returned FTE review needs intervention'?(language==='th'?'ผลการตรวจ FTE ถูกส่งกลับและต้องดำเนินการต่อ':'FTE review was returned and needs intervention'):(language==='th'?'รายการ Actual ยังรอการตรวจจากเจ้าของงาน':'Actual effort awaiting task owner review');
 if(item.kind==='PROVISIONING_DEPROVISION_BLOCKED')return language==='th'?item.summary.replace('Deprovision is blocked by ','การระงับสิทธิ์ติดเงื่อนไข: ').replace('Deprovision is blocked','การระงับสิทธิ์ติดเงื่อนไข'):item.summary;
 return ACTION_REASON[item.kind][language];
}

export function ActionCenter({session,actorScope,refreshKey}:{session:SessionInfo;actorScope:WorkspaceBootstrap['actorScope'];refreshKey?:string}){
 const {language,formatDate,formatTime}=useI18n(),params=useSearchParams(),today=bangkokDate();
 const category=(params?.get('category')??'') as ''|ActionCategory;
 const [items,setItems]=useState<ActionItem[]>([]),[counts,setCounts]=useState<ActionPage['counts']|null>(null),[nextCursor,setNextCursor]=useState<string|null>(null),[error,setError]=useState(''),[errorPage,setErrorPage]=useState<'first'|'more'|null>(null),[loading,setLoading]=useState(true);
 const [successScope,setSuccessScope]=useState<{category:string;refreshKey:string|undefined}|null>(null);
 const active=useRef<AbortController|null>(null);
 const pageGate=useRef<PageGate>({phase:'inactive',next:null,failedCursor:null});
 const statusRef=useRef<HTMLParagraphElement>(null),retryNode=useRef<HTMLButtonElement|null>(null),reloadNode=useRef<HTMLButtonElement|null>(null),moreNode=useRef<HTMLButtonElement|null>(null);
 const trackControl=useCallback((node:HTMLButtonElement|null,slot:{current:HTMLButtonElement|null})=>{
  const previous=slot.current;slot.current=node;
  if(node||!previous||document.activeElement!==previous)return;
  let interrupted=false;const cancel=()=>{interrupted=true;};
  document.addEventListener('focusin',cancel,true);window.addEventListener('pointerdown',cancel,true);window.addEventListener('keydown',cancel,true);
  queueMicrotask(()=>{
   document.removeEventListener('focusin',cancel,true);window.removeEventListener('pointerdown',cancel,true);window.removeEventListener('keydown',cancel,true);
   const status=statusRef.current;
   if(!interrupted&&!previous.isConnected&&status?.isConnected&&document.hasFocus()&&(document.activeElement===document.body||document.activeElement===document.documentElement))status.focus();
  });
 },[]);
 const retryRef=useCallback((node:HTMLButtonElement|null)=>trackControl(node,retryNode),[trackControl]);
 const reloadRef=useCallback((node:HTMLButtonElement|null)=>trackControl(node,reloadNode),[trackControl]);
 const moreRef=useCallback((node:HTMLButtonElement|null)=>trackControl(node,moreNode),[trackControl]);
 const allNode=useRef<HTMLButtonElement|null>(null),clearNode=useRef<HTMLButtonElement|null>(null);
 const clearRef=useCallback((node:HTMLButtonElement|null)=>trackControl(node,clearNode),[trackControl]);
 const [context,setContext]=useState<TaskContext|null>(null),[contextError,setContextError]=useState(false),[contextAttempt,setContextAttempt]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();setContext(null);setContextError(false);
  getTaskContext(controller.signal).then(value=>{if(!controller.signal.aborted)setContext(value);}).catch(()=>{if(!controller.signal.aborted)setContextError(true);});
  return()=>controller.abort();
 },[session.actor.id,refreshKey,contextAttempt]);
 const load=useCallback(async(cursor='',append=false)=>{
  const previous=pageGate.current;
  if(append&&(active.current||!cursor||previous.next!==cursor||(previous.phase!=='ready'&&previous.phase!=='more-error')||(previous.phase==='more-error'&&previous.failedCursor!==cursor)))return;
  active.current?.abort();
  const controller=new AbortController();active.current=controller;
  const current=()=>active.current===controller&&!controller.signal.aborted;
  pageGate.current=append?{...previous,phase:'more'}:{phase:'first',next:null,failedCursor:null};
  setLoading(true);setError('');setErrorPage(null);
  if(!append){setItems([]);setCounts(null);setNextCursor(null);setSuccessScope(null);}
  const query=new URLSearchParams({limit:'50'});if(category)query.set('category',category);if(cursor)query.set('cursor',cursor);
  try{
   const value=await api<ActionPage>('/api/actions?'+query,{signal:controller.signal});
   if(!current())return;
   pageGate.current={phase:'ready',next:value.nextCursor,failedCursor:null};
   setItems(old=>append?[...new Map([...old,...value.items].map(item=>[item.id,item])).values()]:value.items);
   setCounts(value.counts);setNextCursor(value.nextCursor);setSuccessScope({category,refreshKey});
  }catch(reason){if(current()){pageGate.current=append?{phase:'more-error',next:previous.next,failedCursor:cursor}:{phase:'first-error',next:null,failedCursor:null};setError(reason instanceof Error&&reason.message.trim()?reason.message:'Could not load actions');setErrorPage(append?'more':'first');}}
  finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setLoading(false);}}
 },[category,refreshKey]);
 useEffect(()=>{void load();return()=>{const controller=active.current;active.current=null;pageGate.current={phase:'inactive',next:null,failedCursor:null};controller?.abort();};},[load,refreshKey]);
 const retry=()=>{const page=pageGate.current;if(active.current)return;if(page.phase==='more-error'&&page.failedCursor)void load(page.failedCursor,true);else if(page.phase==='first-error')void load();};
 const reload=()=>{if(!active.current&&pageGate.current.phase==='more-error')void load();};
 const more=()=>{const page=pageGate.current;if(page.phase==='ready'&&page.next)void load(page.next,true);};
 const choose=(value:string)=>{const url=new URL(window.location.href);if(value)url.searchParams.set('category',value);else url.searchParams.delete('category');window.history.replaceState(null,'',url.pathname+url.search+url.hash);window.dispatchEvent(new PopStateEvent('popstate'));};
 const clearCategory=()=>{if(document.activeElement===clearNode.current)allNode.current?.focus();choose('');};
 const capabilities=new Set(actorScope.capabilities),categories=([['',{th:'ทั้งหมด',en:'All'}],['task',{th:'งาน',en:'Tasks'}],['fte',{th:'FTE',en:'FTE'}],['governance',{th:'การกำกับ',en:'Governance'}],['access',{th:'สิทธิ์',en:'Access'}]] as const).filter(([value])=>value!=='governance'&&value!=='access'||value==='governance'&&capabilities.has('governance.decide')||value==='access'&&(capabilities.has('workspace.admin')||capabilities.has('team.manage')));
 const selectedCount=counts?(category?counts[category]:counts.all):undefined;
 const emptyLoaded=!loading&&!error&&!items.length&&successScope?.category===category&&successScope?.refreshKey===refreshKey;
 const showAllAction=category?<button ref={clearRef} type="button" className="button secondary small-button" onClick={clearCategory}>{language==='th'?'แสดงรายการทั้งหมด':'Show all actions'}</button>:undefined;
 return <section className="action-center" aria-label={language==='th'?'ศูนย์รายการที่ต้องดำเนินการ':'Action Center'}>
  <p className="muted action-center-intro">{language==='th'?'ติดตามงานและพิจารณารายการที่คุณดำเนินการได้ตามสถานะปัจจุบัน เปิดรายการเพื่อดูรายละเอียดต้นทาง':'Follow up work and review items you can act on, based on current records. Open an item for its source details.'}</p>
  <div className="action-center-filters" role="group" aria-label={language==='th'?'ตัวกรองรายการ':'Action filters'}>{categories.map(([value,label])=><button ref={value===''?allNode:undefined} key={value||'all'} className="button secondary small-button" aria-pressed={category===value} onClick={()=>choose(value)}>{label[language]}{counts&&<span className="count-pill">{value?counts[value]:counts.all}</span>}</button>)}</div>
  {error&&<div className="error-banner"><span role="alert">{errorPage==='more'&&(language==='th'?'โหลดรายการเพิ่มเติมไม่สำเร็จ รายการที่โหลดแล้วยังคงแสดงอยู่: ':'Could not load more actions. Previously loaded actions remain visible: ')}{error}</span><button ref={retryRef} className="button secondary small-button" onClick={retry}>{errorPage==='more'?(language==='th'?'ลองโหลดรายการเพิ่มเติมอีกครั้ง':'Retry loading more actions'):(language==='th'?'ลองอีกครั้ง':'Retry')}</button>{errorPage==='more'&&<button ref={reloadRef} className="button secondary small-button" onClick={reload}>{language==='th'?'โหลดรายการใหม่ทั้งหมด':'Reload all actions'}</button>}</div>}
  {contextError&&<div className="warning-banner" role="status"><span>{language==='th'?'ยังโหลดชื่อผู้เกี่ยวข้องและโปรเจกต์ไม่สำเร็จ เปิดรายการต้นทางได้':'Names and projects are unavailable. Source items can still be opened.'}</span><button className="button secondary small-button" onClick={()=>setContextAttempt(value=>value+1)}>{language==='th'?'ลองโหลดชื่ออีกครั้ง':'Retry names'}</button></div>}
  {emptyLoaded&&(selectedCount!==0||nextCursor!==null?<Empty title={language==='th'?'ไม่มีรายการที่ส่งกลับในหน้านี้':'No actions returned on this page'} description={language==='th'?'ข้อมูลรายการไม่สอดคล้องกัน โปรดรีเฟรชแล้วลองอีกครั้ง':'The results are inconsistent. Refresh and try again.'} action={showAllAction}/>:category?<Empty title={language==='th'?'ไม่มีรายการในหมวดนี้':'No actions in this category'} action={showAllAction}/>:<Empty title={language==='th'?'ไม่มีรายการที่ต้องดำเนินการ':'No actions need attention'}/>)}
  <p ref={statusRef} tabIndex={-1} className="muted small" role="status">{loading?(items.length?(language==='th'?'กำลังโหลดรายการเพิ่มเติม…':'Loading more actions…'):(language==='th'?'กำลังโหลดรายการ…':'Loading actions…')):counts?(language==='th'?`แสดง ${items.length} จาก ${category?counts[category]:counts.all} รายการ`:`Showing ${items.length} of ${category?counts[category]:counts.all} actions`):error?(language==='th'?'ไม่ทราบจำนวนรายการ':'Action count unavailable'):''}</p>
  <div className="action-center-list">{items.map(item=>{
   const overdue=Boolean(item.dueDate&&item.dueDate<today),contextLoading=!context&&!contextError;
   const missing=contextLoading?(language==='th'?'กำลังโหลดชื่อ…':'Loading name…'):(language==='th'?'ไม่มีข้อมูลชื่อในขอบเขตนี้':'Name unavailable in this scope');
   const missingProject=contextLoading?(language==='th'?'กำลังโหลดโปรเจกต์…':'Loading project…'):(language==='th'?'ไม่มีข้อมูลโปรเจกต์ในขอบเขตนี้':'Project unavailable in this scope');
   const owner=item.ownerId?context?.members.find(member=>member.id===item.ownerId):undefined,project=item.projectId?context?.projects.find(project=>project.id===item.projectId):undefined;
   return <article className={`panel action-center-item ${overdue?'action-past-due':''}`} key={item.id} data-action-kind={item.kind} data-action-category={item.category}><div className="action-center-content"><div className="action-center-tags"><span className="count-pill">{ACTION_KIND_LABEL[item.kind][language]}</span>{overdue&&<span className="count-pill action-overdue">{language==='th'?'เลยกำหนดที่ระบุ':'Past due date'}</span>}</div><h2>{item.title}</h2><div className="action-reason"><strong>{language==='th'?'เหตุผลที่ต้องติดตาม':'Why this needs attention'}</strong><p>{actionReason(item,language)}</p></div><dl className="action-source-facts">{item.ownerId&&<div><dt>{item.taskId?(language==='th'?'เจ้าของงาน':'Task owner'):item.kind==='FTE_CAPACITY_REQUEST'||item.kind==='FTE_WEEK_CLOSE'?(language==='th'?'สมาชิก':'Member'):(language==='th'?'เจ้าของรายการ':'Record owner')}</dt><dd>{owner?.name??missing}</dd></div>}{item.projectId&&<div><dt>{language==='th'?'โปรเจกต์':'Project'}</dt><dd>{project?.title??missingProject}</dd></div>}{item.dueDate&&<div><dt>{language==='th'?'กำหนดในรายการ':'Source due date'}</dt><dd>{formatDate(item.dueDate)}</dd></div>}{item.createdAt&&<div><dt>{language==='th'?'วันที่รายการต้นทาง':'Source record date'}</dt><dd>{formatTime(item.createdAt)}</dd></div>}</dl></div><Link className="button secondary" href={item.href}>{language==='th'?'เปิดรายการ':'Open'}</Link></article>;
  })}</div>
  {nextCursor&&errorPage!=='more'&&<button ref={moreRef} className="button secondary" aria-disabled={loading} onClick={more}>{language==='th'?'แสดงเพิ่ม':'Show more'}</button>}
 </section>;
}
