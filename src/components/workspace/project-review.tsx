'use client';
import Link from 'next/link';
import {useCallback,useEffect,useRef,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {Download,Printer} from 'lucide-react';
import type {ProjectReviewPage} from '@/domain/project-review';
import {projectReviewExportRows} from '@/domain/project-review-export';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {api,ApiError,getTaskContext,type TaskContext,type WorkspaceBootstrap} from '@/lib/client';
import {exportFile} from '@/lib/transfer-files';
import {useI18n} from '@/lib/i18n/provider';
import {Empty,Field} from './shared';
import {ProjectReviewBrief} from './project-review-brief';

const reasonLabels:Record<string,[string,string]>={
 BLOCKED:['ติดปัญหา','Blocked'],OVERDUE:['เลยกำหนดส่ง','Past due date'],IN_REVIEW:['รอการตรวจ','Awaiting Task review'],RETURNED:['งานถูกส่งกลับ','Returned delivery'],
 DUE_CHANGE_REQUEST:['คำขอเปลี่ยนกำหนดส่ง','Due change requested'],DECISION_PROPOSED:['ข้อเสนอยังรอการตัดสินใจ','Proposed decision'],RISK_OPEN:['ความเสี่ยงที่ยังเปิด','Open risk'],RISK_MONITORING:['ความเสี่ยงที่เฝ้าติดตาม','Monitored risk'],
 PROJECT_PLAN_SUBMITTED:['แผนโปรเจกต์ที่ส่งตรวจ','Submitted ProjectPlan'],FTE_PLAN_REQUEST:['คำขอปรับชั่วโมง FTE Plan','FTE plan adjustment requested'],FTE_OWNER_REVIEW:['รายการ FTE ที่ต้องตรวจ','FTE owner review']
};
const hours=(value:number)=>`${Number.isInteger(value)?value:Number(value.toFixed(2))}h`;

export function ProjectReview({bootstrap,refreshKey,refreshing}:{bootstrap:WorkspaceBootstrap;refreshKey?:string;refreshing:boolean}){
 const {language}=useI18n(),params=useSearchParams(),th=language==='th',t=(thai:string,english:string)=>th?thai:english;
 const projectId=params?.get('project')??'',teamId=params?.get('team')??'',ownerId=params?.get('owner')??'';
 const weekStart=params?.get('weekStart')||bangkokWeekStart(new Date());
 const actorKey=JSON.stringify([bootstrap.session.workspaceId??bootstrap.session.mode,bootstrap.actorScope]);
 const ownerScope=JSON.stringify([actorKey,projectId,teamId]);
 const reviewParams=new URLSearchParams({project:projectId,weekStart});
 if(teamId)reviewParams.set('team',teamId);
 if(ownerId)reviewParams.set('owner',ownerId);
 const query=reviewParams.toString(),identity=actorKey+'|'+query;
 const [result,setResult]=useState<{identity:string;ownerScope:string;page:ProjectReviewPage}|null>(null),[loading,setLoading]=useState(true),[failure,setFailure]=useState<{identity:string;status?:number;message:string}|null>(null),[exportError,setExportError]=useState('');
 const active=useRef<AbortController|null>(null),generation=useRef(0),resultRef=useRef(result);resultRef.current=result;
 const [catalog,setCatalog]=useState<{actorKey:string;value:TaskContext}|null>(null),[catalogError,setCatalogError]=useState(''),[catalogRetry,setCatalogRetry]=useState(0);
 useEffect(()=>{
  const abort=new AbortController();setCatalogError('');
  void getTaskContext(abort.signal).then(value=>{if(!abort.signal.aborted)setCatalog({actorKey,value});}).catch(()=>{if(!abort.signal.aborted)setCatalogError('unavailable');});
  return()=>abort.abort();
 },[actorKey,refreshKey,catalogRetry]);
 const load=useCallback(async(preserve=false)=>{
  active.current?.abort();const abort=new AbortController(),id=++generation.current;active.current=abort;
  setLoading(true);setFailure(null);setExportError('');
  const previous=resultRef.current;
  if(previous?.ownerScope!==ownerScope||(!preserve&&previous.identity===identity))setResult(null);
  if(!projectId){setLoading(false);return;}
  try{const page=await api<ProjectReviewPage>('/api/project-review?'+query,{signal:abort.signal});if(!abort.signal.aborted&&id===generation.current)setResult({identity,ownerScope,page});}
  catch(reason){
   if(abort.signal.aborted||id!==generation.current)return;
   const status=reason instanceof ApiError?reason.status:undefined;
   if(status===401||status===403||status===404)setResult(null);
   setFailure({identity,status,message:reason instanceof Error?reason.message:'Review unavailable'});
  }
  finally{if(!abort.signal.aborted&&id===generation.current)setLoading(false);}
 },[identity,ownerScope,projectId,query]);
 useEffect(()=>{void load();return()=>active.current?.abort();},[load,refreshKey]);
 const page=result?.identity===identity?result.page:null,projects=catalog?.actorKey===actorKey?catalog.value.projects:[];
 const error=failure?.identity===identity?(ownerId&&failure.status===403
  ?t('คุณไม่มีสิทธิ์ดูรายงานนี้ตามตัวกรองที่เลือก','You cannot view this review with the selected filters.')
  :failure.message):'';
 const scopedProjects=teamId?projects.filter(project=>catalog?.value.access?.projectTeams.some(row=>row.projectId===project.id&&row.teamId===teamId)):projects;
 const owners=result?.ownerScope===ownerScope?result.page.ownerOptions??[]:[];
 const selectedOwner=owners.find(owner=>owner.id===ownerId);
 const set=(key:'team'|'project'|'owner'|'weekStart',value:string)=>{
  const url=new URL(window.location.href);
  if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
  if(key==='team')url.searchParams.delete('project');
  if(key==='team'||key==='project')url.searchParams.delete('owner');
  window.history.replaceState(null,'',url.pathname+url.search);
 };
 const canExport=Boolean(page&&!loading&&!error),displayTime=(value:string)=>new Intl.DateTimeFormat(th?'th-TH':'en-GB',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'}).format(new Date(value));
 const taskScope=page?{project:page.project.id,...(page.query.teamId?{team:page.query.teamId}:{}),...(page.query.ownerId?{owner:page.query.ownerId}:{})}:null;
 return <section className="project-review-workspace" aria-label={t('ทบทวนโปรเจกต์รายสัปดาห์','Weekly project review')}>
  <div className="panel project-review-controls">
   <Field label={t('ทีม','Team')}><select value={teamId} onChange={event=>set('team',event.target.value)}><option value="">{t('ทุกทีมที่เข้าถึงได้','All accessible teams')}</option>{bootstrap.teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}</select></Field>
   <Field label={t('โปรเจกต์','Project')}><select value={projectId} onChange={event=>set('project',event.target.value)}><option value="">{t('เลือกโปรเจกต์','Choose a project')}</option>{scopedProjects.map(project=><option key={project.id} value={project.id}>{project.title}{project.archived?t(' (คลัง)',' (archived)'):''}</option>)}</select></Field>
   <Field label={t('ผู้รับผิดชอบ','Owner')}>
    <select className="project-review-owner-select" value={ownerId} disabled={!ownerId&&!owners.length} onChange={event=>set('owner',event.target.value)}>
     <option value="">{t('ผู้รับผิดชอบทั้งหมด','All owners')}</option>
     {ownerId&&!selectedOwner&&<option value={ownerId} disabled>{loading?t('กำลังตรวจผู้รับผิดชอบ…','Checking owner…'):t('ไม่มีผู้รับผิดชอบในขอบเขตนี้','Owner unavailable in this scope')}</option>}
     {owners.map(owner=><option key={owner.id} value={owner.id}>{owner.name}</option>)}
    </select>
   </Field>
   <Field label={t('สัปดาห์ FTE เริ่มวันจันทร์','FTE week starting Monday')}><input type="date" value={weekStart} onChange={event=>set('weekStart',event.target.value?bangkokWeekStart(event.target.value):'')}/></Field>
   <div className="project-review-actions"><button type="button" className="button secondary" disabled={!canExport} onClick={()=>window.print()}><Printer size={16}/>{t('พิมพ์รายงาน','Print review')}</button><button type="button" className="button secondary" disabled={!canExport} onClick={()=>{if(!page)return;void exportFile('project-review-'+page.project.id+'-'+page.weekStart,['project','view','checkedAt','fteWeek','source','title','reason','owner','requester','sourceDate','sourceStatus','sourceCheckedAt','plannedHours','actualHours','planEntryCount','actualEntryCount','taskTotal','taskDone','taskOpen','taskBlocked','taskOverdue','taskReview','canAct','href','taskUnscheduled'],projectReviewExportRows(page,language),'csv').catch(()=>setExportError('failed'));}}><Download size={16}/>{t('ดาวน์โหลดรายงาน CSV','Download review CSV')}</button></div>
  </div>
  {catalogError&&<div className="warning-banner project-review-screen-only" role="alert"><span>{t('โหลดรายชื่อโปรเจกต์ไม่สำเร็จ รายงานที่เลือกยังอ่านได้','Project choices unavailable. The selected review can still be read.')}</span><button className="button secondary" onClick={()=>setCatalogRetry(value=>value+1)}>{t('ลองโหลดรายชื่ออีกครั้ง','Retry project choices')}</button></div>}
  {exportError&&<p className="error-banner project-review-screen-only" role="alert">{t('ดาวน์โหลดไม่สำเร็จ กรุณาลองอีกครั้ง','Download failed. Please try again.')}</p>}
  <p className="muted project-review-screen-only" role="status" aria-live="polite">{loading?t(page?'กำลังตรวจข้อมูลใหม่…':'กำลังโหลดรายงาน…',page?'Refreshing review…':'Loading review…'):error?t('โหลดรายงานไม่สำเร็จ','Could not load review'):!projectId?t('เลือกโปรเจกต์เพื่ออ่านรายงาน','Choose a project to read the review'):t('ตรวจข้อมูลแล้ว','Review checked')}</p>
  {error&&<div className="error-banner project-review-screen-only" role="alert"><span>{error}</span><button type="button" className="button secondary" onClick={()=>void load(true)}>{t('ลองโหลดรายงานอีกครั้ง','Retry review')}</button></div>}
  {!projectId&&!loading&&<Empty title={t('เลือกโปรเจกต์เพื่อเริ่มทบทวน','Choose a project to start reviewing')}/>}
  {page&&<div className="project-review-report">
   <header className="panel project-review-summary"><h2>{page.project.title}</h2>{page.project.archived&&<span className="count-pill">{t('โปรเจกต์ในคลัง','Archived project')}</span>}<dl className="project-review-windows"><div><dt>{t('ข้อมูลล่าสุด ณ เวลาตรวจ','Latest state checked at')}</dt><dd><time dateTime={page.latestStateCheckedAt}>{displayTime(page.latestStateCheckedAt)}</time> · Asia/Bangkok</dd></div><div><dt>{t('สัปดาห์ FTE','FTE week')}</dt><dd>{page.weekStart} – {page.sources.fte.window?.to??page.weekStart}</dd></div><div><dt>{t('ผู้รับผิดชอบโปรเจกต์','Project owner')}</dt><dd>{page.project.ownerName??t('ไม่มีชื่อในขอบเขตที่อ่านได้','Name unavailable in this scope')}</dd></div></dl>
   <p className="small muted">{t('งาน ความเสี่ยง การตัดสินใจ และแผนคือข้อมูลล่าสุด ส่วนชั่วโมง FTE เป็นสัปดาห์ที่เลือก รายงานนี้ไม่ได้เก็บ snapshot ย้อนหลัง','Tasks, governance and plans use the latest checked state. FTE hours use the selected week. This review is not a historical snapshot.')}</p>
   {page.query.ownerId&&selectedOwner&&<p className="small">{t('เฉพาะงานของ','Tasks assigned to')} <strong>{selectedOwner.name}</strong></p>}
   <dl className="project-review-metrics">{[
    {label:t('งานทั้งหมดที่นำมาคำนวณ','Counted tasks'),value:page.facts.total},
    {label:t('งานเสร็จ','Done tasks'),value:page.facts.done,filter:{status:'DONE'}},
    {label:t('งานที่ยังเปิด','Open tasks'),value:page.facts.open,filter:{queue:'open'}},
    {label:t('ติดปัญหา','Blocked tasks'),value:page.facts.blocked,filter:{status:'BLOCKED'}},
    {label:t('เกินกำหนด','Overdue tasks'),value:page.facts.overdue,filter:{queue:'overdue'}},
    {label:t('รอการตรวจ','Tasks in review'),value:page.facts.review,filter:{status:'IN_REVIEW'}},
    {label:t('งานเปิดที่ยังไม่มีกำหนดส่ง','Open tasks without a due date'),value:page.facts.unscheduled,filter:{queue:'unscheduled'}},
   ].map(({label,value,filter})=><div key={label}>
    <dt>{filter&&value>0?<Link className="project-review-metric-link" prefetch={false} href={{pathname:'/tasks',query:{...taskScope,...filter}}}>{label}</Link>:label}</dt>
    <dd>{value}</dd>
   </div>)}</dl></header>
   {canExport&&!refreshing&&<ProjectReviewBrief key={JSON.stringify([identity,language,page.latestStateCheckedAt,refreshKey])}
    page={page} query={query} language={language} csrf={bootstrap.session.csrf}
    refresh={()=>void load()} deny={status=>{
     setResult(null);
     setFailure({identity,status,message:t('ไม่สามารถเข้าถึงรายงานนี้ได้ กรุณาตรวจสิทธิ์แล้วลองใหม่','Review unavailable. Check your access and try again.')});
    }}/>}
   <section className="panel project-review-sources" aria-label={t('การตรวจข้อมูลแต่ละแหล่ง','Source checks')}><h3>{t('การตรวจข้อมูลแต่ละแหล่ง','Source checks')}</h3><dl>{[{id:'pm',label:'PM',source:page.sources.pm},{id:'fte',label:'FTE',source:page.sources.fte},{id:'kpi',label:'KPI',source:page.sources.outcomes}].map(({id,label,source})=><div key={id}><dt>{label}</dt><dd><span className="count-pill">{source.status==='ready'?t('พร้อมอ่าน','Ready'):t('ไม่มีข้อมูลขณะนี้','Unavailable')}</span><br/><time dateTime={source.checkedAt}>{displayTime(source.checkedAt)}</time> · Asia/Bangkok</dd></div>)}</dl><p className="small muted">{t('แต่ละแหล่งมีเวลาตรวจข้อมูลของตัวเอง','Each source has its own check time.')}</p></section>
   <section className="panel project-review-hours" aria-label={t('ชั่วโมงรายงานรายสัปดาห์','Weekly review hours')}><h3>{t('ชั่วโมง FTE ของสัปดาห์ที่เลือก','FTE hours for the selected week')}</h3>{page.weeklyHours?<><dl><div><dt>Plan</dt><dd>{page.weeklyHours.planEntryCount?hours(page.weeklyHours.plannedHours):t('ไม่มีรายการ','No entries')}</dd></div><div><dt>Actual</dt><dd>{page.weeklyHours.actualEntryCount?hours(page.weeklyHours.actualHours):t('ไม่มีรายการ','No entries')}</dd></div></dl>{!page.weeklyHours.planEntryCount&&!page.weeklyHours.actualEntryCount&&<p>{t('ไม่มีรายการ Plan หรือ Actual ที่บันทึกในสัปดาห์นี้','No Plan or Actual entries recorded this week')}</p>}</>:<div className="warning-banner" role="alert"><span>{t('ไม่มีข้อมูล FTE ขณะนี้','FTE unavailable')}</span><button className="button secondary project-review-screen-only" disabled={loading} onClick={()=>void load(true)}>{t('ลองโหลด FTE อีกครั้ง','Retry FTE')}</button></div>}<p className="small muted">{t('ชั่วโมงที่บันทึกของงานในโปรเจกต์ตามสิทธิ์ ไม่ใช่เปอร์เซ็นต์สำเร็จของโปรเจกต์','Recorded effort for permitted project tasks; hours do not measure project completion.')}</p></section>
   <section className="project-review-items" aria-label={t('เรื่องที่ต้องติดตาม','Items needing attention')}><h3>{t('เรื่องที่ต้องติดตาม','Items needing attention')}</h3>{page.items.length?page.items.map(item=><article className="panel project-review-item" key={item.id}><div><span className="eyebrow">{item.sourceKind==='PROJECT_PLAN'?'ProjectPlan':item.sourceKind==='DUE_CHANGE'?t('กำหนดส่ง','Due change'):item.sourceKind}</span><h4>{item.title}</h4><ul>{item.reasons.map(reason=><li key={reason}>{reasonLabels[reason]?.[th?0:1]??reason}</li>)}</ul><dl><div><dt>{t('ผู้รับผิดชอบ','Owner')}</dt><dd>{item.ownerName??t('ไม่มีชื่อในขอบเขตที่อ่านได้','Name unavailable in this scope')}</dd></div>{item.requesterName&&<div><dt>{t('ผู้เสนอคำขอ','Requester')}</dt><dd>{item.requesterName}</dd></div>}{item.dueDate&&<div><dt>{t('กำหนดส่ง','Due date')}</dt><dd>{item.dueDate}</dd></div>}{item.sourceUpdatedAt&&<div><dt>{t('เวลาที่บันทึกต้นทาง','Recorded source time')}</dt><dd><time dateTime={item.sourceUpdatedAt}>{displayTime(item.sourceUpdatedAt)}</time></dd></div>}</dl></div><footer>{!item.canAct&&<span className="count-pill">{t('อ่านอย่างเดียว','Read only')}</span>}<Link className="button secondary" href={item.href}>{t('เปิดข้อมูลต้นทาง','Open source')}</Link></footer></article>):<Empty title={t('ไม่มีรายการที่ต้องติดตาม','No items need attention')}/>}</section>
   <section className="panel project-review-outcomes"><h3>{t('KPI ที่เชื่อมโยงไว้','Connected Outcomes')}</h3>{page.outcomes===null?<div className="warning-banner" role="alert"><span>{t('ไม่มีข้อมูล KPI ขณะนี้','KPI unavailable')}</span><button className="button secondary project-review-screen-only" disabled={loading} onClick={()=>void load(true)}>{t('ลองโหลด KPI อีกครั้ง','Retry KPI')}</button></div>:page.outcomes.length?<ul>{page.outcomes.map(outcome=><li key={outcome.id}><Link href={outcome.href}>{outcome.title}</Link></li>)}</ul>:<p className="muted">{t('ไม่มี KPI ที่เชื่อมโยงและอ่านได้ในขอบเขตนี้','No linked KPI is readable in this scope')}</p>}<p className="small muted">{t('ข้อมูลที่เชื่อมโยงไว้ ไม่ได้สรุปผลเชิงเหตุและผลจากชั่วโมงทำงาน','Explicit links provide context; effort does not establish causal KPI contribution.')}</p></section>
  </div>}
 </section>;
}
