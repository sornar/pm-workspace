'use client';
import {Outcomes} from './outcomes';
import AccountMenu,{type ThemePreference} from '@/components/ui/account-menu';
import {recoveryKey,keepWorkspacePending} from '@/lib/request-recovery';
import {loadPending,savePending,removePending} from '@/lib/private-recovery';
import {IssueLog} from './issues';
import {ChangeLog,WhatsNew,useNewRelease} from './change-log';
import {Kpi,clearKpiSessions} from './kpi';
import {KpiPeriods,KpiSectionNav} from './kpi-periods';
import {KpiPeriodPendingRecovery} from './kpi-period-pending-recovery';
import {kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {ActivityLog} from './activity-log';
import {Governance} from './governance';
import {ProjectReview} from './project-review';
import {LanguageToggle,useI18n} from '@/lib/i18n/provider';
import {useState,useEffect,useCallback,useRef} from 'react';import Link from 'next/link';import {usePathname,useSearchParams} from 'next/navigation';
import {ClipboardList,BookOpen,Gauge,Clock3,History,LayoutDashboard,ListTodo,UsersRound,FolderKanban,ShieldCheck,ClipboardCheck,Waypoints,Settings2,LogOut,RefreshCw,Plus,Moon,Sun,ChevronRight,CheckCircle2,AlertCircle,Search} from 'lucide-react';
import {Sidebar,SidebarBody,SidebarLink} from '@/components/ui/sidebar';
import type {WorkspaceData,SessionInfo,Command,CommandResult,Envelope} from '@/domain/model';
import type {OverviewPage} from '@/domain/overview-view';
import type {TaskDetailPage as ScopedTaskDetailPage} from '@/domain/task-detail-view';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {canRetainWorkspaceReads,type WorkspaceReadScope} from '@/domain/workspace-bootstrap';
import {api,ApiError,getBootstrap,getOverview,getTaskContext,getTaskDetail,getWorkspace,sendCommand,type WorkspaceBootstrap} from '@/lib/client';
import {Login} from './login';import {Dashboard} from './dashboard';import {ActionCenter} from './action-center';import {Portfolio} from './portfolio';import {GlobalSearch} from './global-search';import {Notifications} from './notifications';import {TaskList} from './task-list';import {RecurringBau,TaskSectionNav} from './recurring-bau';import {TaskEditor} from './task-editor';import {TaskDetail} from './task-detail';import {Projects} from './projects';import {FteWorkspace} from './fte';import {Reviews} from './reviews';import {Settings} from './settings';import {Avatar,Empty,type ViewProps} from './shared';
const PAGES:Record<string,{title:string;subtitle:string;label:string}>={
 '/issues':{title:'Issue Log',subtitle:'',label:'ISSUE LOG'},
 '/changelog':{title:'Change Log',subtitle:'',label:'CHANGE LOG'},
 '/':{title:'ภาพรวมการทำงาน',subtitle:'ทุกกลุ่มงาน ทุกความคืบหน้า ในพื้นที่เดียวกัน',label:'TEAM OVERVIEW'},
 '/mine':{title:'งานของฉัน',subtitle:'สิ่งที่คุณรับผิดชอบและต้องติดตามต่อ',label:'MY TASKS'},
 '/actions':{title:'รายการที่ต้องดำเนินการ',subtitle:'รวมงาน คำขอ และการตัดสินใจที่ต้องจัดการต่อ',label:'ACTION CENTER'},
 '/tasks':{title:'งานทั้งหมดของทีม',subtitle:'งานประจำและงานโปรเจกต์ ครบทุกกลุ่มงาน',label:'TEAM TASKS'},
 '/tasks/recurring':{title:'งานประจำตามรอบ',subtitle:'ดูตัวอย่างและสร้าง Task โดยกด Confirm เท่านั้น',label:'RECURRING BAU'},
 '/outcomes':{title:'ภาพรวมผลลัพธ์',subtitle:'เชื่อม KPI กับโปรเจกต์และงานที่สนับสนุนผลลัพธ์',label:'CONNECTED OUTCOMES'},
 '/portfolio':{title:'Portfolio ข้ามทีม',subtitle:'เปรียบเทียบผลลัพธ์ งาน FTE และรายการที่ต้องติดตามตามขอบเขตทีม',label:'CROSS-TEAM PORTFOLIO'},
 '/projects':{title:'โปรเจกต์',subtitle:'รวมงานที่เกี่ยวข้องและติดตามความคืบหน้าร่วมกัน',label:'PROJECTS'},
 '/project-review':{title:'ทบทวนโปรเจกต์รายสัปดาห์',subtitle:'ข้อมูลล่าสุดและชั่วโมง FTE ของสัปดาห์ที่เลือก',label:'PROJECT REVIEW'},
 '/fte':{title:'FTE',subtitle:'วางแผนและติดตาม Actual เทียบ Capacity รายสัปดาห์',label:'FTE'},
 '/reviews':{title:'งานรอการตรวจ',subtitle:'ตรวจสอบผลลัพธ์ก่อนอนุมัติปิดงาน',label:'REVIEWS'},
 '/governance':{title:'ความเสี่ยงและการตัดสินใจ',subtitle:'ติดตามความเสี่ยงและบันทึกเหตุผลการตัดสินใจ',label:'GOVERNANCE'},
 '/kpi':{title:'KPI',subtitle:'ติดตามเป้าหมายและผลการดำเนินงานของทีม',label:'KPI MANAGEMENT'},
 '/kpi/periods':{title:'KPI',subtitle:'ติดตามเป้าหมายและผลการดำเนินงานของทีม',label:'KPI PERIODS'},
 '/activity':{title:'ประวัติกิจกรรม',subtitle:'ติดตามผู้ดำเนินการและการเปลี่ยนแปลงในพื้นที่ทำงาน',label:'ACTIVITY LOG'},
 '/settings':{title:'ตั้งค่าพื้นที่ทำงาน',subtitle:'สมาชิก สิทธิ์ และข้อมูลการใช้งาน',label:'WORKSPACE SETTINGS'}
};
const NAV=[{href:'/',label:'ภาพรวม',icon:LayoutDashboard},{href:'/actions',label:'รายการที่ต้องทำ',icon:ShieldCheck},{href:'/mine',label:'งานของฉัน',icon:ListTodo},{href:'/tasks',label:'งานของทีม',icon:UsersRound},{href:'/projects',label:'โปรเจกต์',icon:FolderKanban},{href:'/outcomes',label:'ผลลัพธ์',icon:Waypoints},{href:'/portfolio',label:'Portfolio ข้ามทีม',icon:Waypoints},{href:'/fte',label:'FTE',icon:Clock3},{href:'/reviews',label:'รอการตรวจ',icon:ClipboardCheck},{href:'/governance',label:'การกำกับโปรเจกต์',icon:Waypoints},{href:'/kpi',label:'KPI',icon:Gauge},{href:'/activity',label:'ประวัติกิจกรรม',icon:History},{href:'/issues',label:'Issue Log',icon:ClipboardList},{href:'/changelog',label:'Change Log',icon:BookOpen},{href:'/settings',label:'ตั้งค่า',icon:Settings2}];
function Navigation({session,path,onLogout,actorScope,issueCount}:{issueCount:number;session:SessionInfo;path:string;onLogout:()=>void;actorScope:WorkspaceBootstrap['actorScope']}){
 const {tr,language}=useI18n();
 const hasNew=useNewRelease(session);
 const teamPm=actorScope.workspaceRole!=='WORKSPACE_ADMIN'&&actorScope.teamRoles.some(row=>row.role==='TEAM_PM'),manager=actorScope.workspaceRole==='WORKSPACE_ADMIN'||teamPm,roleLabel=actorScope.workspaceRole==='WORKSPACE_ADMIN'?'Workspace Admin':teamPm?'Team PM':'Team Member';

 return <><div className="sidebar-upper"><Link href="/" className="brand-full sidebar-brand" aria-label="PM Workspace"><span className="brand-mark"/><span className="sidebar-reveal"><span className="scd-sidebar-title">PM Workspace<small>SUPPLY CHAIN DEVELOPMENT</small></span></span></Link><div className="sidebar-caption sidebar-reveal">TEAM WORKSPACE</div><nav aria-label={tr("หน้าของพื้นที่ทำงาน")} className="sidebar-nav">{[{title:language==='th'?'งานของฉัน':'My work',paths:['/','/actions','/mine']},{title:language==='th'?'งานของทีม':'Team delivery',paths:['/tasks','/issues','/projects','/outcomes','/portfolio','/fte','/kpi']},{title:language==='th'?'การจัดการ':'Management',paths:['/reviews','/governance','/activity','/changelog','/settings']}].map(group=><div className="nav-section" role="group" aria-label={group.title} key={group.title}><span className="nav-section-label sidebar-reveal">{group.title}</span>{group.paths.map(href=>{const item=NAV.find(n=>n.href===href)!;const Icon=item.icon;return <SidebarLink key={href} link={{href,label:tr(item.label),badge:href==='/issues'&&issueCount?String(issueCount):href==='/changelog'&&hasNew?'NEW':undefined,icon:<Icon size={20} strokeWidth={1.8}/>}} aria-current={path===href||(href==='/kpi'&&path==='/kpi/periods'||href==='/tasks'&&path==='/tasks/recurring')?'page':undefined}/>;})}</div>)}</nav><div className="sidebar-help sidebar-reveal"><details><summary>{language==='th'?'เริ่มใช้งาน':'Getting started'}</summary><p>{manager?(language==='th'?'ดูงานที่ต้องติดตามในภาพรวม ตรวจงานที่ส่งมา และจัดการสมาชิกในการตั้งค่า':'Start with follow-up work on Overview, review submitted work, and manage members in Settings.'):(language==='th'?'เปิดงานของฉันเพื่ออัปเดตความคืบหน้า ส่งตรวจเมื่อพร้อม และดูงานร่วมกันในงานของทีม':'Open My tasks to update progress, submit for review when ready, and find shared work in Team tasks.')}</p><Link className="text-link" href={manager?'/reviews':'/mine'}>{manager?tr('รอการตรวจ'):tr('งานของฉัน')}</Link></details></div></div><div className="sidebar-footer"><div className="sidebar-identity"><Avatar name={session.actor.name}/><div className="sidebar-reveal"><strong>{session.actor.name}</strong><small>{roleLabel}</small></div></div><button className="sidebar-item logout-button" title={tr("ออกจากระบบ")} onClick={onLogout}><LogOut size={19}/><span className="sidebar-reveal">{tr("ออกจากระบบ")}</span></button></div></>;
}
function workspaceReadScope(shell:WorkspaceBootstrap):WorkspaceReadScope{
 const key=recoveryKey(shell.session.workspaceId??shell.session.mode,shell.session.actor.id);
 return {
  identity:JSON.stringify([key,shell.session.mode,shell.session.actor.role,shell.actorScope,shell.teams.map(t=>t.id)]),
  workstreamTeams:new Map(shell.workstreams.map(w=>[w.id,w.teamId]))
 };
}

export function WorkspaceApp(){
 const {tr,language,languageReady,formatTime:thaiTimestamp}=useI18n();

 const [issueCount,setIssueCount]=useState(0);
 const path=usePathname()||'/',params=useSearchParams();const [bootstrap,setBootstrap]=useState<WorkspaceBootstrap|null>(null),[data,setData]=useState<WorkspaceData|null>(null),[overviewRead,setOverview]=useState<{page:OverviewPage;taskId?:string}|null>(null),[scopedTaskDetail,setScopedTaskDetail]=useState<ScopedTaskDetailPage|null>(null),[session,setSession]=useState<SessionInfo|null>(null),[booting,setBooting]=useState(true),[refreshing,setRefreshing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[toast,setToast]=useState(''),[lastSync,setLastSync]=useState(''),[open,setOpen]=useState(false),[dark,setDark]=useState(false),[selected,setSelected]=useState<string|null>(null),[editor,setEditor]=useState<string|null>(null),[uncertain,setUncertain]=useState(false),[searchOpen,setSearchOpen]=useState(false);
 const overview=overviewRead?.page;
 const directTaskId=params?.get('task')??'';
 const directTaskRequired=!!directTaskId&&(path==='/'||path==='/tasks'||path==='/mine'||path==='/reviews');
 const taskView=params?.get('view')??'table',narrowTaskTable=path==='/tasks'&&taskView==='table'&&!params?.get('task')&&!selected&&(!editor||editor==='new'),overviewRequired=path==='/',aggregateRequired=!['/','/actions','/portfolio','/project-review','/kpi/periods','/tasks/recurring'].includes(path)&&!narrowTaskTable&&!directTaskRequired,dataRequired=aggregateRequired||narrowTaskTable;
 const [quarantined,setQuarantined]=useState(false);
 const [unsupported,setUnsupported]=useState(false);const syncedAt=useRef(0);
 const [openingTaskForm,setOpeningTaskForm]=useState(false);
 const [createdTask,setCreatedTask]=useState<{id:string;scope:string}|null>(null);
 const [taskFormIssue,setTaskFormIssue]=useState<{message:string;scope:string}|null>(null);
 const taskFormRead=useRef<AbortController|null>(null);
 useEffect(()=>{setUnsupported(!navigator.locks);},[]);
 const [themePreference,setThemePreference]=useState<ThemePreference>('system');
 const pending=useRef<Envelope|null>(null),flight=useRef(false),generation=useRef(0),controller=useRef<AbortController|null>(null),editorRef=useRef<string|null>(null);
 const journalOwner=useRef<string|null>(null);
 const readScope=useRef<WorkspaceReadScope|null>(null);
 useEffect(()=>{editorRef.current=editor;},[editor]);
 useEffect(()=>{const preferred=localStorage.getItem('pm-theme');if(preferred==='dark'||preferred==='light')setThemePreference(preferred);},[]);
 useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const apply=()=>{const d=themePreference==='dark'||(themePreference==='system'&&media.matches);setDark(d);document.documentElement.classList.toggle('dark',d);};apply();media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply);},[themePreference]);
 const [reviewTableRead,setReviewTableRead]=useState<number|null>(null);
 const refresh=useCallback(async(fromReview=false)=>{const overviewWeek=bangkokWeekStart(new Date());
  const id=++generation.current;controller.current?.abort();const abort=new AbortController();controller.current=abort;setRefreshing(true);
  let overviewLoaded=false;
  try{const shell=await getBootstrap(abort.signal);if(id!==generation.current)return;const key=recoveryKey(shell.session.workspaceId??shell.session.mode,shell.session.actor.id);journalOwner.current=key;let recovered:Envelope|null=null,blocked=false;
   // A new bootstrap may narrow access while its overview or detail read is
   // still pending. Never pair the new identity with the previous read models.
   const scope=workspaceReadScope(shell);
   if(readScope.current!==null&&!canRetainWorkspaceReads(readScope.current,scope)){
    setOverview(null);setScopedTaskDetail(null);setData(null);setReviewTableRead(null);
    setSelected(null);setEditor(null);setSearchOpen(false);setIssueCount(0);
    taskFormRead.current?.abort();setTaskFormIssue(null);setCreatedTask(null);
   }
   readScope.current=scope;
   try{recovered=await loadPending(localStorage,key,shell.session.csrf);}catch{blocked=true;}
   if(id!==generation.current)return;setQuarantined(blocked);pending.current=recovered;setUncertain(!!recovered);setBootstrap(shell);setSession(shell.session);
   if(aggregateRequired){const result=await getWorkspace(abort.signal);if(id!==generation.current)return;setData(result.data);
   }else if(narrowTaskTable){
    // Start the table query only after bootstrap. Keep the same read when context arrives.
    if(fromReview===true){setData(null);setReviewTableRead(id);}
    const context=await getTaskContext(abort.signal);
    if(id!==generation.current)return;
    setData({...(context.access?{access:context.access}:{}),governance:[],teams:shell.teams,workstreams:shell.workstreams,members:context.members,projects:context.projects,tasks:[],links:[],updates:[],activity:[]});}else if(!(overviewRequired&&editorRef.current))setData(null);
   if(overviewRequired){
    const scopedOverview=await getOverview({weekStart:overviewWeek},abort.signal);
    if(id!==generation.current)return;
    // Associate focus restoration with the requested task, even when the
    // drawer cannot open. On dismissal the next overview replaces both.
    setOverview({page:scopedOverview,taskId:directTaskId||undefined});overviewLoaded=true;
   }else setOverview(null);
   if(directTaskRequired){try{const detail=await getTaskDetail(directTaskId,abort.signal);if(id!==generation.current)return;setScopedTaskDetail(detail);setSelected(detail.task.id);}catch(detailError){if(abort.signal.aborted)return;if(detailError instanceof ApiError&&detailError.status===404){setScopedTaskDetail(null);setSelected(null);}else throw detailError;}}else setScopedTaskDetail(null);
   if(fromReview!==true)setReviewTableRead(null);
   setLastSync(new Date().toISOString());syncedAt.current=Date.now();setError('');}
  catch(e){
   if(abort.signal.aborted||id!==generation.current)return;
   setReviewTableRead(null);
   // Keep a fresh overview if only the linked detail failed. Never reuse
   // an earlier overview after a failed bootstrap, scope change or denial.
   if(overviewRequired&&!overviewLoaded)setOverview(null);
   if(directTaskRequired)setScopedTaskDetail(null);
   if(e instanceof ApiError&&(e.status===401||e.status===403)){
    journalOwner.current=null;taskFormRead.current?.abort();setTaskFormIssue(null);setCreatedTask(null);
    clearKpiSessions();setBootstrap(null);setData(null);setOverview(null);setScopedTaskDetail(null);setSession(null);setError(e.status===403?e.message:'');
   }else setError(e instanceof Error?e.message:tr("โหลดข้อมูลไม่สำเร็จ"));
  }
  finally{if(id===generation.current){setBooting(false);setRefreshing(false);}}
 },[aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired,directTaskId,tr]);
 // A filtered, empty 200 does not confirm access to the previously loaded page.
 // Reuse refresh's scope rules before revealing a new view of retained work.
 const verifyReadScope=useCallback(async(signal:AbortSignal)=>{
  const previous=readScope.current;
  try{
   const next=await getBootstrap(signal);
   if(signal.aborted)return false;
   if(previous&&canRetainWorkspaceReads(previous,workspaceReadScope(next)))return true;
  }catch(error){
   if(signal.aborted||!(error instanceof ApiError)||![401,403].includes(error.status))throw error;
  }
  setOverview(null);
  void refresh();
  return false;
 },[refresh]);
 const routeReadState=useRef<{path:string;mode:string;language:string}|null>(null);
 useEffect(()=>{
  // Restore the saved locale before the first bootstrap so hydration cannot cancel it.
  if(!languageReady)return;
  const mode=aggregateRequired?'aggregate':narrowTaskTable?'context':'none';
  const previous=routeReadState.current;routeReadState.current={path,mode,language};
  const sharedNavigation=previous&&previous.path!==path&&previous.mode===mode&&previous.language===language;
  // Preserve fresh shared data on navigation; explicit Refresh and mutations always re-read.
  if(sharedNavigation&&!overviewRequired&&!directTaskRequired&&syncedAt.current&&Date.now()-syncedAt.current<60_000){
   generation.current++;controller.current?.abort();setRefreshing(false);setOverview(null);setScopedTaskDetail(null);return;
  }
  void refresh(previous?.path==='/project-review'&&narrowTaskTable);
 },[path,refresh,language,languageReady,aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired]);
 useEffect(()=>{
  if(path!=='/tasks')setReviewTableRead(null);
  setSelected(null);setEditor(null);setCreatedTask(null);setTaskFormIssue(null);
  return()=>taskFormRead.current?.abort();
 },[path]);
 const loadAggregate=useCallback(async(signal?:AbortSignal)=>{
  const id=generation.current,actorId=session?.actor.id,workspaceId=session?.workspaceId??session?.mode;
  const result=await getWorkspace(signal);
  signal?.throwIfAborted();
  // Callers must not prepare or persist an import from an obsolete read either.
  if(id!==generation.current||result.session.actor.id!==actorId||(result.session.workspaceId??result.session.mode)!==workspaceId){
   throw new Error(language==='th'?'ข้อมูลพื้นที่ทำงานเปลี่ยนระหว่างโหลดไฟล์ กรุณาเลือกไฟล์อีกครั้ง':'Workspace changed while loading import data. Select the file again.');
  }
  setData(result.data);setSession(result.session);return result.data;
 },[session?.actor.id,session?.mode,session?.workspaceId,language]);
 async function openNewTask(){
  if(!session||taskFormRead.current)return;
  const request=new AbortController(),requestGeneration=generation.current;
  const scope=recoveryKey(session.workspaceId??session.mode,session.actor.id);
  taskFormRead.current=request;
  setOpeningTaskForm(true);
  setTaskFormIssue(null);
  try{
   await loadAggregate(request.signal);
   request.signal.throwIfAborted();
   if(requestGeneration!==generation.current)throw Error('Task form read superseded');
   setCreatedTask(null);
   setEditor('new');
  }catch(error){
   if(!request.signal.aborted){
    const message=requestGeneration===generation.current&&error instanceof ApiError
     ?error.message
     :language==='th'?'เปิดฟอร์มสร้างงานไม่สำเร็จ กรุณาลองอีกครั้ง':'Could not open the task form. Try again.';
    setTaskFormIssue({scope,message});
   }
  }finally{
   taskFormRead.current=null;
   setOpeningTaskForm(false);
  }
 }
 useEffect(()=>{if(directTaskRequired)setSelected(scopedTaskDetail?.task.id===directTaskId?directTaskId:null);},[directTaskId,directTaskRequired,scopedTaskDetail]);
 useEffect(()=>{const check=()=>{if(document.visibilityState==='visible'&&Date.now()-syncedAt.current>60_000)void refresh();};window.addEventListener('focus',check);window.addEventListener('online',check);return()=>{window.removeEventListener('focus',check);window.removeEventListener('online',check);};},[refresh]);
 useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),5000);return()=>clearTimeout(timer);},[toast]);
 useEffect(()=>{if(!session)return;const keydown=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setSearchOpen(true);}};window.addEventListener('keydown',keydown);return()=>window.removeEventListener('keydown',keydown);},[session]);
 async function mutate(command:Command,requestId?:string,options?:{deferRefresh?:boolean;integrationSecret?:string;scimToken?:string}):Promise<CommandResult>{
  if(!session)throw Error(tr("กรุณาเข้าสู่ระบบ"));
  if(quarantined)throw Error('Pending request unavailable. Refresh before saving.');
  if(!navigator.locks)throw Error('This browser cannot safely coordinate pending requests. Use a browser with Web Locks support.');
  const key=recoveryKey(session.workspaceId??session.mode,session.actor.id);
  return navigator.locks.request(key,async()=>{if(journalOwner.current!==key)throw Error(tr("กรุณาเข้าสู่ระบบ"));pending.current=await loadPending(localStorage,key,session.csrf);return mutateLocked(command,key,requestId,options);});
 }
 async function mutateLocked(command:Command,key:string,requestId?:string,options?:{deferRefresh?:boolean;integrationSecret?:string;scimToken?:string}):Promise<CommandResult>{
  if(!session)throw Error(tr("กรุณาเข้าสู่ระบบ"));if(flight.current)throw Error(tr("มีคำขอกำลังบันทึกอยู่"));
  if(requestId&&pending.current&&pending.current.requestId!==requestId)throw Error('Resolve the pending request before resuming this import.');
  if(pending.current&&JSON.stringify(pending.current.command)!==JSON.stringify(command))throw Error(tr("คำขอก่อนหน้ายังไม่ทราบผล โปรดลองคำขอเดิมก่อนทำการแก้ไขอื่น"));
  const recovering=!!pending.current;const envelope=pending.current??{requestId:requestId??crypto.randomUUID(),command};await savePending(localStorage,key,envelope,session.csrf);pending.current=envelope;flight.current=true;setBusy(true);setError('');
  try{
   let result:CommandResult;
   try{
    const response=await sendCommand(envelope,session.csrf,{integrationSecret:options?.integrationSecret,scimToken:options?.scimToken});
    if(journalOwner.current!==key)throw Error(tr("ยังยืนยันผลการบันทึกไม่ได้"));
    result=response.result;removePending(localStorage,key,envelope.requestId);pending.current=null;setUncertain(false);setToast(tr("บันทึกแล้ว"));
   }catch(e){
    if(journalOwner.current!==key)throw e;
    if(keepWorkspacePending(e,recovering)){pending.current=envelope;setUncertain(true);}else{removePending(localStorage,key,envelope.requestId);pending.current=null;setUncertain(false);}
    setError(e instanceof Error?e.message:tr("ยังยืนยันผลการบันทึกไม่ได้"));if(!options?.deferRefresh&&e instanceof ApiError&&(e.code==='CONFLICT'||e.status===401||e.status===403))await refresh();
    throw e;
   }
   if(!options?.deferRefresh)await refresh();return result;
  }finally{flight.current=false;setBusy(false);}
 }
 async function logout(){if(!session)return;
  let periodRequest=true;
  try{periodRequest=localStorage.getItem(kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id))!==null;}catch{/* Cannot prove that no pending write exists. */}
  if((pending.current||periodRequest)&&!window.confirm(tr("ยังมีคำขอที่ไม่ทราบผล ควรตรวจสอบคำขอเดิมก่อน ออกจากระบบตอนนี้หรือไม่?")))return;
  const previousOwner=journalOwner.current;journalOwner.current=null;
  generation.current++;controller.current?.abort();taskFormRead.current?.abort();setRefreshing(false);
  try{await api('/api/auth/logout',{method:'POST',headers:{'X-CSRF-Token':session.csrf},body:'{}'});window.google?.accounts.id.disableAutoSelect();clearKpiSessions();pending.current=null;setUncertain(false);setReviewTableRead(null);setBootstrap(null);setData(null);setOverview(null);setScopedTaskDetail(null);setIssueCount(0);setSession(null);setSelected(null);setEditor(null);setSearchOpen(false);setCreatedTask(null);setTaskFormIssue(null);setError('');}
  catch(e){if(journalOwner.current===null)journalOwner.current=previousOwner;setError(e instanceof Error?e.message:tr("ออกจากระบบไม่สำเร็จ"));}
 }
 function chooseTheme(value:ThemePreference){setThemePreference(value);localStorage.setItem('pm-theme',value);}
 function toggleTheme(){chooseTheme(dark?'light':'dark');}
 function clearTaskParam(){const url=new URL(window.location.href);if(!url.searchParams.has('task'))return;url.searchParams.delete('task');window.history.replaceState(null,'',url.pathname+url.search+url.hash);}
 function closeTaskDetail(){clearTaskParam();setSelected(null);}
 async function openEditorFromDetail(value:string){try{if(!data)await loadAggregate();setEditor(value);setSelected(null);clearTaskParam();}catch(e){setError(e instanceof Error?e.message:'Could not load workspace');}}
 function openTask(id:string){
  // Task drawers on task surfaces are scoped by URL identity so list opens and deep links share one read path.
  if(path==='/'||path==='/tasks'||path==='/mine'||path==='/reviews'){const url=new URL(window.location.href);url.searchParams.set('task',id);window.history.pushState(null,'',url.pathname+url.search+url.hash);return;}
  setSelected(id);
 }
 if(booting)return <div className="app-loading"><span className="brand-mark"/><p>{tr("กำลังเปิดพื้นที่ทำงาน…")}</p></div>;
 if(!bootstrap||!session)return <Login onAuthenticated={refresh} initialError={error}/>;
 // Keep the authenticated shell mounted while route-specific reads are pending or unavailable.
 const routeDataUnavailable=(dataRequired&&!data)||(overviewRequired&&!overview);
 const taskFormScope=recoveryKey(session.workspaceId??session.mode,session.actor.id);
 const openingTask=path==='/'&&openingTaskForm;
 const openingTaskLabel=language==='th'?'กำลังเปิดฟอร์มสร้างงาน…':'Opening task form…';
 const page=PAGES[path],baseProps:Omit<ViewProps,'data'>={session,mutate,refresh,busy:busy||unsupported||quarantined,onOpenTask:openTask},props:ViewProps|null=data?{data,...baseProps}:null;const task=directTaskRequired?(scopedTaskDetail?.task.id===directTaskId?scopedTaskDetail.task:undefined):data?.tasks.find(t=>t.id===selected),editingTask=data?.tasks.find(t=>t.id===editor),parentTask=editor?.startsWith('subtask:')?data?.tasks.find(t=>t.id===editor.slice(8)):undefined;
 return <div className="workspace-layout"><a href="#main-content" className="skip-link">{tr("ข้ามไปเนื้อหา")}</a><Sidebar open={open} setOpen={setOpen}><SidebarBody className="justify-between gap-8 border-r border-neutral-200 dark:border-neutral-700"><Navigation issueCount={issueCount} session={session} path={path} actorScope={bootstrap.actorScope} onLogout={()=>void logout()}/></SidebarBody></Sidebar>
  <div className="main-column"><header className="topbar"><div className="breadcrumb"><img className="scd-header-logo" src="/brand/scd-horizontal.png" alt="Supply Chain Development" width="2126" height="364"/><ChevronRight size={13}/><span>{page?.label??'NOT FOUND'}</span></div><div className="topbar-right"><button className="icon-button global-search-trigger" aria-label={language==='th'?'ค้นหาในพื้นที่ทำงาน':'Search workspace'} title={language==='th'?'ค้นหาในพื้นที่ทำงาน (Ctrl/⌘ K)':'Search workspace (Ctrl/⌘ K)'} onClick={()=>setSearchOpen(true)}><Search size={18}/></button><Notifications key={session.actor.id} onIssueCount={setIssueCount} session={session} mutate={mutate} busy={busy||unsupported}/><LanguageToggle/>{data&&<span className="team-count"><UsersRound size={15}/>{data.members.filter(m=>m.active).length}{tr(" คน")}</span>}<button className="icon-button" aria-label={dark?tr("ใช้ธีมสว่าง"):tr("ใช้ธีมมืด")} onClick={toggleTheme}>{dark?<Sun size={18}/>:<Moon size={18}/>}</button><AccountMenu name={session.actor.name} theme={themePreference} onTheme={chooseTheme} onLogout={()=>void logout()} busy={busy}/></div></header>
   <WhatsNew key={session.actor.id} session={session} mutate={mutate} busy={busy||unsupported||uncertain}/>
   {session.mode==='demo'&&<div className="demo-ribbon"><span>DEMO</span>{tr("ข้อมูลสาธิตในเครื่อง · ไม่เชื่อมต่อ Google Sheets · ห้ามใช้บันทึกข้อมูลบริษัทจริง")}</div>}
   <main id="main-content" className="main-content"><div className="page-heading"><div><span className="eyebrow">{page?.label??'NOT FOUND'}</span><h1>{path==='/issues'&&language==='th'?'บันทึกปัญหา':path==='/changelog'&&language==='th'?'ประวัติการเปลี่ยนแปลง':tr(page?.title) || tr("ไม่พบหน้านี้")}</h1><p>{tr(page?.subtitle)}</p></div><div className="page-actions"><button className="button secondary" onClick={()=>void refresh()} disabled={refreshing||busy}><RefreshCw size={16} className={refreshing?'spinning':''}/><span>{tr("รีเฟรช")}</span></button>
    {['/','/mine','/tasks'].includes(path)&&<button className="button primary" onClick={()=>{if(path==='/')void openNewTask();else setEditor('new');}}
     aria-busy={openingTask} aria-label={tr("สร้างงาน")} aria-disabled={openingTask||undefined} disabled={busy||uncertain||unsupported||routeDataUnavailable}>
     {openingTask?<RefreshCw size={16} className="spinning" aria-hidden="true"/>:<Plus size={17} aria-hidden="true"/>}
     {openingTask?openingTaskLabel:tr("สร้างงาน")}
    </button>}
   </div></div>
    <span className="sr-only" aria-live="polite">{openingTask?openingTaskLabel:''}</span>
    {path==='/'&&taskFormIssue?.scope===taskFormScope&&<p className="error-banner" role="alert">{tr(taskFormIssue.message)}</p>}
    {path==='/'&&createdTask?.scope===taskFormScope&&<p className="info-banner"><span role="status">{tr("บันทึกแล้ว")}</span>{' '}
     <Link className="text-link" href={'/?task='+encodeURIComponent(createdTask.id)}>{language==='th'?'เปิดงานที่สร้าง':'Open created task'}</Link>
    </p>}
    {routeDataUnavailable&&<div className="app-loading" role="status" data-testid="route-data-state"><span className="brand-mark"/><p>{refreshing?(language==='th'?'กำลังโหลดข้อมูล…':'Loading data…'):error||tr("โหลดข้อมูลไม่สำเร็จ")}</p>{!refreshing&&<button className="button secondary" onClick={()=>void refresh()}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}</div>}
    {directTaskRequired&&!refreshing&&!scopedTaskDetail&&!routeDataUnavailable&&
     <div className="warning-banner" role="status" data-testid="entity-unavailable">
      <span>{error?(language==='th'?'ยังโหลดรายละเอียดงานไม่ได้':'Could not load task details.')
       :(language==='th'?'ไม่สามารถเปิดงานนี้ได้ งานอาจถูกลบหรือคุณไม่มีสิทธิ์เข้าถึง':'Task unavailable. It may no longer exist or you may not have access.')}</span>
      <button type="button" className="button secondary" onClick={()=>void refresh()}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>
      <button type="button" className="button secondary" onClick={closeTaskDetail}>{language==='th'?'ปิด':'Dismiss'}</button>
     </div>}
    {data?.capacity?.warnings.map(warning=><div className="warning-banner" role="alert" key={warning}>{warning}</div>)}
    {quarantined&&<div className="warning-banner" role="alert">{language==='th'?'ยังตรวจคำขอเดิมไม่ได้ ระงับการบันทึกชั่วคราว โปรดรีเฟรชเพื่อตรวจอีกครั้ง':'A pending write cannot be verified. Saving is paused. Refresh to check again.'}</div>}
    {unsupported&&<div className="warning-banner" role="alert">{language==='en'?'Read-only compatibility mode: this browser does not support Web Locks. Use a current supported browser to save changes.':'โหมดอ่านอย่างเดียว: เบราว์เซอร์นี้ไม่รองรับ Web Locks กรุณาใช้เบราว์เซอร์ที่รองรับเพื่อบันทึกข้อมูล'}</div>}
    {error&&<div className="error-banner global-error" role="alert"><AlertCircle size={18}/><span>{tr(error)}</span></div>}
    {uncertain&&<div className="warning-banner"><strong>{tr("ยังไม่ยืนยันผลคำขอเดิม")}</strong><p>{tr("คำขอเดิมถูกเก็บไว้ในเบราว์เซอร์แล้ว รีเฟรชและลองคำขอเดิมแทนการสร้างซ้ำ")}</p><button className="button secondary small-button" disabled={busy} onClick={()=>{if(pending.current)void mutate(pending.current.command).catch(()=>{});}}>{tr("ลองคำขอเดิมอีกครั้ง")}</button><code className="request-id">{pending.current?.requestId}</code></div>}
    <KpiPeriodPendingRecovery key={kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id)} session={session}/>
    {path==='/'&&overview&&<Dashboard {...baseProps} verifyReadScope={verifyReadScope} detailTaskId={overviewRead?.taskId} overview={overview} actorScope={bootstrap.actorScope} teams={bootstrap.teams} loadData={loadAggregate}/>} {path==='/actions'&&<ActionCenter session={session} actorScope={bootstrap.actorScope} refreshKey={lastSync}/>} {path==='/mine'&&props&&<TaskList key="mine" {...props} mine/>} {path==='/tasks'&&<TaskSectionNav active="tasks"/>} {path==='/tasks/recurring'&&<RecurringBau bootstrap={bootstrap} refreshKey={lastSync}/>} {path==='/tasks'&&(data||(narrowTaskTable&&reviewTableRead!==null))&&<TaskList key={taskFormScope} {...baseProps} data={data} refreshKey={reviewTableRead===null?lastSync:String(reviewTableRead)} loadAggregate={loadAggregate}/>} {path==='/projects'&&props&&<Projects {...props}/>} {path==='/outcomes'&&props&&<Outcomes {...props}/>} {path==='/portfolio'&&<Portfolio bootstrap={bootstrap} refreshKey={lastSync}/>} {path==='/project-review'&&<ProjectReview bootstrap={bootstrap} refreshKey={lastSync} refreshing={refreshing}/>} {path==='/fte'&&props&&<FteWorkspace {...props}/>} {path==='/reviews'&&props&&<Reviews {...props}/>} {path==='/governance'&&props&&<Governance {...props}/>} {path==='/kpi'&&<><KpiSectionNav active="current"/><Kpi dark={dark} language={language}/></>} {path==='/kpi/periods'&&<KpiPeriods bootstrap={bootstrap} refreshKey={lastSync}/>} {path==='/activity'&&props&&<ActivityLog {...props}/>} {path==='/issues'&&props&&<IssueLog key={taskFormScope} {...props}/>} {path==='/changelog'&&props&&<ChangeLog key={taskFormScope} {...props}/>} {path==='/settings'&&props&&<Settings {...props}/>} {!page&&<Empty title={tr("ไม่พบหน้านี้")} action={<Link href="/" className="button primary"><LayoutDashboard size={16}/>{tr("กลับภาพรวม")}</Link>}/>}
    <footer className="workspace-footer"><span><span className="status-dot"/> {session.mode==='demo'?tr("ข้อมูลสาธิตในเครื่อง"):'Supabase'}{tr(" · รีเฟรชตามคำขอ")}</span><span>{lastSync?tr("อัปเดตล่าสุด {0} · เวลาไทย",{"0":thaiTimestamp(lastSync)}):''}</span></footer>
   </main>
  </div>{toast&&<div className="toast" role="status"><CheckCircle2 size={18}/>{tr(toast)}</div>}
  {searchOpen&&<GlobalSearch open onClose={()=>setSearchOpen(false)}/>}
  {task&&(props||scopedTaskDetail)&&<TaskDetail key={task.id} {...baseProps} data={data??undefined} loadData={loadAggregate} task={task} scoped={scopedTaskDetail?.task.id===task.id?scopedTaskDetail:undefined} onAddSubtask={()=>void openEditorFromDetail('subtask:'+task.id)} onClose={closeTaskDetail} onEdit={()=>void openEditorFromDetail(task.id)}/>}
  {props&&editor&&(editor==='new'||editingTask||parentTask)&&<TaskEditor key={editor} {...props} task={editingTask} parentTask={parentTask} onClose={()=>setEditor(null)} onSaved={id=>{
   setEditor(null);setSelected(id);
   if(path==='/'&&editor==='new'){setToast('');setCreatedTask({id,scope:taskFormScope});}
  }}/>}
 </div>;
}





