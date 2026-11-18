'use client';
import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {ArrowRight,CalendarRange,History,RefreshCw} from 'lucide-react';
import type {KpiPeriodCard,KpiPeriodDetail,KpiPeriodHistory,KpiPeriodRow} from '@/domain/kpi-period-view';
import type {KpiPeriodEditorContext,KpiEditorAmendment} from '@/domain/kpi-period-edit-view';
import type {WorkspaceBootstrap} from '@/lib/client';
import type {SessionInfo} from '@/domain/model';
import {KpiPeriodAction} from './kpi-period-submit';
import {KpiPeriodPendingRecovery} from './kpi-period-pending-recovery';
import {KpiPeriodScopeContext,useKpiPeriodScope,type KpiPeriodScope} from './kpi-period-scope';
import {KpiPeriodMeasurementForm} from './kpi-period-measurement';
import {KpiPeriodCreateForm} from './kpi-period-create';
import {KpiPeriodBackfillForm} from './kpi-period-backfill';
import {periodWorkflowKey,type PeriodDraftMemory} from './kpi-period-draft-memory';
import {useKpiPeriodDraft} from './use-kpi-period-draft';
import {getKpiPeriods,getKpiPeriod,getKpiPeriodHistory,getKpiPeriodEditor} from '@/lib/kpi-period-client';
import {useI18n} from '@/lib/i18n/provider';
import {Dialog} from '@/components/ui/dialog';
import {Empty,Field} from './shared';
import './kpi-periods.css';

export function KpiSectionNav({active}:{active:'current'|'periods'}){
 const {language}=useI18n(),th=language==='th';
 return <nav className="kpi-section-nav" aria-label={th?'มุมมอง KPI':'KPI sections'}>
  <Link href="/kpi" aria-current={active==='current'?'page':undefined}>{th?'KPI ปัจจุบัน':'Current KPI'}</Link>
  <Link href="/kpi/periods" aria-current={active==='periods'?'page':undefined}>{th?'ผลรายงวด':'Periods'}</Link>
 </nav>;
}

/** Retained data can keep editors mounted but is never exposed as a fresh read. */
function usePeriodRead<T>(key:string,read:((signal:AbortSignal)=>Promise<T>)|null,refreshKey?:string,retain=false,hasDirty?:()=>boolean){
 const scope=useKpiPeriodScope();
 type Snapshot={key:string;data:T|null;retained:T|null;retainedFingerprint:string|null;error:string;loading:boolean;scopeGeneration:number;scopeFingerprint:string;refreshKey?:string;attempt:number};
 const [result,setResult]=useState<Snapshot|null>(null);
 const [attempt,setAttempt]=useState(0),generation=useRef(0),retryFence=useRef(0);
 const renderedFence=retryFence.current;
 useEffect(()=>{
  const version=++generation.current,controller=new AbortController();
  const previousValue=(previous:Snapshot|null)=>{
   if(!retain||previous?.key!==key)return {value:null,fingerprint:null};
   if(hasDirty?.()&&previous.retained!==null)return {value:previous.retained,fingerprint:previous.retainedFingerprint};
   return previous.data!==null?{value:previous.data,fingerprint:previous.scopeFingerprint}:{value:previous.retained,fingerprint:previous.retainedFingerprint};
  };
  if(read&&scope.ready&&scope.isCurrent()){
   setResult(previous=>{const old=previousValue(previous);return {key,data:null,retained:old.value,retainedFingerprint:old.fingerprint,error:'',loading:true,scopeGeneration:scope.generation,scopeFingerprint:scope.fingerprint,refreshKey,attempt};});
   void read(controller.signal).then(data=>{
    if(!controller.signal.aborted&&generation.current===version&&scope.isCurrent())setResult(previous=>{const old=hasDirty?.()?previousValue(previous):{value:null,fingerprint:null};return {key,data,retained:old.value,retainedFingerprint:old.fingerprint,error:'',loading:false,scopeGeneration:scope.generation,scopeFingerprint:scope.fingerprint,refreshKey,attempt};});
   }).catch((error:unknown)=>{
    if(!controller.signal.aborted&&generation.current===version&&scope.isCurrent())setResult(previous=>{const old=previousValue(previous);return {key,data:null,retained:old.value,retainedFingerprint:old.fingerprint,error:error instanceof Error?error.message:'KPI periods unavailable',loading:false,scopeGeneration:scope.generation,scopeFingerprint:scope.fingerprint,refreshKey,attempt};});
   });
  }
  return()=>controller.abort();
 // The generation binds the read to the exact verified bootstrap; the callback carries that generation's guard.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[key,read,refreshKey,attempt,retain,scope.ready,scope.generation,scope.fingerprint]);
 const same=result?.key===key?result:null;
 const current=read&&scope.ready&&scope.isCurrent()&&same?.scopeGeneration===scope.generation&&same.scopeFingerprint===scope.fingerprint&&same.refreshKey===refreshKey&&same.attempt===attempt?same:null;
 const fresh=!!current&&current.data!==null&&!current.loading&&!current.error;
 const retained=retain?(hasDirty?.()&&same?.retained!==null&&same?.retained!==undefined?same.retained:same?.data??same?.retained??null):null;
 return {data:current?.data??null,retained,previous:retain?same?.retained??null:null,previousFingerprint:retain?same?.retainedFingerprint??null:null,error:current?.error??'',loading:read!==null&&scope.ready&&(current?.loading??true),isCurrent:()=>fresh&&scope.isCurrent()&&retryFence.current===renderedFence,retry:()=>{retryFence.current++;setAttempt(value=>value+1);}};
}
const number=(value:number|null,language:string)=>value===null?'—':new Intl.NumberFormat(language==='th'?'th-TH':'en-US',{maximumFractionDigits:2}).format(value);

export function KpiPeriods({bootstrap,refreshKey,scope,refreshing,memory,regionRef,onRetry}:{bootstrap:WorkspaceBootstrap;refreshKey?:string;scope:KpiPeriodScope;refreshing:boolean;memory:PeriodDraftMemory;regionRef:RefObject<HTMLDivElement|null>;onRetry:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const workspaceId=bootstrap.session.workspaceId??bootstrap.session.mode,actorId=bootstrap.session.actor.id,ownerKey=JSON.stringify([workspaceId,actorId]);
 const [draftSummary,setDraftSummary]=useState(()=>({owner:ownerKey,count:memory.count({workspaceId,actorId})})),[draftReset,setDraftReset]=useState(0),draftCount=draftSummary.owner===ownerKey?draftSummary.count:0;
 useEffect(()=>{const update=()=>{const count=memory.count({workspaceId,actorId});setDraftSummary(previous=>previous.owner===ownerKey&&previous.count===count?previous:{owner:ownerKey,count});};update();return memory.subscribe(update);},[memory,ownerKey,workspaceId,actorId]);
 useLayoutEffect(()=>{const region=regionRef.current;if(region){const hidden=!scope.ready||!scope.isCurrent();region.hidden=hidden;region.inert=hidden;}});
 return <KpiPeriodScopeContext.Provider value={scope}><KpiSectionNav active="periods"/>{!scope.ready&&<div className="app-loading action-scope-state" role="status" tabIndex={-1} data-testid="kpi-period-scope-state"><span className="brand-mark"/><p>{refreshing?(th?'กำลังตรวจสอบสิทธิ์เข้าถึง KPI รายงวด…':'Checking access to KPI periods…'):(th?'ยังตรวจสอบสิทธิ์เข้าถึง KPI รายงวดไม่ได้':'Unable to verify access to KPI periods.')}</p>{!refreshing&&<button type="button" className="button secondary" onClick={onRetry}>{th?'ลองอีกครั้ง':'Retry'}</button>}</div>}<div ref={regionRef} hidden={!scope.ready} inert={!scope.ready}>{draftCount>0&&<div className="warning-banner"><p role="status">{th?`มีฉบับร่าง KPI รายงวด ${draftCount} รายการในหน้านี้ การโหลดใหม่อาจทำให้สูญหาย`:`${draftCount} KPI period draft(s) kept in this page. Reloading may lose them.`}</p><button type="button" className="button secondary small-button" onClick={()=>{if(!scope.isCurrent()||!window.confirm(th?'ทิ้งฉบับร่าง KPI รายงวดทั้งหมดในหน้านี้หรือไม่? คำขอที่ส่งแล้วจะยังรอผล':'Discard all KPI period drafts in this page? Submitted requests remain pending.'))return;if(memory.discardAll({workspaceId,actorId},scope.isCurrent))setDraftReset(value=>value+1);}}>{th?'ทิ้งฉบับร่าง KPI รายงวดทั้งหมด':'Discard all KPI period drafts'}</button></div>}{bootstrap.features.kpiPeriods
  ?<PeriodPage key={JSON.stringify([bootstrap.session.workspaceId??bootstrap.session.mode,bootstrap.session.actor.id,draftReset])} bootstrap={bootstrap} refreshKey={refreshKey} memory={memory}/>
  :<section aria-label={th?'KPI รายงวด':'KPI periods'}><div className="warning-banner" role="status">{th?'พื้นที่ทำงานนี้ยังไม่ได้ตั้งค่าที่เก็บ KPI รายงวด ค่า KPI ปัจจุบันยังอยู่ในหน้าปัจจุบัน':'KPI period storage is not configured in this workspace. Current KPI values remain on the Current KPI page.'}</div></section>}</div></KpiPeriodScopeContext.Provider>;
}
function PeriodPage({bootstrap,refreshKey,memory}:{bootstrap:WorkspaceBootstrap;refreshKey?:string;memory:PeriodDraftMemory}){
 const {language,formatTime}=useI18n(),th=language==='th',params=useSearchParams();
 const month=params?.get('month')??'',teamId=params?.get('teamId')??'',selected=params?.get('period')??'';
 const scope=useKpiPeriodScope(),offsetParam=params?.get('offset')??'';
 const pageScope:KpiPeriodScope={...scope,isCurrent:()=>{if(!scope.isCurrent())return false;const url=new URL(window.location.href);return (url.searchParams.get('month')??'')===month&&(url.searchParams.get('teamId')??'')===teamId&&(url.searchParams.get('period')??'')===selected&&(url.searchParams.get('offset')??'')===offsetParam;}};
 const [createOpen,setCreateOpen]=useState(false),[backfillOpen,setBackfillOpen]=useState(false),[workflowClosing,setWorkflowClosing]=useState<{kind:'create'|'backfill';key:string}|null>(null);
 const owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id},createKey=periodWorkflowKey('create',teamId,month),backfillKey=periodWorkflowKey('backfill',teamId,month);
 const canCreate=Boolean(teamId)&&(bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN'||bootstrap.actorScope.teamRoles.some(row=>row.teamId===teamId&&row.role==='TEAM_PM'));
 const offset=Number(params?.get('offset')??0),queryKey=JSON.stringify([teamId,month,offset]);
 const read=useCallback((signal:AbortSignal)=>getKpiPeriods({...(teamId?{teamId}:{}),...(month?{month}:{}),limit:20,offset},signal),[teamId,month,offset]);
 const {data:page,error,loading,retry}=usePeriodRead(queryKey,read,refreshKey);
 function update(values:Record<string,string>,replace=true){
  setCreateOpen(false);setBackfillOpen(false);setWorkflowClosing(null);
  const url=new URL(window.location.href);
  for(const [key,value] of Object.entries(values)){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
  window.history[replace?'replaceState':'pushState'](null,'',url.pathname+url.search);
  window.dispatchEvent(new PopStateEvent('popstate'));
 }
 const closeWorkflow=(kind:'create'|'backfill')=>{
  if(!pageScope.isCurrent())return;const key=kind==='create'?createKey:backfillKey;
  if(memory.count(owner,key)){setWorkflowClosing({kind,key});return;}
  if(kind==='create')setCreateOpen(false);else setBackfillOpen(false);
 };
 const close=()=>update({period:''});
 const selectedMonth=page?.items.find(row=>row.id===selected)?.period.month??month;
 return <KpiPeriodScopeContext.Provider value={pageScope}><section className="kpi-period-workspace" aria-label={th?'KPI รายงวด':'KPI periods'}>
  <div className="kpi-period-heading"><div><h2>{th?'KPI รายงวด':'KPI periods'}</h2><p className="muted">{th?'ผลรายงวดแยกจากค่า KPI ปัจจุบัน ทุกงวดแสดง revision และความครบของข้อมูล':'Period results are separate from current KPI values. Each period shows its revision and data coverage.'}</p></div></div>
  {canCreate&&<button type="button" className="button secondary" aria-expanded={createOpen} onClick={()=>{
   if(createOpen){closeWorkflow('create');return;}setBackfillOpen(false);setCreateOpen(true);
  }}>{th?'สร้างงวด KPI':'Create KPI period'}</button>}
  {canCreate&&createOpen&&<KpiPeriodCreateForm key={createKey} teamId={teamId} initialMonth={month} session={bootstrap.session} memory={memory}
   onCancel={()=>closeWorkflow('create')} onCreated={createdId=>{setCreateOpen(false);retry();update({period:createdId},false);}}/>}
  {teamId&&<button type="button" className="button secondary" aria-expanded={backfillOpen} onClick={()=>{
   if(backfillOpen){closeWorkflow('backfill');return;}setCreateOpen(false);setBackfillOpen(true);
  }}>{th?'นำเข้าข้อมูลที่รับรองย้อนหลัง':'Backfill certified source'}</button>}
  {teamId&&backfillOpen&&<KpiPeriodBackfillForm key={backfillKey} teamId={teamId} initialMonth={month} session={bootstrap.session} memory={memory} onSubmitted={retry} onCancel={()=>closeWorkflow('backfill')}/>} 
  <div className="panel kpi-period-filters">
   <Field label={th?'ทีม':'Team'}><select value={teamId} onChange={event=>update({teamId:event.target.value,offset:'',period:''})}><option value="">{th?'ทุกทีมที่เข้าถึงได้':'All accessible teams'}</option>{bootstrap.teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select></Field>
   <Field label={th?'เดือน':'Month'}><input type="month" value={month} onChange={event=>update({month:event.target.value,offset:'',period:''})}/></Field>
   <button type="button" className="button secondary" onClick={()=>update({month:'',teamId:'',offset:'',period:''})}>{th?'ล้างตัวกรอง':'Clear filters'}</button>
  </div>
  <div className="kpi-period-toolbar"><p className="muted" role="status">{loading?(th?'กำลังโหลดรายงวด…':'Loading periods…'):error?(th?'โหลดรายงวดไม่สำเร็จ':'Could not load periods'):page?`${page.total} ${th?'งวด':'periods'} · ${th?'ตรวจล่าสุด':'Checked'} ${formatTime(page.checkedAt)}`:''}</p><button type="button" className="button secondary small-button" onClick={retry} disabled={loading}><RefreshCw size={16}/>{th?'โหลดรายงวดใหม่':'Refresh periods'}</button></div>
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button className="button secondary small-button" onClick={retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
  {!loading&&!error&&page?.items.length===0&&<Empty title={th?'ไม่มีงวดตรงกับตัวกรอง':'No periods match your filters'}/>}
  <div className="kpi-period-grid">{page?.items.map(row=><PeriodCard key={row.id} row={row} teamName={bootstrap.teams.find(team=>team.id===row.teamId)?.name??row.teamId} open={()=>update({period:row.id},false)}/>)}</div>
  {page&&page.total>page.limit&&<nav className="kpi-period-pagination" aria-label={th?'หน้าของรายงวด':'Period pages'}><button className="button secondary" disabled={page.offset===0} onClick={()=>update({offset:String(Math.max(0,page.offset-page.limit)),period:''})}>{th?'ก่อนหน้า':'Previous'}</button><span>{Math.min(page.offset+1,page.total)}–{Math.min(page.offset+page.items.length,page.total)} / {page.total}</span><button className="button secondary" disabled={page.offset+page.limit>=page.total} onClick={()=>update({offset:String(page.offset+page.limit),period:''})}>{th?'ถัดไป':'Next'}</button></nav>}
  {selected&&<PeriodDialog key={selected} id={selected} month={selectedMonth} close={close} refreshKey={refreshKey} session={bootstrap.session} memory={memory} onSubmitted={retry}/>}
  {workflowClosing&&workflowClosing.key===(workflowClosing.kind==='create'?createKey:backfillKey)&&<PeriodDraftCloseDialog suspended={!scope.ready} onStay={()=>setWorkflowClosing(null)} onKeep={()=>{if(pageScope.isCurrent()){if(workflowClosing.kind==='create')setCreateOpen(false);else setBackfillOpen(false);setWorkflowClosing(null);}}} onDiscard={()=>{if(memory.discardPeriod(owner,workflowClosing.key,pageScope.isCurrent)){if(workflowClosing.kind==='create')setCreateOpen(false);else setBackfillOpen(false);setWorkflowClosing(null);}}}/>}
 </section></KpiPeriodScopeContext.Provider>;
}
function PeriodCard({row,teamName,open}:{row:KpiPeriodCard;teamName:string;open:()=>void}){
 const {language}=useI18n(),th=language==='th';
 return <article className="panel kpi-period-card" data-testid="kpi-period-card">
  <header><CalendarRange size={20} aria-hidden="true"/><div><h3>{row.period.month}</h3><p className="muted">{teamName}</p></div><span className="kpi-period-state">{stateLabel(row.status,th)}</span></header>
  <dl><div><dt>{th?'ข้อมูลที่ตรวจรับ':'Accepted inputs'}</dt><dd>{row.acceptedRequiredSlots} / {row.requiredSlots}</dd></div><div><dt>{th?'ความครอบคลุมคะแนน':'Score coverage'}</dt><dd>{number(row.scorecard.scoreCoverageBps/100,language)}%</dd></div><div><dt>{th?'Revision ปัจจุบัน':'Working revision'}</dt><dd>{row.workingRevision}</dd></div><div><dt>{th?'Revision ที่ประกาศ':'Published revision'}</dt><dd>{row.publishedRevision??(th?'ยังไม่ประกาศ':'Not published')}</dd></div></dl>
  <button type="button" className="button secondary" onClick={open} aria-label={(th?'เปิดงวด ':'Open period ')+row.period.month}>{th?'เปิดรายละเอียด':'Open details'}<ArrowRight size={16}/></button>
 </article>;
}
function stateLabel(status:KpiPeriodCard['status'],th:boolean){return ({OPEN:th?'เปิดรับข้อมูล':'Open',IN_REVIEW:th?'กำลังตรวจ':'In review',CLOSED:th?'ปิดงวดแล้ว':'Closed'})[status];}
function PeriodDialog({id,month,close,refreshKey,session,memory,onSubmitted}:{id:string;month:string;close:()=>void;refreshKey?:string;session:SessionInfo;memory:PeriodDraftMemory;onSubmitted:()=>void}){
 const {language,formatTime}=useI18n(),th=language==='th';
 const scope=useKpiPeriodScope();
 const read=useCallback((signal:AbortSignal)=>getKpiPeriod(id,signal),[id]);
 const detail=usePeriodRead<KpiPeriodDetail>(id,read,refreshKey,true);
 const workspaceId=session.workspaceId??session.mode,actorId=session.actor.id,owner={workspaceId,actorId};
 const [historyOpen,setHistoryOpen]=useState(false),[editorOpen,setEditorOpen]=useState(false),[editorMounted,setEditorMounted]=useState(false),[editorEpoch,setEditorEpoch]=useState(0),[dirtyCount,setDirtyCount]=useState(()=>memory.count(owner,id)),[closing,setClosing]=useState(false);
 useEffect(()=>{const update=()=>setDirtyCount(memory.count({workspaceId,actorId},id));update();return memory.subscribe(update);},[memory,workspaceId,actorId,id]);
 const hasDirty=useCallback(()=>memory.count({workspaceId,actorId},id)>0,[memory,workspaceId,actorId,id]);
 const requestClose=()=>{if(!scope.isCurrent())return;if(hasDirty()){setClosing(true);return;}close();};
 const discardRetained=()=>{if(!scope.isCurrent()||!window.confirm(th?'ทิ้งฉบับร่างที่เก็บไว้และโหลดข้อมูลปัจจุบันหรือไม่? คำขอที่ส่งแล้วจะยังรอผล':'Discard retained drafts and load current data? Any submitted request remains pending.'))return;if(memory.discardPeriod(owner,id,scope.isCurrent))setEditorEpoch(value=>value+1);};
 const readHistory=useCallback((signal:AbortSignal)=>getKpiPeriodHistory(id,signal),[id]);
 const history=usePeriodRead<KpiPeriodHistory>(id,historyOpen?readHistory:null,refreshKey);
 const value=detail.data??detail.retained;
 const detailScope:KpiPeriodScope={...scope,ready:scope.ready&&!!detail.data,isCurrent:()=>scope.isCurrent()&&detail.isCurrent()};
 return <Dialog title={(th?'KPI งวด ':'KPI period ')+(value?.period.month??month??id)} onClose={requestClose} suspended={!scope.ready} wide>
  <div className="kpi-period-dialog">
   <KpiPeriodPendingRecovery session={session} scope={scope}/>
   {detail.loading&&<p role="status">{th?'กำลังโหลดรายละเอียด…':'Loading period details…'}</p>}
   {detail.error&&<div className="error-banner" role="alert"><span>{detail.error}</span><button type="button" className="button secondary" onClick={detail.retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
   {value&&<KpiPeriodScopeContext.Provider value={detailScope}><div hidden={!detail.data} inert={!detail.data}>
    <div className="kpi-period-detail-meta"><span>{stateLabel(value.status,th)} · {th?'รุ่นข้อมูล':'Version'} {value.version}</span><time dateTime={value.checkedAt}>{th?'ตรวจล่าสุด ':'Checked '}{formatTime(value.checkedAt)}</time></div>
    <section className="kpi-period-publication" aria-label={th?'ผลที่ประกาศ':'Published result'}>
     <h3>{value.published?(th?'ประกาศแล้ว revision ':'Published revision ')+value.published.revision:(th?'ยังไม่ประกาศ':'Not published')}</h3>
     <p>{th?'คะแนนที่ประกาศ':'Published score'}: <strong>{number(value.published?.scorecard.finalScore??null,language)}</strong></p>
     {value.pendingAmendment&&<p role="status">{th?'มีการแก้ไขที่ยังไม่ประกาศ ผลเดิมยังคงอยู่':'An amendment is pending publication. The previous published result is unchanged.'}</p>}
    </section>
    <div className="kpi-period-working"><h3>{th?'ข้อมูล revision ที่กำลังทำงาน':'Working revision values'}</h3><p className="muted">{th?'ข้อมูลที่ตรวจรับ':'Accepted inputs'} {value.acceptedRequiredSlots}/{value.requiredSlots} · {th?'ความครอบคลุมคะแนน':'Score coverage'} {number(value.scorecard.scoreCoverageBps/100,language)}%</p></div>
    <PeriodRows rows={value.rows}/>
    {value.capabilities.edit&&<button type="button" className="button secondary" onClick={()=>{setEditorMounted(true);setEditorOpen(open=>!open);}} aria-expanded={editorOpen}>{th?'ข้อมูลสำหรับผู้บันทึก':'Input editor'}</button>}
    {dirtyCount>0&&<p role="status">{th?`มีฉบับร่าง ${dirtyCount} รายการในหน้านี้ การโหลดใหม่อาจทำให้สูญหาย`:`${dirtyCount} draft(s) kept in this page. Reloading may lose them.`}</p>}
    {editorMounted&&<div hidden={!editorOpen} inert={!editorOpen}><PeriodInputEditor key={editorEpoch} id={id} refreshKey={refreshKey} session={session} memory={memory} hasDirty={hasDirty} onDiscard={discardRetained} onSubmitted={()=>{detail.retry();onSubmitted();}}/></div>}
    <button type="button" className="button secondary" onClick={()=>setHistoryOpen(open=>!open)} aria-expanded={historyOpen}><History size={16}/>{th?'ประวัติ revision':'Revision history'}</button>
    {historyOpen&&<section className="kpi-period-history" aria-label={th?'ประวัติผลที่ประกาศ':'Published history'}>
     {history.loading&&<p role="status">{th?'กำลังโหลดประวัติ…':'Loading history…'}</p>}
     {history.error&&<div role="alert"><p>{history.error}</p><button className="button secondary" onClick={history.retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
     {history.data?.items.length===0&&<p>{th?'ยังไม่มีผลที่ประกาศ':'No published revisions yet'}</p>}
     {history.data?.items.map(publication=><article key={publication.revision}><h4>{th?'รุ่นที่ ':'Revision '}{publication.revision}</h4><p><time dateTime={publication.publishedAt}>{formatTime(publication.publishedAt)}</time> · {th?'คะแนน':'Score'} {number(publication.scorecard.finalScore,language)}</p><PeriodRows rows={publication.rows}/></article>)}
    </section>}
   </div></KpiPeriodScopeContext.Provider>}
   {closing&&<PeriodDraftCloseDialog suspended={!scope.ready} onStay={()=>setClosing(false)} onKeep={()=>{if(scope.isCurrent()){setClosing(false);close();}}} onDiscard={()=>{if(memory.discardPeriod(owner,id,scope.isCurrent)){setClosing(false);close();}}}/>}
  </div>
 </Dialog>;
}
function PeriodDraftCloseDialog({suspended,onStay,onKeep,onDiscard}:{suspended:boolean;onStay:()=>void;onKeep:()=>void;onDiscard:()=>void}){
 const {language}=useI18n(),th=language==='th',title=useId(),description=useId(),ref=useRef<HTMLDialogElement>(null),stay=useRef<HTMLButtonElement>(null);
 useLayoutEffect(()=>{const dialog=ref.current;if(!dialog||suspended)return;const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;dialog.showModal();stay.current?.focus();return()=>{if(dialog.open)dialog.close();if(previous?.isConnected)previous.focus();};},[suspended]);
 return <dialog ref={ref} className="app-dialog" role="alertdialog" aria-modal="true" aria-labelledby={title} aria-describedby={description} onCancel={event=>{event.preventDefault();event.stopPropagation();onStay();}} onKeyDown={event=>{if(event.key!=='Tab')return;const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')),first=buttons[0],last=buttons.at(-1);if(!first||!last)return;const active=document.activeElement;if(event.shiftKey&&(active===first||!event.currentTarget.contains(active))){event.preventDefault();last.focus();}else if(!event.shiftKey&&(active===last||!event.currentTarget.contains(active))){event.preventDefault();first.focus();}}}><div className="dialog-surface"><header className="dialog-header"><h2 id={title}>{th?'ฉบับร่างที่ยังไม่บันทึก':'Unsaved drafts'}</h2></header><div className="dialog-body"><p id={description}>{th?'เก็บฉบับร่างไว้ในหน้านี้ ทิ้งฉบับร่าง หรือกลับไปแก้ไข การโหลดใหม่อาจทำให้ฉบับร่างสูญหาย คำขอที่ส่งแล้วจะยังรอผล':'Keep drafts in this page, discard them, or continue editing. Reloading may lose drafts. Submitted requests remain pending.'}</p><div className="kpi-period-amendment-actions"><button ref={stay} type="button" className="button secondary" onClick={onStay}>{th?'กลับไปแก้ไข':'Stay'}</button><button type="button" className="button secondary" onClick={onKeep}>{th?'เก็บฉบับร่างในหน้านี้':'Keep in this page'}</button><button type="button" className="button secondary" onClick={onDiscard}>{th?'ทิ้งฉบับร่างที่ยังไม่ส่ง':'Discard unsent drafts'}</button></div></div></div></dialog>;
}
/** Exclude the read timestamp; every other field must still match before reopening a draft. */
function editorContextKey(value:KpiPeriodEditorContext){
 const {checkedAt,...context}=value;void checkedAt;
 return JSON.stringify(context);
}
/** Assigned editors see current authoritative inputs, never raw source contracts or evidence URLs. */
function PeriodInputEditor({id,refreshKey,session,memory,hasDirty,onDiscard,onSubmitted}:{id:string;refreshKey?:string;session:SessionInfo;memory:PeriodDraftMemory;hasDirty:()=>boolean;onDiscard:()=>void;onSubmitted:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const scope=useKpiPeriodScope();
 const read=useCallback((signal:AbortSignal)=>getKpiPeriodEditor(id,signal),[id]);
 const editor=usePeriodRead<KpiPeriodEditorContext>(id,read,refreshKey,true,hasDirty);
 const owner={workspaceId:session.workspaceId??session.mode,actorId:session.actor.id};
 const currentBinding=editor.data?JSON.stringify([scope.fingerprint,editorContextKey(editor.data)]):'';
 const changed=hasDirty()&&!!editor.data&&memory.conflicts(owner,id,currentBinding,()=>scope.isCurrent()&&editor.isCurrent());
 const {error,loading,retry}=editor,data=changed?editor.previous:editor.data??editor.retained,usable=!!editor.data&&!changed;
 const formBinding=data?JSON.stringify([scope.fingerprint,editorContextKey(data)]):'';
 const editorScope:KpiPeriodScope={...scope,ready:scope.ready&&usable,isCurrent:()=>scope.isCurrent()&&editor.isCurrent()&&usable};
 return <section className="kpi-period-input-editor" aria-label={th?'ข้อมูล KPI สำหรับผู้บันทึก':'KPI input editor'}>
  <h3>{th?'ข้อมูลจากทะเบียนรายงวด':'Input editor'}</h3>
  <p className="muted">{th?'ข้อมูลจากงวดและสิทธิ์ปัจจุบัน ส่งตรวจได้เมื่อรับรองข้อมูลครบแล้ว':'Current period inputs and permissions. Submit only after all required inputs are attested.'}</p>
  {loading&&<p role="status">{th?'กำลังโหลดข้อมูลสำหรับผู้บันทึก…':'Loading editor inputs…'}</p>}
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button type="button" className="button secondary" onClick={retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
  {changed&&<div className="warning-banner" role="alert"><p>{th?'ข้อมูลหรือสิทธิ์เปลี่ยน ฉบับร่างถูกเก็บซ่อนไว้จนกว่าข้อมูลและสิทธิ์เดิมจะกลับมา หรือคุณเลือกทิ้งฉบับร่าง':'Data or access changed. Drafts remain hidden until the original data and access return, or you choose to discard them.'}</p><button type="button" className="button secondary" onClick={onDiscard}>{th?'ทิ้งฉบับร่างและโหลดข้อมูลปัจจุบัน':'Discard drafts and load current data'}</button></div>}
  {data&&<KpiPeriodScopeContext.Provider value={editorScope}><div hidden={!usable} inert={!usable}>{data.rows.map(row=><article key={row.kpiId} className="kpi-period-input-row">
   <h4>{row.title}</h4>
   {row.slots.map(slot=>{
    const observation=slot.measurement?.observation;
    const quantities=observation?([['Value',observation.value],['Numerator',observation.numerator],['Denominator',observation.denominator],['Total',observation.total],['Sample weight',observation.sampleWeight]] as const).filter(([,value])=>value!==undefined).map(([label,value])=>label+': '+String(value)).join(' · '):'';
    return <div className="kpi-period-input-slot" key={slot.inputKey} role="group" aria-label={slot.inputKey+' measurement'}>
     <strong>{slot.inputKey}</strong>
     <span>{slot.measurement?(th?'บันทึกแล้ว':'Recorded'):(th?'ยังไม่มีข้อมูล':'Missing')}</span>
     <p>{quantities||'—'}</p>
     {slot.review.reason&&<p className="muted">{slot.review.reason}</p>}
     {slot.measurement&&<KpiPeriodAction id={id} command={{type:'REVIEW_KPI_MEASUREMENT',version:data.version,kpiId:row.kpiId,inputKey:slot.inputKey,measurementRevision:slot.measurement.revision}} availability={slot.review} session={session} onSubmitted={()=>{retry();onSubmitted();}}/>}
     <KpiPeriodMeasurementForm id={id} version={data.version} row={row} slot={slot} amendment={data.status==='CLOSED'&&!data.amendments.some(item=>item.status==='PENDING')} session={session} memory={memory} binding={formBinding} onSaved={()=>{retry();onSubmitted();}}/>
    </div>;
   })}
  </article>)}
  {data?.amendments.filter(item=>item.status==='PENDING').map(item=><KpiAmendmentDecision key={item.id} id={id} version={data.version} amendment={item} session={session} memory={memory} binding={formBinding} onDecided={()=>{retry();onSubmitted();}}/>)}
  {data&&<KpiPeriodAction id={id} command={{type:'SUBMIT_KPI_CYCLE',version:data.version}} availability={data.actions.submit} session={session} onSubmitted={()=>{retry();onSubmitted();}}/>}
  {data&&<KpiPeriodAction id={id} command={{type:'CLOSE_KPI_CYCLE',version:data.version}} availability={data.actions.close} session={session} onSubmitted={()=>{retry();onSubmitted();}}/>}
  {data.rows.length===0&&<p>{th?'ไม่มี KPI ที่ได้รับมอบหมาย':'No assigned KPI inputs'}</p>}</div></KpiPeriodScopeContext.Provider>}
 </section>;
}
function KpiAmendmentDecision({id,version,amendment,session,memory,binding,onDecided}:{id:string;version:number;amendment:KpiEditorAmendment;session:SessionInfo;memory:PeriodDraftMemory;binding:string;onDecided:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const scope=useKpiPeriodScope(),owner={workspaceId:session.workspaceId??session.mode,actorId:session.actor.id};
 const draft=useKpiPeriodDraft({memory,owner,period:id,form:JSON.stringify(['amendment',amendment.id]),binding,scope,initial:{reason:''}}),reason=draft.fields.reason;
 const ready=draft.ready&&Boolean(reason.trim());
 const unavailableReason=!ready?(th?'ระบุเหตุผลก่อนตัดสิน':'Enter a decision reason.'):null;
 const submitted=()=>{draft.discard(draft.revision??0);onDecided();};
 return <section className="kpi-period-amendment" role="region" aria-label={th?'คำขอแก้ไขที่รอการตัดสิน':'Pending amendment'}>
  <h4>{th?'คำขอแก้ไขที่รอการตัดสิน':'Pending amendment'}</h4>
  <p>{amendment.reason}</p>
  <p className="muted">{th?'ผลที่ประกาศ revision ':'Published revision '}{amendment.originalPublishedRevision}{th?' ยังคงเดิมจนกว่าอนุมัติและประกาศใหม่':' remains unchanged until review and republication.'}</p>
  {draft.unavailable&&<p className="warning-banner" role="alert">{th?'ไม่สามารถเปิดฉบับร่างนี้ได้':'This draft cannot be opened in the current context.'}</p>}
  <Field label={th?'เหตุผลการตัดสิน':'Decision reason'}><input value={draft.ready?reason:''} disabled={!draft.ready} onChange={event=>{draft.update('reason',event.target.value);}} maxLength={2000}/></Field>
  {draft.dirty&&<button type="button" className="button secondary small-button" disabled={!draft.ready} onClick={()=>{if(window.confirm(th?'ทิ้งเฉพาะเหตุผลการตัดสินที่ยังไม่ส่งหรือไม่?':'Discard only this unsent decision draft?'))draft.discard(draft.revision??0);}}>{th?'ทิ้งฉบับร่างเหตุผล':'Discard decision draft'}</button>}
  <div className="kpi-period-amendment-actions">
   <KpiPeriodAction id={id} command={{type:'DECIDE_KPI_AMENDMENT',version,amendmentId:amendment.id,approved:true,reason:reason.trim()}} availability={{allowed:ready&&amendment.accept.allowed,reason:unavailableReason??amendment.accept.reason}} session={session} isDraftCurrent={draft.isRevision} onSubmitted={submitted}/>
   <KpiPeriodAction id={id} command={{type:'DECIDE_KPI_AMENDMENT',version,amendmentId:amendment.id,approved:false,reason:reason.trim()}} availability={{allowed:ready&&amendment.reject.allowed,reason:unavailableReason??amendment.reject.reason}} session={session} isDraftCurrent={draft.isRevision} onSubmitted={submitted}/>
  </div>
 </section>;
}

function PeriodRows({rows}:{rows:KpiPeriodRow[]}){
 const {language}=useI18n(),th=language==='th';
 const dataLabels={RECORDED:th?'บันทึกแล้ว':'Recorded',MISSING:th?'ยังไม่มีข้อมูล':'Missing',NO_ACTIVITY:th?'ไม่มีรายการเกิดขึ้น':'No activity',INVALID:th?'ข้อมูลไม่ถูกต้อง':'Invalid',UNAVAILABLE:th?'แหล่งข้อมูลไม่พร้อม':'Unavailable'};
 return <div className="kpi-period-values">{rows.map(row=><article key={row.kpiId} className="kpi-period-value"><h4>{row.title}</h4><dl>
  <div><dt>{th?'เป้าหมาย':'Target'}</dt><dd>{row.target} {row.unit}</dd></div>
  <div><dt>{th?'ผลจริง':'Actual'}</dt><dd><span data-testid="kpi-period-actual">{number(row.aggregate.actual,language)}</span> {row.unit}</dd></div>
  <div><dt>{th?'น้ำหนัก':'Weight'}</dt><dd>{number(row.weightBps/100,language)}%</dd></div>
  <div><dt>{th?'สถานะข้อมูล':'Data state'}</dt><dd>{dataLabels[row.aggregate.state]}</dd></div>
  <div><dt>{th?'การตรวจรับ':'Review'}</dt><dd>{row.excluded?(th?'ไม่นำมารวม':'Excluded'):row.accepted?(th?'ตรวจรับแล้ว':'Accepted'):(th?'ยังไม่ครบ':'Pending')}</dd></div>
 </dl>{(row.missingInputs+row.unattestedInputs+row.unreviewedInputs)>0&&<p className="muted">{th?'ขาดข้อมูล':'Missing'} {row.missingInputs} · {th?'ยังไม่รับรองแหล่งที่มา':'Unattested'} {row.unattestedInputs} · {th?'ยังไม่ตรวจรับ':'Unreviewed'} {row.unreviewedInputs}</p>}</article>)}</div>;
}
