'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {ArrowRight,CalendarRange,History,RefreshCw} from 'lucide-react';
import type {KpiPeriodCard,KpiPeriodDetail,KpiPeriodHistory,KpiPeriodRow} from '@/domain/kpi-period-view';
import type {KpiPeriodEditorContext,KpiEditorAmendment} from '@/domain/kpi-period-edit-view';
import type {WorkspaceBootstrap} from '@/lib/client';
import {workspaceFeatureEnabled} from '@/domain/workspace-bootstrap';
import type {SessionInfo} from '@/domain/model';
import {KpiPeriodAction} from './kpi-period-submit';
import {KpiPeriodMeasurementForm} from './kpi-period-measurement';
import {KpiPeriodCreateForm} from './kpi-period-create';
import {KpiPeriodBackfillForm} from './kpi-period-backfill';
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

/** Three scoped reads share abort + generation ownership; old results never render under a new key. */
function usePeriodRead<T>(key:string,read:((signal:AbortSignal)=>Promise<T>)|null,refreshKey?:string){
 const [result,setResult]=useState<{key:string;data:T|null;error:string;loading:boolean}|null>(null);
 const [attempt,setAttempt]=useState(0),generation=useRef(0);
 useEffect(()=>{
  const version=++generation.current,controller=new AbortController();
  if(read){
   setResult({key,data:null,error:'',loading:true});
   void read(controller.signal).then(data=>{
    if(!controller.signal.aborted&&generation.current===version)setResult({key,data,error:'',loading:false});
   }).catch((error:unknown)=>{
    if(!controller.signal.aborted&&generation.current===version)setResult({key,data:null,error:error instanceof Error?error.message:'KPI periods unavailable',loading:false});
   });
  }else setResult(null);
  return()=>controller.abort();
 },[key,read,refreshKey,attempt]);
 const current=result?.key===key?result:null;
 return {data:current?.data??null,error:current?.error??'',loading:read!==null&&(current?.loading??true),retry:()=>setAttempt(value=>value+1)};
}
const number=(value:number|null,language:string)=>value===null?'—':new Intl.NumberFormat(language==='th'?'th-TH':'en-US',{maximumFractionDigits:2}).format(value);

export function KpiPeriods({bootstrap,refreshKey}:{bootstrap:WorkspaceBootstrap;refreshKey?:string}){
 const {language}=useI18n(),th=language==='th';
 return <><KpiSectionNav active="periods"/>{workspaceFeatureEnabled(bootstrap.features,'kpiPeriods')
  ?<PeriodPage key={JSON.stringify([bootstrap.session.workspaceId??bootstrap.session.mode,bootstrap.session.actor.id,bootstrap.actorScope])} bootstrap={bootstrap} refreshKey={refreshKey}/>
  :<section aria-label={th?'KPI รายงวด':'KPI periods'}><div className="warning-banner" role="status">{th?'พื้นที่ทำงานนี้ยังไม่ได้ตั้งค่าที่เก็บ KPI รายงวด ค่า KPI ปัจจุบันยังอยู่ในหน้าปัจจุบัน':'KPI period storage is not configured in this workspace. Current KPI values remain on the Current KPI page.'}</div></section>}</>;
}
function PeriodPage({bootstrap,refreshKey}:{bootstrap:WorkspaceBootstrap;refreshKey?:string}){
 const {language,formatTime}=useI18n(),th=language==='th',params=useSearchParams();
 const month=params?.get('month')??'',teamId=params?.get('teamId')??'',selected=params?.get('period')??'';
 const [createOpen,setCreateOpen]=useState(false),[createDirty,setCreateDirty]=useState(false);
 const [backfillOpen,setBackfillOpen]=useState(false),[backfillDirty,setBackfillDirty]=useState(false);
 const canCreate=Boolean(teamId)&&(bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN'||bootstrap.actorScope.teamRoles.some(row=>row.teamId===teamId&&row.role==='TEAM_PM'));
 const offset=Number(params?.get('offset')??0),queryKey=JSON.stringify([teamId,month,offset]);
 const read=useCallback((signal:AbortSignal)=>getKpiPeriods({...(teamId?{teamId}:{}),...(month?{month}:{}),limit:20,offset},signal),[teamId,month,offset]);
 const {data:page,error,loading,retry}=usePeriodRead(queryKey,read,refreshKey);
 function update(values:Record<string,string>,replace=true,guard=true){
  if(guard&&((createOpen&&createDirty)||(backfillOpen&&backfillDirty))&&!window.confirm(th?'ทิ้งข้อมูล KPI ที่ยังไม่บันทึกหรือไม่?':'Discard unsaved KPI draft?'))return;
  if(guard){setCreateOpen(false);setCreateDirty(false);setBackfillOpen(false);setBackfillDirty(false);}
  const url=new URL(window.location.href);
  for(const [key,value] of Object.entries(values)){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
  window.history[replace?'replaceState':'pushState'](null,'',url.pathname+url.search);
  window.dispatchEvent(new PopStateEvent('popstate'));
 }
 const close=()=>update({period:''});
 const selectedMonth=page?.items.find(row=>row.id===selected)?.period.month??month;
 return <section className="kpi-period-workspace" aria-label={th?'KPI รายงวด':'KPI periods'}>
  <div className="kpi-period-heading"><div><h2>{th?'KPI รายงวด':'KPI periods'}</h2><p className="muted">{th?'ผลรายงวดแยกจากค่า KPI ปัจจุบัน ทุกงวดแสดง revision และความครบของข้อมูล':'Period results are separate from current KPI values. Each period shows its revision and data coverage.'}</p></div></div>
  {canCreate&&<button type="button" className="button secondary" aria-expanded={createOpen} onClick={()=>{
   if(createOpen&&createDirty&&!window.confirm(th?'ทิ้งข้อมูลสร้างงวดที่ยังไม่บันทึกหรือไม่?':'Discard unsaved KPI period draft?'))return;
   if(backfillOpen&&backfillDirty&&!window.confirm(th?'ทิ้งข้อมูลนำเข้าย้อนหลังที่ยังไม่บันทึกหรือไม่?':'Discard unsaved backfill draft?'))return;
   setBackfillOpen(false);setBackfillDirty(false);setCreateOpen(open=>!open);setCreateDirty(false);
  }}>{th?'สร้างงวด KPI':'Create KPI period'}</button>}
  {canCreate&&createOpen&&<KpiPeriodCreateForm key={teamId} teamId={teamId} initialMonth={month} session={bootstrap.session} onDirtyChange={setCreateDirty}
   onCancel={()=>{if(createDirty&&!window.confirm(th?'ทิ้งข้อมูลสร้างงวดที่ยังไม่บันทึกหรือไม่?':'Discard unsaved KPI period draft?'))return;setCreateOpen(false);setCreateDirty(false);}}
   onCreated={createdId=>{setCreateOpen(false);setCreateDirty(false);retry();update({period:createdId},false,false);}}/>}
  {teamId&&<button type="button" className="button secondary" aria-expanded={backfillOpen} onClick={()=>{
   if(backfillOpen&&backfillDirty&&!window.confirm(th?'ทิ้งข้อมูลนำเข้าย้อนหลังที่ยังไม่บันทึกหรือไม่?':'Discard unsaved backfill draft?'))return;
   if(createOpen&&createDirty&&!window.confirm(th?'ทิ้งข้อมูลสร้างงวดที่ยังไม่บันทึกหรือไม่?':'Discard unsaved KPI period draft?'))return;
   setCreateOpen(false);setCreateDirty(false);setBackfillOpen(open=>!open);setBackfillDirty(false);
  }}>{th?'นำเข้าข้อมูลที่รับรองย้อนหลัง':'Backfill certified source'}</button>}
  {teamId&&backfillOpen&&<KpiPeriodBackfillForm key={teamId} teamId={teamId} initialMonth={month} session={bootstrap.session}
   onDirtyChange={setBackfillDirty} onSubmitted={retry} onCancel={()=>{
    if(backfillDirty&&!window.confirm(th?'ทิ้งข้อมูลนำเข้าย้อนหลังที่ยังไม่บันทึกหรือไม่?':'Discard unsaved backfill draft?'))return;
    setBackfillOpen(false);setBackfillDirty(false);
   }}/>} 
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
  {selected&&<PeriodDialog key={selected} id={selected} month={selectedMonth} close={close} refreshKey={refreshKey} session={bootstrap.session} onSubmitted={retry}/>}
 </section>;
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
function PeriodDialog({id,month,close,refreshKey,session,onSubmitted}:{id:string;month:string;close:()=>void;refreshKey?:string;session:SessionInfo;onSubmitted:()=>void}){
 const {language,formatTime}=useI18n(),th=language==='th';
 const read=useCallback((signal:AbortSignal)=>getKpiPeriod(id,signal),[id]);
 const detail=usePeriodRead<KpiPeriodDetail>(id,read,refreshKey);
 const [historyOpen,setHistoryOpen]=useState(false),[editorOpen,setEditorOpen]=useState(false);
 const readHistory=useCallback((signal:AbortSignal)=>getKpiPeriodHistory(id,signal),[id]);
 const history=usePeriodRead<KpiPeriodHistory>(id,historyOpen?readHistory:null,refreshKey);
 const value=detail.data;
 return <Dialog title={(th?'KPI งวด ':'KPI period ')+(value?.period.month??month??id)} onClose={close} wide>
  <div className="kpi-period-dialog">
   {detail.loading&&<p role="status">{th?'กำลังโหลดรายละเอียด…':'Loading period details…'}</p>}
   {detail.error&&<div className="error-banner" role="alert"><span>{detail.error}</span><button type="button" className="button secondary" onClick={detail.retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
   {value&&<>
    <div className="kpi-period-detail-meta"><span>{stateLabel(value.status,th)} · {th?'รุ่นข้อมูล':'Version'} {value.version}</span><time dateTime={value.checkedAt}>{th?'ตรวจล่าสุด ':'Checked '}{formatTime(value.checkedAt)}</time></div>
    <section className="kpi-period-publication" aria-label={th?'ผลที่ประกาศ':'Published result'}>
     <h3>{value.published?(th?'ประกาศแล้ว revision ':'Published revision ')+value.published.revision:(th?'ยังไม่ประกาศ':'Not published')}</h3>
     <p>{th?'คะแนนที่ประกาศ':'Published score'}: <strong>{number(value.published?.scorecard.finalScore??null,language)}</strong></p>
     {value.pendingAmendment&&<p role="status">{th?'มีการแก้ไขที่ยังไม่ประกาศ ผลเดิมยังคงอยู่':'An amendment is pending publication. The previous published result is unchanged.'}</p>}
    </section>
    <div className="kpi-period-working"><h3>{th?'ข้อมูล revision ที่กำลังทำงาน':'Working revision values'}</h3><p className="muted">{th?'ข้อมูลที่ตรวจรับ':'Accepted inputs'} {value.acceptedRequiredSlots}/{value.requiredSlots} · {th?'ความครอบคลุมคะแนน':'Score coverage'} {number(value.scorecard.scoreCoverageBps/100,language)}%</p></div>
    <PeriodRows rows={value.rows}/>
    {value.capabilities.edit&&<button type="button" className="button secondary" onClick={()=>setEditorOpen(open=>!open)} aria-expanded={editorOpen}>{th?'ข้อมูลสำหรับผู้บันทึก':'Input editor'}</button>}
    {editorOpen&&<PeriodInputEditor id={id} refreshKey={refreshKey} session={session} onSubmitted={()=>{detail.retry();onSubmitted();}}/>}
    <button type="button" className="button secondary" onClick={()=>setHistoryOpen(open=>!open)} aria-expanded={historyOpen}><History size={16}/>{th?'ประวัติ revision':'Revision history'}</button>
    {historyOpen&&<section className="kpi-period-history" aria-label={th?'ประวัติผลที่ประกาศ':'Published history'}>
     {history.loading&&<p role="status">{th?'กำลังโหลดประวัติ…':'Loading history…'}</p>}
     {history.error&&<div role="alert"><p>{history.error}</p><button className="button secondary" onClick={history.retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
     {history.data?.items.length===0&&<p>{th?'ยังไม่มีผลที่ประกาศ':'No published revisions yet'}</p>}
     {history.data?.items.map(publication=><article key={publication.revision}><h4>{th?'รุ่นที่ ':'Revision '}{publication.revision}</h4><p><time dateTime={publication.publishedAt}>{formatTime(publication.publishedAt)}</time> · {th?'คะแนน':'Score'} {number(publication.scorecard.finalScore,language)}</p><PeriodRows rows={publication.rows}/></article>)}
    </section>}
   </>}
  </div>
 </Dialog>;
}
/** Assigned editors see current authoritative inputs, never raw source contracts or evidence URLs. */
function PeriodInputEditor({id,refreshKey,session,onSubmitted}:{id:string;refreshKey?:string;session:SessionInfo;onSubmitted:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const read=useCallback((signal:AbortSignal)=>getKpiPeriodEditor(id,signal),[id]);
 const {data,error,loading,retry}=usePeriodRead<KpiPeriodEditorContext>(id,read,refreshKey);
 return <section className="kpi-period-input-editor" aria-label={th?'ข้อมูล KPI สำหรับผู้บันทึก':'KPI input editor'}>
  <h3>{th?'ข้อมูลจากทะเบียนรายงวด':'Input editor'}</h3>
  <p className="muted">{th?'ข้อมูลจากงวดและสิทธิ์ปัจจุบัน ส่งตรวจได้เมื่อรับรองข้อมูลครบแล้ว':'Current period inputs and permissions. Submit only after all required inputs are attested.'}</p>
  {loading&&<p role="status">{th?'กำลังโหลดข้อมูลสำหรับผู้บันทึก…':'Loading editor inputs…'}</p>}
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button type="button" className="button secondary" onClick={retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>}
  {data?.rows.map(row=><article key={row.kpiId} className="kpi-period-input-row">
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
     <KpiPeriodMeasurementForm id={id} version={data.version} row={row} slot={slot} amendment={data.status==='CLOSED'&&!data.amendments.some(item=>item.status==='PENDING')} session={session} onSaved={()=>{retry();onSubmitted();}}/>
    </div>;
   })}
  </article>)}
  {data?.amendments.filter(item=>item.status==='PENDING').map(item=><KpiAmendmentDecision key={item.id} id={id} version={data.version} amendment={item} session={session} onDecided={()=>{retry();onSubmitted();}}/>)}
  {data&&<KpiPeriodAction id={id} command={{type:'SUBMIT_KPI_CYCLE',version:data.version}} availability={data.actions.submit} session={session} onSubmitted={()=>{retry();onSubmitted();}}/>}
  {data&&<KpiPeriodAction id={id} command={{type:'CLOSE_KPI_CYCLE',version:data.version}} availability={data.actions.close} session={session} onSubmitted={()=>{retry();onSubmitted();}}/>}
  {data?.rows.length===0&&<p>{th?'ไม่มี KPI ที่ได้รับมอบหมาย':'No assigned KPI inputs'}</p>}
 </section>;
}
function KpiAmendmentDecision({id,version,amendment,session,onDecided}:{id:string;version:number;amendment:KpiEditorAmendment;session:SessionInfo;onDecided:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const [reason,setReason]=useState('');
 useEffect(()=>{
  if(!reason.trim())return;
  const protect=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',protect);
  return()=>window.removeEventListener('beforeunload',protect);
 },[reason]);
 const ready=Boolean(reason.trim());
 const submitted=()=>{setReason('');onDecided();};
 return <section className="kpi-period-amendment" role="region" aria-label={th?'คำขอแก้ไขที่รอการตัดสิน':'Pending amendment'}>
  <h4>{th?'คำขอแก้ไขที่รอการตัดสิน':'Pending amendment'}</h4>
  <p>{amendment.reason}</p>
  <p className="muted">{th?'ผลที่ประกาศ revision ':'Published revision '}{amendment.originalPublishedRevision}{th?' ยังคงเดิมจนกว่าอนุมัติและประกาศใหม่':' remains unchanged until review and republication.'}</p>
  <Field label={th?'เหตุผลการตัดสิน':'Decision reason'}><input value={reason} onChange={event=>setReason(event.target.value)} maxLength={2000}/></Field>
  <div className="kpi-period-amendment-actions">
   <KpiPeriodAction id={id} command={{type:'DECIDE_KPI_AMENDMENT',version,amendmentId:amendment.id,approved:true,reason:reason.trim()}} availability={{allowed:ready&&amendment.accept.allowed,reason:!ready?(th?'ระบุเหตุผลก่อนตัดสิน':'Enter a decision reason.'):amendment.accept.reason}} session={session} onSubmitted={submitted}/>
   <KpiPeriodAction id={id} command={{type:'DECIDE_KPI_AMENDMENT',version,amendmentId:amendment.id,approved:false,reason:reason.trim()}} availability={{allowed:ready&&amendment.reject.allowed,reason:!ready?(th?'ระบุเหตุผลก่อนตัดสิน':'Enter a decision reason.'):amendment.reject.reason}} session={session} onSubmitted={submitted}/>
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
