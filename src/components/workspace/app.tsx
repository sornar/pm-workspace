'use client';
import {Outcomes} from './outcomes';
import AccountMenu,{type ThemePreference} from '@/components/ui/account-menu';
import {readPending,persistPending,clearPending,readRecoveryMarker,recoveryKey} from '@/lib/request-recovery';
import {isProjectReplan,verifyReplanReceipt} from '@/lib/replan-recovery';
import {createRecoveryJournal,hasUnresolvedClassicKpiRecovery,type RecoveryResolution} from '@/lib/recovery-journal';
import {parseKpiPeriodEnvelope} from '@/domain/kpi-period-envelope';
import {parseBauEnvelope} from '@/domain/bau-envelope';
import {parseEnvelope} from '@/domain/validation';
import {bauRecoveryKey} from '@/lib/recurring-bau-recovery';
import {Kpi,clearKpiSessions} from './kpi';
import {KpiPeriods,KpiSectionNav} from './kpi-periods';
import {KpiPeriodPendingRecovery} from './kpi-period-pending-recovery';
import type {KpiPeriodScope} from './kpi-period-scope';
import {getDocumentPeriodDraftMemory} from './kpi-period-draft-memory';
import {kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {ActivityLog} from './activity-log';
import {Governance} from './governance';
import {ProjectReview} from './project-review';
import {VerifiedReadScopeGate} from './action-scope-gate';
import {ExportScopeContext,type ExportScope} from './export-scope';
import {TaskScopeGate,type TaskSurfaceScope} from './task-scope-gate';
import {LanguageToggle,useI18n} from '@/lib/i18n/provider';
import {getDocumentDraftVault,type DraftLease} from './draft-owner-vault';
import {Activity,useState,useEffect,useLayoutEffect,useCallback,useRef,type ComponentProps,type ReactNode} from 'react';import Link from 'next/link';import {usePathname,useSearchParams} from 'next/navigation';
import {Gauge,Clock3,History,LayoutDashboard,ListTodo,UsersRound,FolderKanban,ShieldCheck,ClipboardCheck,Waypoints,Settings2,LogOut,RefreshCw,Plus,Moon,Sun,ChevronRight,CheckCircle2,AlertCircle,Search} from 'lucide-react';
import {Sidebar,SidebarBody,SidebarLink} from '@/components/ui/sidebar';
import type {WorkspaceData,SessionInfo,Command,CommandResult,Envelope} from '@/domain/model';
import type {OverviewPage} from '@/domain/overview-view';
import type {TaskDetailPage as ScopedTaskDetailPage} from '@/domain/task-detail-view';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {api,ApiError,getBootstrap,getOverview,getTaskContext,getTaskDetail,getWorkspace,sendCommand,type WorkspaceBootstrap} from '@/lib/client';
import {clientCanManageTask} from '@/lib/access-client';
import {Login} from './login';import {Dashboard} from './dashboard';import {ActionScopeGate,type ActionBootstrapScope} from './action-scope-gate';import {Portfolio} from './portfolio';import {GlobalSearch} from './global-search';import {Notifications} from './notifications';import {TaskList} from './task-list';import {RecurringBau,TaskSectionNav} from './recurring-bau';import {TaskEditor} from './task-editor';import {TaskDetail,createDetailMemory,type DetailMemory} from './task-detail';import {Projects} from './projects';import {FteWorkspace} from './fte';import {Reviews} from './reviews';import {Settings} from './settings';import {Avatar,Empty,type MutateOptions,type ViewProps} from './shared';
const PAGES:Record<string,{title:string;subtitle:string;label:string}>={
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
const NAV=[{href:'/',label:'ภาพรวม',icon:LayoutDashboard},{href:'/actions',label:'รายการที่ต้องทำ',icon:ShieldCheck},{href:'/mine',label:'งานของฉัน',icon:ListTodo},{href:'/tasks',label:'งานของทีม',icon:UsersRound},{href:'/projects',label:'โปรเจกต์',icon:FolderKanban},{href:'/outcomes',label:'ผลลัพธ์',icon:Waypoints},{href:'/portfolio',label:'Portfolio ข้ามทีม',icon:Waypoints},{href:'/fte',label:'FTE',icon:Clock3},{href:'/reviews',label:'รอการตรวจ',icon:ClipboardCheck},{href:'/governance',label:'การกำกับโปรเจกต์',icon:Waypoints},{href:'/kpi',label:'KPI',icon:Gauge},{href:'/activity',label:'ประวัติกิจกรรม',icon:History},{href:'/settings',label:'ตั้งค่า',icon:Settings2}];
function Navigation({session,path,onLogout,actorScope}:{session:SessionInfo;path:string;onLogout:()=>void;actorScope:WorkspaceBootstrap['actorScope']}){
 const {tr,language}=useI18n();
 const teamPm=actorScope.workspaceRole!=='WORKSPACE_ADMIN'&&actorScope.teamRoles.some(row=>row.role==='TEAM_PM'),manager=actorScope.workspaceRole==='WORKSPACE_ADMIN'||teamPm,roleLabel=actorScope.workspaceRole==='WORKSPACE_ADMIN'?'Workspace Admin':teamPm?'Team PM':'Team Member';

 return <><div className="sidebar-upper"><Link href="/" className="brand-full sidebar-brand" aria-label="PM Workspace"><span className="brand-mark"/><span className="sidebar-reveal"><span className="scd-sidebar-title">PM Workspace<small>SUPPLY CHAIN DEVELOPMENT</small></span></span></Link><div className="sidebar-caption sidebar-reveal">TEAM WORKSPACE</div><nav aria-label={tr("หน้าของพื้นที่ทำงาน")} className="sidebar-nav">{[{title:language==='th'?'งานของฉัน':'My work',paths:['/','/actions','/mine']},{title:language==='th'?'งานของทีม':'Team delivery',paths:['/tasks','/projects','/outcomes','/portfolio','/fte','/kpi']},{title:language==='th'?'การจัดการ':'Management',paths:['/reviews','/governance','/activity','/settings']}].map(group=><div className="nav-section" role="group" aria-label={group.title} key={group.title}><span className="nav-section-label sidebar-reveal">{group.title}</span>{group.paths.map(href=>{const item=NAV.find(n=>n.href===href)!;const Icon=item.icon;return <SidebarLink key={href} link={{href,label:tr(item.label),icon:<Icon size={20} strokeWidth={1.8}/>}} aria-current={path===href||(href==='/kpi'&&path==='/kpi/periods'||href==='/tasks'&&path==='/tasks/recurring')?'page':undefined}/>;})}</div>)}</nav><div className="sidebar-help sidebar-reveal"><details><summary>{language==='th'?'เริ่มใช้งาน':'Getting started'}</summary><p>{manager?(language==='th'?'ดูงานที่ต้องติดตามในภาพรวม ตรวจงานที่ส่งมา และจัดการสมาชิกในการตั้งค่า':'Start with follow-up work on Overview, review submitted work, and manage members in Settings.'):(language==='th'?'เปิดงานของฉันเพื่ออัปเดตความคืบหน้า ส่งตรวจเมื่อพร้อม และดูงานร่วมกันในงานของทีม':'Open My tasks to update progress, submit for review when ready, and find shared work in Team tasks.')}</p><Link className="text-link" href={manager?'/reviews':'/mine'}>{manager?tr('รอการตรวจ'):tr('งานของฉัน')}</Link></details></div></div><div className="sidebar-footer"><div className="sidebar-identity"><Avatar name={session.actor.name}/><div className="sidebar-reveal"><strong>{session.actor.name}</strong><small>{roleLabel}</small></div></div><button className="sidebar-item logout-button" title={tr("ออกจากระบบ")} onClick={onLogout}><LogOut size={19}/><span className="sidebar-reveal">{tr("ออกจากระบบ")}</span></button></div></>;
}
class StaleWorkspaceRead extends Error {constructor(language:'th'|'en'){super(language==='th'?'ข้อมูลพื้นที่ทำงานเปลี่ยนระหว่างโหลดไฟล์ กรุณาเลือกไฟล์อีกครั้ง':'Workspace changed while loading import data. Select the file again.');this.name='StaleWorkspaceRead';}}
type DetailActive={base:string;scope:string;authorizationScope:string;generation:number;revision:number;epoch:number;aggregateFresh:boolean;aggregateCurrent:()=>boolean;props:ComponentProps<typeof TaskDetail>;canInteract:()=>boolean;ownerStillCurrent:()=>boolean;pending:Envelope|null;guardedMutate:(command:Command,requestId: string|undefined,options:Parameters<ViewProps['mutate']>[2],guard:()=>boolean,prepare?:()=>void)=>Promise<CommandResult>};
type DetailLoadBinding={key:string;epoch:number;taskId:string;path:string;navigation:number};
type DetailLoadNotice=DetailLoadBinding&{phase:'checking'|'failed'|'missing'};
function canSubmitDetail(active:DetailActive,command:Command,replay=false){
 const {task,scoped,data,session}=active.props,manager=scoped?.capabilities.manage??(data?clientCanManageTask(data,session,task):false),edit=scoped?.capabilities.edit??(manager||task.ownerId===session.actor.id);
 switch(command.type){
  case 'ADD_UPDATE':case 'SET_LINKS':case 'TRANSITION_TASK':return edit&&command.id===task.id;
  case 'UPDATE_TASK':return manager&&command.id===task.id&&Object.keys(command.patch).length===1&&typeof command.patch.requiresReview==='boolean'&&(replay||command.version===task.version);
  case 'RETURN_TASK':case 'APPROVE_TASK':return manager&&(scoped?.capabilities.review??manager)&&command.id===task.id&&(replay||command.version===task.version);
  case 'CHANGE_TASK_DUE':return manager&&command.taskId===task.id&&(replay||command.taskVersion===task.version);
  case 'REQUEST_TASK_DUE_CHANGE':return !manager&&edit&&command.taskId===task.id&&(replay||command.taskVersion===task.version);
  case 'DECIDE_TASK_DUE_CHANGE':{const pending=(scoped?scoped.schedule:data?.taskSchedules?.[task.id])?.pendingDueChange;return manager&&command.taskId===task.id&&(replay||command.taskVersion===task.version&&pending?.id===command.requestId&&pending.version===command.requestVersion);}
  case 'SET_TASK_SUPPORTERS':case 'SAVE_FTE_PLAN':return (manager||task.ownerId===session.actor.id)&&command.taskId===task.id;
  case 'LINK_OUTCOME':return edit&&command.targetKind==='task'&&command.targetId===task.id;
  case 'UNLINK_OUTCOME':return edit;
  default:return false;
 }
}
function DetailScopeGate({scope,authorizationScope,render}:{scope:string;authorizationScope:string;render:(fingerprint:string,authorizationFingerprint:string)=>ReactNode}){
 const [fingerprints,setFingerprints]=useState<{scope:string;authorization:string}|null>(null),[failed,setFailed]=useState(false);
 useEffect(()=>{let live=true;if(!globalThis.crypto?.subtle){setFailed(true);return()=>{live=false;};}const digest=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');void Promise.all([digest(scope),digest(authorizationScope)]).then(([scopeHash,authorization])=>{if(live)setFingerprints({scope:scopeHash,authorization});}).catch(()=>{if(live)setFailed(true);});return()=>{live=false;};},[scope,authorizationScope]);
 if(failed)return <div role="alert">Unable to verify the current Task scope.</div>;
 return fingerprints?render(fingerprints.scope,fingerprints.authorization):null;
}
function DetailAuthorizationGate({authorization,memory,render}:{authorization:string;memory:DetailMemory;render:(accessEpoch:number)=>ReactNode}){
 const [ready,setReady]=useState(false);
 useLayoutEffect(()=>{if(memory.authorization!==authorization){memory.authorization=authorization;memory.accessEpoch++;}setReady(true);},[memory,authorization]);
 return ready?render(memory.accessEpoch):null;
}
function OwnedTaskDetails({active,gapVersions,usedAggregate,onAccessUnavailable}:{active:DetailActive|null;gapVersions:Record<string,number>;usedAggregate:(base:string)=>void;onAccessUnavailable:(base:string)=>void}){
 const [memories]=useState(()=>new Map<string,DetailMemory>()),[suppressed,setSuppressed]=useState<string|null>(null),[,setMemoryRevision]=useState(0),[gapRevision,setGapRevision]=useState(0),aggregateSeen=useRef(new Set<string>()),activeRef=useRef(active),seenGaps=useRef<Record<string,number>>({});activeRef.current=active;
 useLayoutEffect(()=>{let changed=false;for(const [base,version] of Object.entries(gapVersions)){if((seenGaps.current[base]??0)===version)continue;seenGaps.current[base]=version;const memory=memories.get(base);if(memory){memory.authorization=null;memory.accessEpoch++;memory.schedule.decisionScope=null;if(memory.schedule.proposalBinding)memory.schedule.proposalBinding.scope='';changed=true;}}if(changed)setGapRevision(value=>value+1);},[gapVersions,memories]);
 useEffect(()=>{if(!active&&suppressed)setSuppressed(null);else if(active&&suppressed&&active.base!==suppressed)setSuppressed(null);},[active,suppressed]);
 if(!active||active.base===suppressed||aggregateSeen.current.has(active.base)&&!active.aggregateFresh)return null;
 const {base,scope,authorizationScope,generation,revision,epoch,props,ownerStillCurrent,guardedMutate}=active,gateKey=JSON.stringify([base,scope,generation,revision,epoch]);let memory=memories.get(base);if(!memory){memory=createDetailMemory();memories.set(base,memory);}const currentMemory=memory;
 const canInteract=()=>{const now=activeRef.current;return !!now&&now.base===base&&now.scope===scope&&now.generation===generation&&now.revision===revision&&now.epoch===epoch&&now.canInteract()&&(!aggregateSeen.current.has(base)||now.aggregateCurrent());};
 const locationAtRender=window.location.pathname+window.location.search;
 const guarded=async(command:Command,requestId?:string,options?:Parameters<ViewProps['mutate']>[2],localGuard?:()=>boolean,prepare?:()=>void)=>{const allowed=()=>{const now=activeRef.current,replay=!!requestId&&!!now?.pending&&now.pending.requestId===requestId&&JSON.stringify(now.pending.command)===JSON.stringify(command);return canInteract()&&!!now&&canSubmitDetail(now,command,replay)&&(!localGuard||localGuard());};if(!allowed())throw Error('Task access changed. Review the current data before saving.');try{return await guardedMutate(command,requestId,options,allowed,prepare);}catch(error){if(canInteract()&&window.location.pathname+window.location.search===locationAtRender&&error instanceof ApiError&&(error.status===401||error.status===403||error.status===404)){onAccessUnavailable(base);void props.refresh();}throw error;}};
 const forget=()=>{setSuppressed(base);aggregateSeen.current.delete(base);if(!active.pending&&!currentMemory.ackReview&&!currentMemory.effort.attempt&&Object.keys(currentMemory.sent).length===0)memories.delete(base);};
 return <DetailScopeGate key={gateKey} scope={scope} authorizationScope={authorizationScope} render={(fingerprint,authorizationFingerprint)=>{const token=JSON.stringify([base,fingerprint,generation,revision,epoch]);return <DetailAuthorizationGate key={gapRevision} authorization={authorizationFingerprint} memory={currentMemory} render={accessEpoch=><TaskDetail key={token} {...props} scopeToken={token} scopeIdentity={fingerprint} authorizationIdentity={authorizationFingerprint} accessEpoch={accessEpoch} ownerEpoch={epoch} isCurrent={()=>canInteract()&&currentMemory.authorization===authorizationFingerprint&&currentMemory.accessEpoch===accessEpoch} isOwnerCurrent={ownerStillCurrent} pendingDetail={active.pending} mutate={guarded} detailMutate={guarded} memory={currentMemory} onMemoryChange={()=>setMemoryRevision(value=>value+1)} loadData={props.loadData?async()=>{if(!canInteract())throw Error('Task scope is being revalidated.');aggregateSeen.current.add(base);usedAggregate(base);try{const loaded=await props.loadData!();const task=loaded.tasks.find(row=>row.id===props.task.id);if(!task||task.ownerId!==props.session.actor.id&&!clientCanManageTask(loaded,props.session,task)){if(ownerStillCurrent())onAccessUnavailable(base);throw Error('Task edit permission is unavailable.');}return loaded;}catch(e){if(ownerStillCurrent()&&e instanceof ApiError&&(e.status===401||e.status===403||e.status===404))onAccessUnavailable(base);throw e;}}:undefined} onOpenTask={id=>{if(canInteract()){forget();props.onOpenTask(id);}}} onClose={()=>{if(canInteract()){forget();props.onClose();}}} onEdit={()=>{if(canInteract()){forget();props.onEdit();}}} onAddSubtask={()=>{if(canInteract()){forget();props.onAddSubtask();}}}/>}/>;}}/>;
}

export function WorkspaceApp(){
 const {tr,language,formatTime:thaiTimestamp}=useI18n();

 const path=usePathname()||'/',params=useSearchParams();const [bootstrap,setBootstrap]=useState<WorkspaceBootstrap|null>(null),[data,setData]=useState<WorkspaceData|null>(null),[overview,setOverview]=useState<OverviewPage|null>(null),[scopedTaskDetail,setScopedTaskDetail]=useState<ScopedTaskDetailPage|null>(null),[session,setSession]=useState<SessionInfo|null>(null),[booting,setBooting]=useState(true),[refreshing,setRefreshing]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[toast,setToast]=useState(''),[lastSync,setLastSync]=useState(''),[open,setOpen]=useState(false),[dark,setDark]=useState(false),[selected,setSelected]=useState<string|null>(null),[editor,setEditor]=useState<string|null>(null),[uncertain,setUncertain]=useState(false),[searchOpen,setSearchOpen]=useState(false);
 const [checkingReplan,setCheckingReplan]=useState(false);
 const projectScopeStatusRef=useRef<HTMLDivElement>(null);
 const directTaskId=params?.get('task')??'';
 const directTaskRequired=!!directTaskId&&(path==='/'||path==='/tasks'||path==='/mine'||path==='/reviews');
 const taskView=params?.get('view')??'table',narrowTaskTable=path==='/tasks'&&taskView==='table'&&!params?.get('task')&&!selected&&(!editor||editor==='new'),overviewRequired=path==='/',aggregateRequired=!['/','/actions','/portfolio','/project-review','/kpi/periods','/tasks/recurring'].includes(path)&&!narrowTaskTable&&!directTaskRequired,dataRequired=aggregateRequired||narrowTaskTable;
 const [unsupported,setUnsupported]=useState(false),[aggregatePending,setAggregatePending]=useState(false);const syncedAt=useRef(0);
 useEffect(()=>{setUnsupported(!navigator.locks);},[]);
 const [draftVault]=useState(getDocumentDraftVault),[periodDraftMemory]=useState(getDocumentPeriodDraftMemory),[draftVolatile,setDraftVolatile]=useState(false),[dataOwner,setDataOwner]=useState<string|null>(null),[dataKind,setDataKind]=useState<'aggregate'|'context'|null>(null),[overviewOwner,setOverviewOwner]=useState<string|null>(null),[detailOwner,setDetailOwner]=useState<string|null>(null),[scopeFresh,setScopeFresh]=useState(false),[detailGapVersions,setDetailGapVersions]=useState<Record<string,number>>({});
 const markDetailUnavailable=useCallback((base:string)=>setDetailGapVersions(previous=>({...previous,[base]:(previous[base]??0)+1})),[]);
 useEffect(()=>{if(!draftVault)return;const update=()=>setDraftVolatile(draftVault.hasVolatile());update();return draftVault.subscribe(update);},[draftVault]);
 useEffect(()=>{if(!draftVolatile)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[draftVolatile]);
 const [themePreference,setThemePreference]=useState<ThemePreference>('system');
 const pending=useRef<Envelope|null>(null),flight=useRef<symbol|null>(null),generation=useRef(0),readFence=useRef(0),detailNavigation=useRef(0),controller=useRef<AbortController|null>(null),editorRef=useRef<string|null>(null),selectedRef=useRef(selected);selectedRef.current=selected;
 const [detailHistoryRevision,setDetailHistoryRevision]=useState(0),activeHistoryRevision=directTaskRequired?detailHistoryRevision:0;
 const owner=useRef<{key:string;epoch:number;session:SessionInfo}|null>(null),ownerEpoch=useRef(0),volatilePending=useRef(new Map<string,Envelope>()),unsentPending=useRef(new Map<string,string>());
 useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{const active=owner.current?.session;if(active&&periodDraftMemory?.count({workspaceId:active.workspaceId??active.mode,actorId:active.actor.id})){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[periodDraftMemory]);
 const [detailLoadNotice,setDetailLoadNotice]=useState<DetailLoadNotice|null>(null),[detailInstance,setDetailInstance]=useState(0);
 const detailBindingCurrent=useCallback((binding:DetailLoadBinding)=>owner.current?.key===binding.key&&owner.current.epoch===binding.epoch&&detailNavigation.current===binding.navigation&&window.location.pathname===binding.path&&new URL(window.location.href).searchParams.get('task')===binding.taskId,[]);
 const taskRegionRef=useRef<HTMLDivElement|null>(null),taskFocusRef=useRef<HTMLElement|null>(null);
 const periodRegionRef=useRef<HTMLDivElement|null>(null);
 const suspendTaskSurface=useCallback(()=>{const region=taskRegionRef.current;if(!region)return;const focused=document.activeElement;if(focused instanceof HTMLElement&&region.contains(focused))taskFocusRef.current=focused;region.hidden=true;region.inert=true;for(const dialog of region.querySelectorAll('dialog[open]'))if(dialog instanceof HTMLDialogElement)dialog.close();},[]);
 const suspendPeriodSurface=useCallback(()=>{const region=periodRegionRef.current;if(!region)return;region.hidden=true;region.inert=true;for(const dialog of region.querySelectorAll('dialog[open]'))if(dialog instanceof HTMLDialogElement)dialog.close();},[]);
 const [actionBootstrap,setActionBootstrap]=useState<ActionBootstrapScope|null>(null),actionBootstrapRef=useRef<ActionBootstrapScope|null>(null),exportJobs=useRef(new Set<AbortController>());
 const cancelExports=useCallback(()=>{for(const job of exportJobs.current){exportJobs.current.delete(job);job.abort();}},[]);
 const invalidateActionBootstrap=useCallback(()=>{actionBootstrapRef.current=null;suspendTaskSurface();suspendPeriodSurface();cancelExports();setActionBootstrap(null);setAggregatePending(false);},[cancelExports,suspendTaskSurface,suspendPeriodSurface]);
 const scopeFreshRef=useRef(false),detailFreshRef=useRef(false),scopeReadSequence=useRef(0),scopeWaiters=useRef(new Set<()=>void>()),detailAggregateBases=useRef(new Set<string>());
 const recordDetailAggregate=useCallback((base:string)=>{detailAggregateBases.current.add(base);},[]);
 const canUseDraftScope=useCallback((lease:DraftLease|null)=>!!lease&&scopeFreshRef.current&&owner.current?.key===recoveryKey(lease.identity.scope,lease.identity.actorId),[]);
 const draftScopeRevision=useCallback(()=>scopeReadSequence.current,[]);
 const draftAttemptResolution=useCallback((lease:DraftLease|null,requestId:string):RecoveryResolution|null=>{if(!lease)return null;const key=recoveryKey(lease.identity.scope,lease.identity.actorId);if(owner.current?.key!==key)return null;try{const marker=readRecoveryMarker(localStorage,key);return marker?.requestId===requestId?marker.state:null;}catch{return null;}},[]);
 const waitForDraftScope=useCallback((lease:DraftLease|null):Promise<boolean>=>{
  if(canUseDraftScope(lease))return Promise.resolve(true);if(!lease||owner.current?.key!==recoveryKey(lease.identity.scope,lease.identity.actorId))return Promise.resolve(false);
  return new Promise(resolve=>{let timer=0,done=false;const finish=(value:boolean)=>{if(done)return;done=true;window.clearTimeout(timer);scopeWaiters.current.delete(check);resolve(value);};const check=()=>{if(canUseDraftScope(lease))finish(true);else if(owner.current?.key!==recoveryKey(lease.identity.scope,lease.identity.actorId))finish(false);};timer=window.setTimeout(()=>finish(false),5000);scopeWaiters.current.add(check);check();});
 },[canUseDraftScope]);
 const waitForTaskRead=useCallback((binding:{isCurrent:()=>boolean;revision:()=>number},revision:number):Promise<boolean>=>{
  const valid=()=>binding.isCurrent()&&binding.revision()===revision;if(!valid())return Promise.resolve(false);if(scopeFreshRef.current)return Promise.resolve(true);
  return new Promise(resolve=>{let timer=0,done=false;const finish=(value:boolean)=>{if(done)return;done=true;window.clearTimeout(timer);scopeWaiters.current.delete(check);resolve(value);};const check=()=>{if(!valid())finish(false);else if(scopeFreshRef.current)finish(true);};timer=window.setTimeout(()=>finish(false),5000);scopeWaiters.current.add(check);check();});
 },[]);
 useLayoutEffect(()=>{scopeFreshRef.current=!!session&&scopeFresh&&dataOwner===owner.current?.key;detailFreshRef.current=!!session&&detailOwner===owner.current?.key;for(const check of scopeWaiters.current)check();},[scopeFresh,dataOwner,data,detailOwner,scopedTaskDetail,session]);
 useLayoutEffect(()=>{const region=taskRegionRef.current;if(!region)return;const current=!!session&&scopeFresh&&dataOwner===owner.current?.key&&!!actionBootstrap&&actionBootstrapRef.current===actionBootstrap&&!refreshing&&!aggregatePending;region.hidden=!current;region.inert=!current;});
 const publishSession=useCallback((next:SessionInfo|null)=>{
  const key=next?recoveryKey(next.workspaceId??next.mode,next.actor.id):null,previous=owner.current;
  draftVault?.setOwner(next?{scope:next.workspaceId??next.mode,actorId:next.actor.id}:null);
  periodDraftMemory?.setOwner(next?{workspaceId:next.workspaceId??next.mode,actorId:next.actor.id}:null);
  if(!next||!previous||previous.key!==key){
   invalidateActionBootstrap();
   ownerEpoch.current++;flight.current=null;pending.current=null;setBusy(false);setUncertain(!!next);setToast('');setSearchOpen(false);
   if(previous&&previous.key!==key){scopeReadSequence.current++;scopeFreshRef.current=false;detailFreshRef.current=false;setScopeFresh(false);setEditor(null);setDataOwner(null);setDataKind(null);setOverviewOwner(null);setDetailOwner(null);setBootstrap(null);}
  }
  owner.current=next?{key:key!,epoch:ownerEpoch.current,session:next}:null;setSession(next);for(const check of scopeWaiters.current)check();
 },[draftVault,periodDraftMemory,invalidateActionBootstrap]);
 const invalidateSession=useCallback((e:ApiError,base?:string|null)=>{if(base)markDetailUnavailable(base);clearKpiSessions();setBootstrap(null);setData(null);setDataOwner(null);setOverview(null);setOverviewOwner(null);setScopedTaskDetail(null);setDetailOwner(null);publishSession(null);setError(e.status===403?e.message:'');},[markDetailUnavailable,publishSession]);
 useEffect(()=>{editorRef.current=editor;},[editor]);
 useEffect(()=>{const onNavigation=()=>{detailNavigation.current++;detailFreshRef.current=false;const url=new URL(window.location.href);if(url.searchParams.get('task')&&['/','/tasks','/mine','/reviews'].includes(url.pathname))setDetailHistoryRevision(value=>value+1);};window.addEventListener('popstate',onNavigation);return()=>window.removeEventListener('popstate',onNavigation);},[]);
 useEffect(()=>{const preferred=localStorage.getItem('pm-theme');if(preferred==='dark'||preferred==='light')setThemePreference(preferred);},[]);
 useEffect(()=>{const media=window.matchMedia('(prefers-color-scheme: dark)');const apply=()=>{const d=themePreference==='dark'||(themePreference==='system'&&media.matches);setDark(d);document.documentElement.classList.toggle('dark',d);};apply();media.addEventListener('change',apply);return()=>media.removeEventListener('change',apply);},[themePreference]);
 const refresh=useCallback(async()=>{const overviewWeek=bangkokWeekStart(new Date());
  const id=++generation.current,readToken=++readFence.current,detailNav=detailNavigation.current,observedTaskId=directTaskRequired?directTaskId:selectedRef.current,detailBase=owner.current&&directTaskRequired?JSON.stringify([owner.current.key,directTaskId]):null;let detailReadBase=owner.current&&observedTaskId?JSON.stringify([owner.current.key,observedTaskId]):null,needsAggregate=aggregateRequired||(overviewRequired&&!!editorRef.current)||!!detailBase&&detailAggregateBases.current.has(detailBase),detailMissing=false;invalidateActionBootstrap();controller.current?.abort();const abort=new AbortController();controller.current=abort;setRefreshing(true);if(overviewRequired)setOverviewOwner(null);if(needsAggregate||narrowTaskTable){scopeReadSequence.current++;scopeFreshRef.current=false;setScopeFresh(false);}if(directTaskRequired){detailFreshRef.current=false;setDetailOwner(null);const current=owner.current;if(current){const binding={key:current.key,epoch:current.epoch,taskId:directTaskId,path,navigation:detailNav};if(detailBindingCurrent(binding))setDetailLoadNotice({...binding,phase:'checking'});}}let readSequence=scopeReadSequence.current,readOwner:{key:string;epoch:number}|null=null;
   try{const shell=await getBootstrap(abort.signal);if(id!==generation.current||readToken!==readFence.current)return;publishSession(shell.session);const key=recoveryKey(shell.session.workspaceId??shell.session.mode,shell.session.actor.id);detailReadBase=observedTaskId?JSON.stringify([key,observedTaskId]):null;if(directTaskRequired&&!needsAggregate&&detailAggregateBases.current.has(JSON.stringify([key,directTaskId]))){needsAggregate=true;scopeFreshRef.current=false;setScopeFresh(false);}readSequence=needsAggregate||narrowTaskTable?++scopeReadSequence.current:scopeReadSequence.current;const epoch=owner.current?.epoch,retained=volatilePending.current.get(key);if(epoch!==undefined)readOwner={key,epoch};const owns=()=>id===generation.current&&readToken===readFence.current&&owner.current?.key===key&&owner.current.epoch===epoch;if(owns()&&epoch!==undefined&&directTaskRequired){const binding={key,epoch,taskId:directTaskId,path,navigation:detailNav};if(detailBindingCurrent(binding))setDetailLoadNotice({...binding,phase:'checking'});}if(retained){pending.current=retained;setUncertain(true);}const recovered=readPending(localStorage,key);if(retained&&recovered&&JSON.stringify(retained)!==JSON.stringify(recovered))throw Error('Pending request changed; reconciliation is required.');const marker=retained&&!recovered?readRecoveryMarker(localStorage,key):null,unsent=!!retained&&unsentPending.current.get(key)===retained.requestId;if(marker&&!unsent&&marker.requestId!==retained?.requestId)throw Error('Pending request changed; reconciliation is required.');if(marker&&!unsent)volatilePending.current.delete(key);pending.current=marker&&!unsent?null:retained??recovered;setUncertain(!!pending.current);setBootstrap(shell);if(owns()&&epoch!==undefined){const scope={ownerKey:key,ownerEpoch:epoch,generation:id};actionBootstrapRef.current=scope;setActionBootstrap(scope);}
    if(needsAggregate){const result=await getWorkspace(abort.signal);if(!owns()||readSequence!==scopeReadSequence.current)return;if(recoveryKey(result.session.workspaceId??result.session.mode,result.session.actor.id)!==key)throw Error('Account changed while loading workspace. Refresh to continue.');setData(result.data);setDataOwner(key);setDataKind('aggregate');setScopeFresh(true);if(observedTaskId&&(directTaskRequired||selectedRef.current===observedTaskId)&&!result.data.tasks.some(task=>task.id===observedTaskId)){markDetailUnavailable(JSON.stringify([key,observedTaskId]));if(directTaskRequired)detailMissing=true;}}else if(narrowTaskTable){const context=await getTaskContext(abort.signal);if(!owns()||readSequence!==scopeReadSequence.current)return;setData({...(context.access?{access:context.access}:{}),governance:[],teams:shell.teams,workstreams:shell.workstreams,members:context.members,projects:context.projects,tasks:[],links:[],updates:[],activity:[]});setDataOwner(key);setDataKind('context');setScopeFresh(true);}else{setData(null);setDataOwner(null);setDataKind(null);setScopeFresh(false);scopeFreshRef.current=false;}
    if(overviewRequired){const scopedOverview=await getOverview({weekStart:overviewWeek},abort.signal);if(!owns())return;setOverview(scopedOverview);setOverviewOwner(key);}else{setOverview(null);setOverviewOwner(null);}
    if(directTaskRequired&&detailMissing){if(detailNavigation.current!==detailNav||new URL(window.location.href).searchParams.get('task')!==directTaskId||window.location.pathname!==path)return;setScopedTaskDetail(null);setDetailOwner(null);setSelected(null);setDetailLoadNotice(previous=>previous&&detailBindingCurrent(previous)?{...previous,phase:'missing'}:previous);}else if(directTaskRequired){try{const detail=await getTaskDetail(directTaskId,abort.signal);if(!owns()||readSequence!==scopeReadSequence.current||detailNavigation.current!==detailNav||new URL(window.location.href).searchParams.get('task')!==directTaskId||window.location.pathname!==path)return;setScopedTaskDetail(detail);setDetailOwner(key);setSelected(detail.task.id);setDetailLoadNotice(previous=>previous&&detailBindingCurrent(previous)?null:previous);}catch(detailError){if(abort.signal.aborted||!owns()||readSequence!==scopeReadSequence.current||detailNavigation.current!==detailNav||new URL(window.location.href).searchParams.get('task')!==directTaskId||window.location.pathname!==path)return;if(detailError instanceof ApiError&&detailError.status===404){if(detailReadBase)markDetailUnavailable(detailReadBase);setScopedTaskDetail(null);setDetailOwner(null);setSelected(null);setDetailLoadNotice(previous=>previous&&detailBindingCurrent(previous)?{...previous,phase:'missing'}:previous);}else throw detailError;}}else{setScopedTaskDetail(null);setDetailOwner(null);}
   setLastSync(new Date().toISOString());syncedAt.current=Date.now();setError('');}
  catch(e){if(abort.signal.aborted||id!==generation.current||readToken!==readFence.current||(needsAggregate||narrowTaskTable||directTaskRequired)&&readSequence!==scopeReadSequence.current||readOwner&&(owner.current?.key!==readOwner.key||owner.current.epoch!==readOwner.epoch))return;if(e instanceof ApiError&&(e.status===401||e.status===403))invalidateSession(e,detailReadBase);else{setDetailLoadNotice(previous=>previous&&detailBindingCurrent(previous)?{...previous,phase:'failed'}:previous);setError(e instanceof Error?e.message:tr("โหลดข้อมูลไม่สำเร็จ"));}}
  finally{if(id===generation.current){setBooting(false);setRefreshing(false);}}
 },[aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired,directTaskId,path,tr,publishSession,markDetailUnavailable,invalidateSession,invalidateActionBootstrap,detailBindingCurrent]);
 const routeReadState=useRef<{path:string;mode:string;language:string}|null>(null);
 useEffect(()=>{
  const mode=aggregateRequired?'aggregate':narrowTaskTable?'context':'none';
  const previous=routeReadState.current;routeReadState.current={path,mode,language};
  const sharedNavigation=previous&&previous.path!==path&&previous.mode===mode&&previous.language===language;
  // Preserve fresh shared data on navigation; explicit Refresh and mutations always re-read.
  if(sharedNavigation&&actionBootstrapRef.current&&actionBootstrapRef.current.ownerKey===owner.current?.key&&actionBootstrapRef.current.ownerEpoch===owner.current?.epoch&&!overviewRequired&&!directTaskRequired&&syncedAt.current&&Date.now()-syncedAt.current<60_000){
   generation.current++;controller.current?.abort();setRefreshing(false);setOverview(null);setOverviewOwner(null);setScopedTaskDetail(null);setDetailOwner(null);return;
  }
  void refresh();
 },[path,refresh,language,aggregateRequired,narrowTaskTable,overviewRequired,directTaskRequired,activeHistoryRevision]);
 useEffect(()=>{setSelected(null);setEditor(null);},[path]);
 const loadAggregate=useCallback(async()=>{
  suspendTaskSurface();cancelExports();
  const id=generation.current,readToken=++readFence.current,detailNav=detailNavigation.current,readSequence=++scopeReadSequence.current,actorId=session?.actor.id,workspaceId=session?.workspaceId??session?.mode,snapshot=owner.current;scopeFreshRef.current=false;setScopeFresh(false);if(overviewRequired)setOverviewOwner(null);
  const currentRead=()=>!!snapshot&&id===generation.current&&readToken===readFence.current&&readSequence===scopeReadSequence.current&&owner.current?.key===snapshot.key&&owner.current.epoch===snapshot.epoch;
  const detailBinding:DetailLoadBinding|null=snapshot&&directTaskRequired?{key:snapshot.key,epoch:snapshot.epoch,taskId:directTaskId,path,navigation:detailNav}:null;
  const currentDetail=()=>!!detailBinding&&currentRead()&&detailBindingCurrent(detailBinding);
  if(detailBinding){detailFreshRef.current=false;setDetailOwner(null);detailAggregateBases.current.add(JSON.stringify([detailBinding.key,detailBinding.taskId]));setDetailLoadNotice({...detailBinding,phase:'checking'});}
  setAggregatePending(true);try{
  let result:Awaited<ReturnType<typeof getWorkspace>>;try{result=await getWorkspace();}catch(e){if(!currentRead())throw new StaleWorkspaceRead(language);throw e;}
  // Callers must not prepare or persist an import from an obsolete read either.
  if(!currentRead())throw new StaleWorkspaceRead(language);
  if(!snapshot||snapshot.key!==recoveryKey(workspaceId??'',actorId??'')||result.session.actor.id!==actorId||(result.session.workspaceId??result.session.mode)!==workspaceId)throw Error(language==='th'?'ข้อมูลพื้นที่ทำงานเปลี่ยนระหว่างโหลดไฟล์ กรุณาเลือกไฟล์อีกครั้ง':'Workspace changed while loading import data. Select the file again.');
  setData(result.data);setDataOwner(recoveryKey(result.session.workspaceId??result.session.mode,result.session.actor.id));setDataKind('aggregate');setScopeFresh(true);publishSession(result.session);
  if(overviewRequired)void (async()=>{try{const overview=await getOverview({weekStart:bangkokWeekStart(new Date())});if(currentRead()){setOverview(overview);setOverviewOwner(snapshot!.key);}}catch(e){if(!currentRead())return;if(e instanceof ApiError&&(e.status===401||e.status===403))invalidateSession(e);else setError(e instanceof Error?e.message:'Could not load overview');}})();
  if(detailBinding&&currentDetail()){const base=JSON.stringify([snapshot.key,directTaskId]);if(!result.data.tasks.some(task=>task.id===directTaskId)){markDetailUnavailable(base);setScopedTaskDetail(null);setDetailOwner(null);setDetailLoadNotice({...detailBinding,phase:'missing'});}else{void (async()=>{try{const detail=await getTaskDetail(directTaskId);if(!currentDetail())return;setScopedTaskDetail(detail);setDetailOwner(snapshot.key);setSelected(detail.task.id);setDetailLoadNotice(null);}catch(e){if(!currentDetail())return;if(e instanceof ApiError&&(e.status===401||e.status===403))invalidateSession(e,base);else if(e instanceof ApiError&&e.status===404){markDetailUnavailable(base);setScopedTaskDetail(null);setDetailOwner(null);setDetailLoadNotice({...detailBinding,phase:'missing'});}else setDetailLoadNotice({...detailBinding,phase:'failed'});}})();}}
  return result.data;
  }catch(e){if(detailBinding&&currentDetail())setDetailLoadNotice({...detailBinding,phase:'failed'});throw e;}
  finally{if(readSequence===scopeReadSequence.current)setAggregatePending(false);}
 },[session?.actor.id,session?.mode,session?.workspaceId,language,publishSession,directTaskRequired,directTaskId,overviewRequired,path,markDetailUnavailable,invalidateSession,cancelExports,suspendTaskSurface,detailBindingCurrent]);
 async function openNewTask(){const snapshot=owner.current,id=generation.current,nav=detailNavigation.current,locationAtStart=window.location.pathname+window.location.search,current=()=>!!snapshot&&owner.current?.key===snapshot.key&&owner.current.epoch===snapshot.epoch&&generation.current===id&&detailNavigation.current===nav&&window.location.pathname+window.location.search===locationAtStart;try{if(path==='/'||!data||dataOwner!==owner.current?.key||!scopeFreshRef.current)await loadAggregate();if(current()){detailNavigation.current++;if(directTaskRequired){clearTaskParam();setSelected(null);}setEditor('new');}}catch(e){if(current()&&!(e instanceof StaleWorkspaceRead))setError(e instanceof Error?e.message:tr("โหลดข้อมูลไม่สำเร็จ"));}}
 useEffect(()=>{if(directTaskRequired)setSelected(scopedTaskDetail?.task.id===directTaskId?directTaskId:null);},[directTaskId,directTaskRequired,scopedTaskDetail]);
 useEffect(()=>{const check=()=>{if(document.visibilityState==='visible'&&Date.now()-syncedAt.current>60_000)void refresh();};window.addEventListener('focus',check);window.addEventListener('online',check);return()=>{window.removeEventListener('focus',check);window.removeEventListener('online',check);};},[refresh]);
 useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),5000);return()=>clearTimeout(timer);},[toast]);
 useEffect(()=>{if(!session)return;const keydown=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setSearchOpen(true);}};window.addEventListener('keydown',keydown);return()=>window.removeEventListener('keydown',keydown);},[session]);
 async function mutate(command:Command,requestId?:string,options?:MutateOptions,draftGuard?:()=>boolean,prepareDraft?:()=>void,detailGuarded=false):Promise<CommandResult>{
  if(!session)throw Error(tr("กรุณาเข้าสู่ระบบ"));
  if(isProjectReplan(command))throw Error(language==='th'?'ยังสร้าง Replan ไม่ได้ระหว่างตรวจสอบการกู้ผลคำขอ':'Project Replan is unavailable while request recovery is verified.');
  if(!navigator.locks)throw Error('This browser cannot safely coordinate pending requests. Use a browser with Web Locks support.');
  const key=recoveryKey(session.workspaceId??session.mode,session.actor.id),snapshot=owner.current,intended=pending.current,scopeGuard=options?.scopeGuard,guard=scopeGuard?()=>scopeGuard()&&(!draftGuard||draftGuard()):draftGuard;
  if(!snapshot||snapshot.key!==key||guard&&!guard()||detailGuarded&&!draftGuard||!detailGuarded&&(requestId?.startsWith('detail_')||intended?.requestId.startsWith('detail_')))throw Error('Account or access changed while saving. The request was not sent.');
  return navigator.locks.request(key,async()=>{
   if(owner.current?.epoch!==snapshot.epoch||owner.current.key!==key||guard&&!guard())throw Error('Account or access changed while saving. The request was not sent.');
   const stored=readPending(localStorage,key),retained=volatilePending.current.get(key)??intended;
   if(options?.expectedPending&&JSON.stringify(stored)!==JSON.stringify(options.expectedPending))throw Error('The original pending request changed. Its result requires review.');
   if(!detailGuarded&&(stored?.requestId.startsWith('detail_')||retained?.requestId.startsWith('detail_')))throw Error('Open the Task Detail to review and retry this request.');
   if(retained&&stored&&JSON.stringify(retained)!==JSON.stringify(stored))throw Error('Pending request changed; reconciliation is required.');
   const marker=retained&&!stored?readRecoveryMarker(localStorage,key):null,unsent=!!retained&&unsentPending.current.get(key)===retained.requestId;
   if(marker&&!unsent){if(marker.requestId!==retained?.requestId)throw Error('Pending request changed; reconciliation is required.');volatilePending.current.delete(key);pending.current=null;setUncertain(false);const message=language==='th'?'ได้รับผลตอบกลับของคำขอเดิมแล้ว โปรดรีเฟรชเพื่อตรวจข้อมูล':'A response to the previous request was accepted. Refresh to review the result.';setError(message);throw Error(message);}
   if(retained&&!stored)persistPending(localStorage,key,retained);
   if(retained)volatilePending.current.delete(key);pending.current=retained??stored;if(guard&&!guard())throw Error('Account or access changed while saving. The request was not sent.');if(prepareDraft&&pending.current)throw Error('Resolve the pending request before saving another change.');prepareDraft?.();return mutateLocked(command,key,snapshot.epoch,requestId,options,guard);
  });
 }
 async function checkReplanReceipt(){
  const snapshot=owner.current,original=pending.current,readGeneration=generation.current;
  if(!snapshot||!original||!isProjectReplan(original.command)||!navigator.locks||checkingReplan)return;
  const owns=()=>owner.current?.key===snapshot.key&&owner.current.epoch===snapshot.epoch&&generation.current===readGeneration;
  setCheckingReplan(true);setError('');
  try{
   await navigator.locks.request(snapshot.key,async()=>{
    if(!owns())throw Error('Account or access changed. Check the original request again.');
    const saved=readPending(localStorage,snapshot.key);
    if(!saved||JSON.stringify(saved)!==JSON.stringify(original)||JSON.stringify(pending.current)!==JSON.stringify(original))throw Error('The original pending request cannot be verified.');
    const response=await api<unknown>('/api/replan/receipt',{method:'POST',headers:{'X-CSRF-Token':owner.current!.session.csrf},body:JSON.stringify(original)});
    if(!owns())throw Error('Account or access changed. Check the original request again.');
    const result=await verifyReplanReceipt({workspaceId:snapshot.session.workspaceId??snapshot.session.mode,actorId:snapshot.session.actor.id},original,response);
    if(!owns())throw Error('Account or access changed. Check the original request again.');
    if(!result){setError(language==='th'?'ยังไม่พบผลที่ยืนยันได้ คำขอยังคงรอผล':'No verified result is available; the request remains pending.');return;}
    if(JSON.stringify(readPending(localStorage,snapshot.key))!==JSON.stringify(original)||JSON.stringify(pending.current)!==JSON.stringify(original))throw Error('The original pending request changed.');
    setError(language==='th'?'พบผลคำขอที่ตรงกันแล้ว คำขอนี้ยังคงรอตรวจสอบ เพราะยังไม่ได้ยืนยันว่าการส่งคำขอก่อนหน้าสิ้นสุดทั้งหมด':'A matching result was found. This request remains pending because earlier attempts have not been confirmed as finished.');
   });
  }catch(e){if(owns())setError(e instanceof Error?e.message:'The request result could not be verified.');}
  finally{setCheckingReplan(false);}
 }
 function mutateProject(command:Command,requestId?:string,options?:MutateOptions):Promise<CommandResult>{
  const snapshot=owner.current,revision=scopeReadSequence.current,aggregate=dataKind==='aggregate';
  const current=()=>{const live=owner.current;return !!snapshot&&!!live&&live.key===snapshot.key&&live.epoch===snapshot.epoch&&aggregate&&scopeFreshRef.current&&scopeReadSequence.current===revision;};
  if(!current())return Promise.reject(Error('Project access is refreshing. Try again after data is current.'));
  return mutate(command,requestId,options,current);
 }
 function mutateDraft(lease:DraftLease|null,command:Command,requestId:string,valid:()=>boolean,prepare?:()=>void):Promise<CommandResult>{const revision=draftScopeRevision(),guard=()=>!!lease&&!!draftVault?.isActive(lease)&&canUseDraftScope(lease)&&draftScopeRevision()===revision&&valid();return mutate(command,requestId,undefined,guard,prepare);}
 async function retryDraftAttempt(lease:DraftLease|null,requestId:string,valid:(command:Command)=>boolean):Promise<void>{const original=pending.current;if(!lease||!draftVault?.isActive(lease)||!canUseDraftScope(lease)||!original||original.requestId!==requestId||!valid(original.command))throw Error('The original request or its permission is unavailable. Refresh and review it before continuing.');const same=()=>pending.current?.requestId===requestId&&JSON.stringify(pending.current.command)===JSON.stringify(original.command)&&valid(original.command);await mutateDraft(lease,original.command,requestId,same);}
 function hasPendingDraftRequest(lease:DraftLease|null):boolean{if(!lease||!draftVault?.isActive(lease)||!canUseDraftScope(lease))return true;const key=recoveryKey(lease.identity.scope,lease.identity.actorId);try{return !!pending.current||!!volatilePending.current.get(key)||!!readPending(localStorage,key);}catch{return true;}}
 async function unlockDraftAttempt(lease:DraftLease|null,valid:()=>boolean,unlock:()=>void):Promise<void>{if(!lease||!navigator.locks)throw Error('The draft cannot be unlocked safely.');const revision=draftScopeRevision(),key=recoveryKey(lease.identity.scope,lease.identity.actorId),guard=()=>!!draftVault?.isActive(lease)&&canUseDraftScope(lease)&&draftScopeRevision()===revision&&valid();if(!guard())throw Error('Account or access changed. Review the draft again.');await navigator.locks.request(key,()=>{if(!guard())throw Error('Account or access changed. Review the draft again.');if(hasPendingDraftRequest(lease))throw Error('Resolve the pending request before unlocking this draft.');unlock();});}
 async function mutateLocked(command:Command,key:string,epoch:number,requestId?:string,options?:MutateOptions,draftGuard?:()=>boolean):Promise<CommandResult>{
  const owns=()=>owner.current?.epoch===epoch&&owner.current.key===key;
  if(!owns()||draftGuard&&!draftGuard())throw Error('Account or access changed while saving. The request was not sent.');
  if(flight.current)throw Error(tr("มีคำขอกำลังบันทึกอยู่"));
  if(requestId&&pending.current&&pending.current.requestId!==requestId)throw Error('Resolve the pending request before resuming this import.');
  if(pending.current&&JSON.stringify(pending.current.command)!==JSON.stringify(command))throw Error(tr("คำขอก่อนหน้ายังไม่ทราบผล โปรดลองคำขอเดิมก่อนทำการแก้ไขอื่น"));
  const recovering=!!pending.current,envelope=pending.current??{requestId:requestId??crypto.randomUUID(),command};
  parseEnvelope(envelope);if(!recovering)unsentPending.current.set(key,envelope.requestId);
  try{persistPending(localStorage,key,envelope);}catch(e){pending.current=envelope;volatilePending.current.set(key,envelope);setUncertain(true);throw e;}
  pending.current=envelope;const token=Symbol('command');flight.current=token;setBusy(true);setError('');
  const clearOwned=(state:RecoveryResolution='shape-acknowledged')=>{if(readPending(localStorage,key)?.requestId!==envelope.requestId)throw Error('Pending request changed; reconciliation is required.');clearPending(localStorage,key,envelope.requestId,state);volatilePending.current.delete(key);pending.current=null;setUncertain(false);};
  const retain=()=>{pending.current=envelope;setUncertain(true);try{const marker=readRecoveryMarker(localStorage,key);if(marker){if(marker.requestId!==envelope.requestId)throw Error('Pending request changed; reconciliation is required.');volatilePending.current.delete(key);pending.current=null;setUncertain(false);return;}persistPending(localStorage,key,envelope);volatilePending.current.delete(key);}catch{volatilePending.current.set(key,envelope);}};
  try{
   if(draftGuard&&!draftGuard())throw Error('Account or access changed before sending. The original request remains pending.');
   unsentPending.current.delete(key);
   const response=await sendCommand(envelope,owner.current!.session.csrf,{integrationSecret:options?.integrationSecret,scimToken:options?.scimToken});
   if(!owns())throw Error('Account changed while saving. The original request remains pending.');
   clearOwned();setToast(tr("บันทึกแล้ว"));
   if(!options?.deferRefresh)await refresh();
   if(!owns())throw Error('Account changed while saving. Review the original account before continuing.');
   return response.result;
  }catch(e){
   if(!owns())throw Error('Account changed while saving. Review the original account before continuing.',{cause:e});
   const maybeCommitted=recovering||!(e instanceof ApiError)||(e.outcome!=='not_committed'&&(e.outcome==='unknown'||e.status>=500||e.code==='INVALID_RESPONSE'));
   if(maybeCommitted){retain();}else{
    try{clearOwned('first-rejected');}catch(clearError){retain();setError(clearError instanceof Error?clearError.message:tr("ยังยืนยันผลการบันทึกไม่ได้"));throw clearError;}
   }
   setError(e instanceof Error?e.message:tr("ยังยืนยันผลการบันทึกไม่ได้"));
   if(!options?.deferRefresh&&e instanceof ApiError&&(e.code==='CONFLICT'||e.status===401||e.status===403))await refresh();
   throw e;
  }finally{if(owns()&&flight.current===token){flight.current=null;setBusy(false);}}
 }
 async function logout(){if(!session)return;const snapshot=owner.current;
  let unresolved=true;
  try{const scope=session.workspaceId??session.mode,actor=session.actor.id;
   const classicKey=`pm:kpi:pending:${location.origin}:${scope}:${actor}`;
   unresolved=!!pending.current||!!readPending(localStorage,recoveryKey(scope,actor))||
    !!createRecoveryJournal(localStorage,kpiPeriodRecoveryKey(scope,actor),parseKpiPeriodEnvelope).read()||
    !!createRecoveryJournal(localStorage,bauRecoveryKey(scope,actor),parseBauEnvelope).read()||
    hasUnresolvedClassicKpiRecovery(localStorage,classicKey);
  }catch{/* Cannot prove that no pending write exists. */}
  if(unresolved&&!window.confirm(tr("ยังมีคำขอที่ไม่ทราบผล ควรตรวจสอบคำขอเดิมก่อน ออกจากระบบตอนนี้หรือไม่?")))return;
  const periodDraftCount=periodDraftMemory?.count({workspaceId:session.workspaceId??session.mode,actorId:session.actor.id})??0;
  if(periodDraftCount&&!window.confirm(language==='th'?'การออกจากระบบจะลบฉบับร่าง KPI รายงวดที่เก็บไว้ในหน้านี้ คำขอที่ส่งแล้วจะยังรอผล ต้องการออกจากระบบหรือไม่?':'Signing out will discard KPI period drafts kept in this page. Submitted requests remain pending. Sign out?'))return;
  invalidateActionBootstrap();generation.current++;controller.current?.abort();setRefreshing(false);
   try{await api('/api/auth/logout',{method:'POST',headers:{'X-CSRF-Token':session.csrf},body:'{}'});if(!snapshot||owner.current?.epoch!==snapshot.epoch)return;window.google?.accounts.id.disableAutoSelect();clearKpiSessions();setDetailInstance(value=>value+1);publishSession(null);setUncertain(false);setBootstrap(null);setData(null);setDataOwner(null);setOverview(null);setOverviewOwner(null);setScopedTaskDetail(null);setDetailOwner(null);setSelected(null);setEditor(null);setSearchOpen(false);setError('');}
  catch(e){if(snapshot&&owner.current?.epoch===snapshot.epoch)setError(e instanceof Error?e.message:tr("ออกจากระบบไม่สำเร็จ"));}
 }
 function chooseTheme(value:ThemePreference){setThemePreference(value);localStorage.setItem('pm-theme',value);}
 function toggleTheme(){chooseTheme(dark?'light':'dark');}
 function clearTaskParam(){const url=new URL(window.location.href);if(!url.searchParams.has('task'))return;url.searchParams.delete('task');window.history.replaceState(null,'',url.pathname+url.search+url.hash);}
 function closeTaskDetail(){detailNavigation.current++;clearTaskParam();setSelected(null);}
 async function openEditorFromDetail(value:string){
  const snapshot=owner.current,id=generation.current,nav=detailNavigation.current,locationAtStart=window.location.pathname+window.location.search;
  const current=()=>!!snapshot&&owner.current?.key===snapshot.key&&owner.current.epoch===snapshot.epoch&&generation.current===id&&detailNavigation.current===nav&&window.location.pathname+window.location.search===locationAtStart;
  try{
   if(!data||dataOwner!==owner.current?.key)await loadAggregate();
   if(!current())return;
   // Keep the editor suspended until the refresh after leaving the scoped detail URL.
   if(directTaskRequired){scopeFreshRef.current=false;setScopeFresh(false);}
   detailNavigation.current++;setEditor(value);setSelected(null);clearTaskParam();
  }catch(e){if(current()&&!(e instanceof StaleWorkspaceRead))setError(e instanceof Error?e.message:'Could not load workspace');}
 }
 function openTask(id:string){
  detailNavigation.current++;
  // Task drawers on task surfaces are scoped by URL identity so list opens and deep links share one read path.
  if(path==='/'||path==='/tasks'||path==='/mine'||path==='/reviews'){const url=new URL(window.location.href);url.searchParams.set('task',id);window.history.pushState(null,'',url.pathname+url.search+url.hash);return;}
  setSelected(id);
 }
 const ownerKey=session?recoveryKey(session.workspaceId??session.mode,session.actor.id):null,bootstrapKey=bootstrap?recoveryKey(bootstrap.session.workspaceId??bootstrap.session.mode,bootstrap.session.actor.id):null;
 const safeData=ownerKey&&dataOwner===ownerKey?data:null,safeOverview=ownerKey&&overviewOwner===ownerKey?overview:null,safeDetail=ownerKey&&detailOwner===ownerKey?scopedTaskDetail:null;
 const currentDetailNotice=directTaskRequired&&detailLoadNotice&&detailLoadNotice.key===ownerKey&&detailLoadNotice.epoch===owner.current?.epoch&&detailLoadNotice.taskId===directTaskId&&detailLoadNotice.path===path&&detailLoadNotice.navigation===detailNavigation.current?detailLoadNotice:null;
 const aggregateKnown=scopeFresh&&dataKind==='aggregate'&&!!safeData,freshDirectTask=aggregateKnown?safeData.tasks.find(t=>t.id===directTaskId):undefined;
 const activeTask=directTaskRequired?(safeDetail?.task.id===directTaskId&&(!aggregateKnown||freshDirectTask)?freshDirectTask??safeDetail.task:undefined):(scopeFresh?safeData?.tasks.find(t=>t.id===selected):undefined);
 const priorDetail=safeDetail&&safeDetail.task.id===activeTask?.id?safeDetail:undefined,manager=!!session&&!!safeData&&!!freshDirectTask&&clientCanManageTask(safeData,session,freshDirectTask),editable=!!freshDirectTask&&!!session&&(freshDirectTask.ownerId===session.actor.id||manager);
 const currentDetail=priorDetail&&aggregateKnown?{...priorDetail,capabilities:{manage:priorDetail.capabilities.manage&&manager,edit:priorDetail.capabilities.edit&&editable,review:priorDetail.capabilities.review&&manager}}:priorDetail;
 const detailScope=JSON.stringify([bootstrap?.actorScope,currentDetail?.capabilities,currentDetail?.parent?.id,currentDetail?.children.map(row=>row.id).sort(),currentDetail?.related.map(row=>row.id).sort(),currentDetail?.members.map(row=>row.id).sort()]);
 const effectiveDetailManager=currentDetail?.capabilities.manage??!!(session&&safeData&&activeTask&&clientCanManageTask(safeData,session,activeTask)),effectiveDetailEdit=currentDetail?.capabilities.edit??!!(session&&activeTask&&(effectiveDetailManager||activeTask.ownerId===session.actor.id)),effectiveDetailReview=effectiveDetailManager&&(currentDetail?.capabilities.review??true);
 const detailAuthorizationScope=JSON.stringify([bootstrap?.actorScope,{manage:effectiveDetailManager,edit:effectiveDetailEdit,review:effectiveDetailReview}]);
 const activeEpoch=owner.current?.epoch??-1;
 const activeDetail:DetailActive|null=!booting&&session&&bootstrap&&bootstrapKey===ownerKey&&activeTask&&(safeData||safeDetail)?{base:JSON.stringify([ownerKey,activeTask.id]),scope:detailScope,authorizationScope:detailAuthorizationScope,generation:generation.current,revision:scopeReadSequence.current,epoch:activeEpoch,aggregateFresh:aggregateKnown,aggregateCurrent:()=>scopeFreshRef.current&&dataKind==='aggregate'&&owner.current?.key===ownerKey,canInteract:()=>owner.current?.key===ownerKey&&(directTaskRequired?detailFreshRef.current:scopeFreshRef.current),ownerStillCurrent:()=>owner.current?.key===ownerKey&&owner.current.epoch===activeEpoch,pending:uncertain?pending.current:null,guardedMutate:(command,requestId,options,guard,prepare)=>mutate(command,requestId,options,guard,prepare,true),props:{session,mutate,refresh,busy:busy||unsupported,onOpenTask:openTask,data:aggregateKnown?safeData??undefined:undefined,loadData:loadAggregate,task:activeTask,scoped:currentDetail,onAddSubtask:()=>void openEditorFromDetail('subtask:'+activeTask.id),onClose:closeTaskDetail,onEdit:()=>void openEditorFromDetail(activeTask.id)}}:null;
 if(booting)return <><div className="app-loading"><span className="brand-mark"/><p>{tr("กำลังเปิดพื้นที่ทำงาน…")}</p></div><OwnedTaskDetails key={detailInstance} active={null} gapVersions={detailGapVersions} usedAggregate={recordDetailAggregate} onAccessUnavailable={markDetailUnavailable}/></>;
 if(!bootstrap||!session||bootstrapKey!==ownerKey)return <><div>{draftVolatile&&<div className="warning-banner" role="status">{language==='th'?'มีฉบับร่างในแท็บนี้ที่ยังเก็บลงเบราว์เซอร์ไม่ได้ การรีโหลดหรือปิดแท็บอาจทำให้ข้อมูลสูญหาย':'A draft in this tab could not be stored. Reloading or closing the tab may lose it.'}</div>}<Login onAuthenticated={refresh} initialError={error}/></div><OwnedTaskDetails key={detailInstance} active={null} gapVersions={detailGapVersions} usedAggregate={recordDetailAggregate} onAccessUnavailable={markDetailUnavailable}/></>;
 // Keep the authenticated shell mounted while route-specific reads are pending or unavailable.
 const currentOwnerKey=ownerKey!,editorScopeReady=!!safeData&&scopeFresh;
 const readScopeCurrent=()=>!!actionBootstrap&&actionBootstrapRef.current===actionBootstrap&&owner.current?.key===currentOwnerKey&&owner.current.epoch===activeEpoch;
 const topbarReady=!!actionBootstrap&&!refreshing&&readScopeCurrent();
 const topbarScope={token:actionBootstrap?JSON.stringify([currentOwnerKey,activeEpoch,actionBootstrap.generation]):null,ready:topbarReady,refreshing,isCurrent:()=>topbarReady&&readScopeCurrent(),isOwnerCurrent:()=>owner.current?.key===currentOwnerKey&&owner.current.epoch===activeEpoch,onRetry:()=>void refresh()};
 const kpiRecoveryScope:KpiPeriodScope={ready:topbarReady,generation:actionBootstrap?.generation??-1,fingerprint:JSON.stringify(bootstrap.actorScope),isCurrent:()=>topbarReady&&readScopeCurrent()};
 const kpiPeriodScope:KpiPeriodScope={...kpiRecoveryScope,isCurrent:()=>kpiRecoveryScope.isCurrent()&&window.location.pathname==='/kpi/periods'};
 // Bind exports to the render that supplied their rows, filters and lookup data.
 const exportRevision=scopeReadSequence.current,exportReady=!!actionBootstrap&&!refreshing&&(path==='/'?!!safeOverview:!!safeData&&scopeFresh);
 const fileOwnerCurrent=()=>exportReady&&readScopeCurrent()&&window.location.pathname===path;
 const fileRenderCurrent=()=>fileOwnerCurrent()&&scopeReadSequence.current===exportRevision&&(path==='/'||scopeFreshRef.current);
 const exportScope:ExportScope={ready:exportReady,captureFileScope:()=>fileRenderCurrent()?{isCurrent:fileOwnerCurrent,revision:()=>scopeReadSequence.current}:null,acquire:()=>{
  const controller=new AbortController(),current=()=>!controller.signal.aborted&&fileRenderCurrent();
  if(!current())return null;
  exportJobs.current.add(controller);
  const release=()=>{exportJobs.current.delete(controller);};
  const lease={signal:controller.signal,isCurrent:current,assertCurrent:()=>{if(!current())throw Error('Export scope changed');},cancel:()=>{release();controller.abort();},release};
  if(!current()){lease.cancel();return null;}return lease;
 }};
 const routeDataUnavailable=(dataRequired&&!safeData)||(!!editor&&!!safeData&&!scopeFresh)||(path==='/projects'&&!aggregateKnown)||(overviewRequired&&!safeOverview);
 const page=PAGES[path],baseProps:Omit<ViewProps,'data'>={session,mutate,refresh,busy:busy||unsupported,onOpenTask:openTask},props:ViewProps|null=safeData?{data:safeData,...baseProps}:null,editorProps=props;const editingTask=safeData?.tasks.find(t=>t.id===editor),parentTask=editor?.startsWith('subtask:')?safeData?.tasks.find(t=>t.id===editor.slice(8)):undefined;
 const taskRevision=scopeReadSequence.current,taskReady=!!safeData&&scopeFresh&&!refreshing&&!aggregatePending&&readScopeCurrent();
 const taskScope:TaskSurfaceScope={ready:taskReady,version:JSON.stringify([currentOwnerKey,activeEpoch,actionBootstrap?.generation??null,taskRevision]),isCurrent:()=>taskReady&&scopeFreshRef.current&&readScopeCurrent()&&scopeReadSequence.current===taskRevision&&window.location.pathname===path,canRestoreDialog:()=>{const active=document.activeElement;return !active||active===document.body||active===document.documentElement||!!taskRegionRef.current?.contains(active)||!!document.querySelector('[data-testid="task-scope-state"]')?.contains(active);},waitForRead:waitForTaskRead};
 const taskMutate:ViewProps['mutate']=(command,requestId,options)=>mutate(command,requestId,options,taskScope.isCurrent);
 const taskProps:ViewProps|null=props?{...props,mutate:taskMutate,onOpenTask:id=>{if(taskScope.isCurrent())openTask(id);}}:null;
 const target=editingTask??parentTask,canOpenEditor=editor==='new'||!!target&&!!safeData&&(target.ownerId===session.actor.id||clientCanManageTask(safeData,session,target));
 return <><ExportScopeContext.Provider value={exportScope}><div className="workspace-layout"><a href="#main-content" className="skip-link">{tr("ข้ามไปเนื้อหา")}</a><Sidebar open={open} setOpen={setOpen}><SidebarBody className="justify-between gap-8 border-r border-neutral-200 dark:border-neutral-700"><Navigation session={session} path={path} actorScope={bootstrap.actorScope} onLogout={()=>void logout()}/></SidebarBody></Sidebar>
  <div className="main-column"><header className="topbar"><div className="breadcrumb"><img className="scd-header-logo" src="/brand/scd-horizontal.png" alt="Supply Chain Development" width="2126" height="364"/><ChevronRight size={13}/><span>{page?.label??'NOT FOUND'}</span></div><div className="topbar-right"><button className="icon-button global-search-trigger" aria-label={language==='th'?'ค้นหาในพื้นที่ทำงาน':'Search workspace'} title={language==='th'?'ค้นหาในพื้นที่ทำงาน (Ctrl/⌘ K)':'Search workspace (Ctrl/⌘ K)'} onClick={()=>setSearchOpen(true)}><Search size={18}/></button><Notifications key={`${currentOwnerKey}:${activeEpoch}`} session={session} mutate={mutate} busy={busy||unsupported} scope={topbarScope}/><LanguageToggle/>{safeData&&<span className="team-count"><UsersRound size={15}/>{safeData.members.filter(m=>m.active).length}{tr(" คน")}</span>}<button className="icon-button" aria-label={dark?tr("ใช้ธีมสว่าง"):tr("ใช้ธีมมืด")} onClick={toggleTheme}>{dark?<Sun size={18}/>:<Moon size={18}/>}</button><AccountMenu name={session.actor.name} theme={themePreference} onTheme={chooseTheme} onLogout={()=>void logout()} busy={busy}/></div></header>
   {session.mode==='demo'&&<div className="demo-ribbon"><span>DEMO</span>{tr("ข้อมูลสาธิตในเครื่อง · ไม่เชื่อมต่อ Google Sheets · ห้ามใช้บันทึกข้อมูลบริษัทจริง")}</div>}
   <main id="main-content" className="main-content"><div className="page-heading"><div><span className="eyebrow">{page?.label??'NOT FOUND'}</span><h1>{tr(page?.title) || tr("ไม่พบหน้านี้")}</h1><p>{tr(page?.subtitle)}</p></div><div className="page-actions"><button className="button secondary" onClick={()=>void refresh()} disabled={refreshing||busy}><RefreshCw size={16} className={refreshing?'spinning':''}/><span>{tr("รีเฟรช")}</span></button>{['/','/mine','/tasks'].includes(path)&&<button className="button primary" onClick={()=>{if(path==='/')void openNewTask();else if(taskScope.isCurrent())setEditor('new');}} disabled={busy||uncertain||unsupported||(path!=='/'&&!taskReady)||(routeDataUnavailable&&!(overviewRequired&&!editor))}><Plus size={17}/>{tr("สร้างงาน")}</button>}</div></div>
    {routeDataUnavailable&&<div className="app-loading" role="status" data-testid="route-data-state" ref={projectScopeStatusRef} tabIndex={-1}><span className="brand-mark"/><p>{refreshing||aggregatePending?(language==='th'?'กำลังโหลดข้อมูล…':'Loading data…'):error||tr("โหลดข้อมูลไม่สำเร็จ")}</p>{!refreshing&&!aggregatePending&&<button className="button secondary" onClick={()=>void refresh()}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}</div>}
    {currentDetailNotice&&currentDetailNotice.phase!=='missing'&&!safeDetail&&<div className="app-loading" role="status" data-testid="task-detail-scope-state"><span className="brand-mark"/><p>{currentDetailNotice.phase==='checking'?(language==='th'?'กำลังตรวจสอบสิทธิ์เข้าถึงงาน…':'Checking access to this task…'):(language==='th'?'ยังตรวจสอบสิทธิ์เข้าถึงงานไม่ได้':'Unable to check access to this task.')}</p><p>{language==='th'?'หากมีข้อมูลที่ยังไม่บันทึก การปิดหรือรีโหลดแท็บอาจทำให้สูญหาย':'If you have unsaved input, closing or reloading this tab may lose it.'}</p>{currentDetailNotice.phase==='failed'&&<button className="button secondary" onClick={()=>void refresh()}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}<button className="button secondary" onClick={closeTaskDetail}>{language==='th'?'ปิดรายละเอียดงาน':'Close task details'}</button></div>}
    {directTaskRequired&&!refreshing&&!aggregatePending&&!safeDetail&&(!currentDetailNotice||currentDetailNotice.phase==='missing')&&<div className="warning-banner" role="status" data-testid="entity-unavailable">{language==='th'?'ไม่สามารถเปิดงานนี้ได้: งานอาจถูกลบหรือคุณไม่มีสิทธิ์เข้าถึง':'Task unavailable: it may no longer exist or you may not have access.'}</div>}
    {editor&&editor!=='new'&&editorScopeReady&&!canOpenEditor&&<div className="warning-banner" role="status">{language==='th'?'ไม่สามารถเปิดฉบับร่างงานนี้ได้ งานอาจไม่พร้อมใช้งานหรือคุณไม่มีสิทธิ์':'This Task draft is unavailable because the Task or permission is unavailable.'}</div>}
    {safeData?.capacity?.warnings.map(warning=><div className="warning-banner" role="alert" key={warning}>{warning}</div>)}
    {unsupported&&<div className="warning-banner" role="alert">{language==='en'?'Read-only compatibility mode: this browser does not support Web Locks. Use a current supported browser to save changes.':'โหมดอ่านอย่างเดียว: เบราว์เซอร์นี้ไม่รองรับ Web Locks กรุณาใช้เบราว์เซอร์ที่รองรับเพื่อบันทึกข้อมูล'}</div>}
    {error&&<div className="error-banner global-error" role="alert"><AlertCircle size={18}/><span>{tr(error)}</span></div>}
    {uncertain&&<div className="warning-banner"><strong>{tr("ยังไม่ยืนยันผลคำขอเดิม")}</strong><p>{pending.current&&isProjectReplan(pending.current.command)?(language==='th'?'ตรวจสอบผลคำขอเดิมได้ คำขอนี้ยังคงรอตรวจสอบแม้พบผลที่ตรงกัน':'Check for a matching result. This request remains pending even if a result is found.'):tr("ยังไม่ยืนยันผลคำขอเดิม อย่ารีเฟรชหรือปิดหน้านี้ ลองคำขอเดิมเมื่อที่เก็บข้อมูลในเบราว์เซอร์พร้อมใช้งาน และอย่าสร้างคำขอใหม่")}</p>{pending.current?.requestId.startsWith('detail_')&&<p>{language==='th'?'เปิดรายละเอียดงานเพื่อตรวจสิทธิ์และลองคำขอเดิม':'Open Task Detail to review access and retry the original request.'}</p>}{pending.current&&isProjectReplan(pending.current.command)?<button className="button secondary small-button" disabled={busy||checkingReplan} onClick={()=>void checkReplanReceipt()}>{language==='th'?'ตรวจผลคำขอ':'Check request result'}</button>:<button className="button secondary small-button" disabled={busy||!!pending.current?.requestId.startsWith('detail_')} onClick={()=>{if(pending.current)void mutate(pending.current.command).catch(()=>{});}}>{tr("ลองคำขอเดิมอีกครั้ง")}</button>}<code className="request-id">{pending.current?.requestId}</code></div>}
    {draftVolatile&&<div className="warning-banner" role="status">{language==='th'?'มีฉบับร่างในแท็บนี้ที่ยังเก็บลงเบราว์เซอร์ไม่ได้ การรีโหลดหรือปิดแท็บอาจทำให้ข้อมูลสูญหาย':'A draft in this tab could not be stored. Reloading or closing the tab may lose it.'}</div>}
    <KpiPeriodPendingRecovery key={kpiPeriodRecoveryKey(session.workspaceId??session.mode,session.actor.id)} session={session} scope={kpiRecoveryScope}/>
    {path==='/'&&<Dashboard key={currentOwnerKey} {...baseProps} overview={safeOverview} actorScope={bootstrap.actorScope} teams={bootstrap.teams} loadData={loadAggregate}/>} {path==='/actions'&&<ActionScopeGate scope={actionBootstrap} ownerKey={currentOwnerKey} ownerEpoch={activeEpoch} refreshing={refreshing} session={session} actorScope={bootstrap.actorScope} refreshKey={lastSync} onRetry={()=>void refresh()}/>}  {path==='/tasks'&&<TaskSectionNav active="tasks"/>} {path==='/tasks/recurring'&&<RecurringBau bootstrap={bootstrap} refreshKey={lastSync}/>} {(path==='/tasks'||path==='/mine')&&taskProps&&<TaskScopeGate key={`${currentOwnerKey}:${path}`} scope={taskScope} pending={refreshing||aggregatePending} regionRef={taskRegionRef} focusRef={taskFocusRef} onRetry={()=>void refresh()}><TaskList key={path} {...taskProps} mine={path==='/mine'} scope={taskScope} refreshKey={taskScope.version} loadAggregate={path==='/tasks'?loadAggregate:undefined}/></TaskScopeGate>} {path==='/projects'&&editorProps&&draftVault&&<Projects key={currentOwnerKey} {...editorProps} mutate={mutateProject} draftVault={draftVault} scopeFresh={aggregateKnown} scopeStatusRef={projectScopeStatusRef} scopeCurrent={canUseDraftScope} waitForScope={waitForDraftScope} attemptResolution={draftAttemptResolution} pendingRequestId={uncertain?pending.current?.requestId??null:null} requestPending={hasPendingDraftRequest} unlockDraft={unlockDraftAttempt} mutateDraft={mutateDraft} retryAttempt={retryDraftAttempt}/>} {path==='/outcomes'&&props&&<Outcomes {...props}/>} {path==='/portfolio'&&<VerifiedReadScopeGate scope={actionBootstrap} ownerKey={currentOwnerKey} ownerEpoch={activeEpoch} refreshing={refreshing} onRetry={()=>void refresh()} focusSelector=".portfolio-toolbar > p[role='status']" testId="read-scope-state" area="read"><Portfolio bootstrap={bootstrap} refreshKey={lastSync}/></VerifiedReadScopeGate>} {path==='/project-review'&&<VerifiedReadScopeGate scope={actionBootstrap} ownerKey={currentOwnerKey} ownerEpoch={activeEpoch} refreshing={refreshing} onRetry={()=>void refresh()} focusSelector=".project-review-workspace > p[role='status']" testId="read-scope-state" area="read"><ProjectReview bootstrap={bootstrap} refreshKey={lastSync} isScopeCurrent={readScopeCurrent}/></VerifiedReadScopeGate>} {path==='/fte'&&props&&<FteWorkspace {...props}/>} {path==='/reviews'&&props&&<Reviews {...props}/>} {path==='/governance'&&props&&<Governance {...props}/>} {path==='/kpi'&&<><KpiSectionNav active="current"/><Kpi dark={dark} language={language}/></>} {path==='/kpi/periods'&&periodDraftMemory&&<KpiPeriods bootstrap={bootstrap} refreshKey={lastSync} scope={kpiPeriodScope} refreshing={refreshing} memory={periodDraftMemory} regionRef={periodRegionRef} onRetry={()=>void refresh()}/>} {path==='/activity'&&props&&<ActivityLog {...props}/>} {path==='/settings'&&props&&<Settings {...props}/>} {!page&&<Empty title={tr("ไม่พบหน้านี้")} action={<Link href="/" className="button primary"><LayoutDashboard size={16}/>{tr("กลับภาพรวม")}</Link>}/>}
    <footer className="workspace-footer"><span><span className="status-dot"/> {session.mode==='demo'?tr("ข้อมูลสาธิตในเครื่อง"):'Supabase'}{tr(" · รีเฟรชตามคำขอ")}</span><span>{lastSync?tr("อัปเดตล่าสุด {0} · เวลาไทย",{"0":thaiTimestamp(lastSync)}):''}</span></footer>
   </main>
  </div>{toast&&<div className="toast" role="status"><CheckCircle2 size={18}/>{tr(toast)}</div>}
  {searchOpen&&<GlobalSearch key={`${currentOwnerKey}:${activeEpoch}`} open scope={topbarScope} onClose={()=>setSearchOpen(false)}/>}
   {editorProps&&draftVault&&editor&&canOpenEditor&&(editor==='new'||editingTask||parentTask)&&<Activity mode={editorScopeReady?'visible':'hidden'}><TaskEditor key={`${currentOwnerKey}:${editor}`} {...editorProps} draftVault={draftVault} scopeCurrent={canUseDraftScope} scopeRevision={draftScopeRevision} waitForScope={waitForDraftScope} attemptResolution={draftAttemptResolution} pendingRequestId={uncertain?pending.current?.requestId??null:null} requestPending={hasPendingDraftRequest} unlockDraft={unlockDraftAttempt} mutateDraft={mutateDraft} retryAttempt={retryDraftAttempt} task={editingTask} parentTask={parentTask} onClose={()=>setEditor(null)} onSaved={id=>{setEditor(null);setSelected(id);}}/></Activity>}
  </div></ExportScopeContext.Provider><OwnedTaskDetails key={detailInstance} active={activeDetail} gapVersions={detailGapVersions} usedAggregate={recordDetailAggregate} onAccessUnavailable={markDetailUnavailable}/></>;
}





