'use client';
import {useCallback,useEffect,useState} from 'react';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import type {WorkspaceBootstrap} from '@/lib/client';
import type {SessionInfo} from '@/domain/model';
import type {BauScheduleDefinition,BauStatus} from '@/domain/bau-model';
import type {BauPreviewRow} from '@/domain/bau-view';
import {bauBangkokToday,bauDefaultWindow,describeBauRule} from '@/domain/bau-presentation';
import {parseBauDefinition} from '@/domain/bau-envelope';
import {getRecurringBau,getRecurringBauEditor,getRecurringBauDetail,getRecurringBauHistory,getRecurringBauPreview,previewRecurringBauDefinition} from '@/lib/recurring-bau-client';
import {useI18n} from '@/lib/i18n/provider';
import {Dialog} from '@/components/ui/dialog';
import {Empty,Field} from './shared';
import {BauTemplateFields} from './recurring-bau-fields';
import {BauThisForm,BauSkipForm,BauFutureForm} from './recurring-bau-edits';
import {RecurringBauPendingRecovery} from './recurring-bau-pending-recovery';
import {useBauRead,useBauRefresh,useBauWriter,useBauDraftGuard} from './recurring-bau-hooks';
import './recurring-bau.css';

const statuses:BauStatus[]=['DRAFT','ACTIVE','PAUSED','ARCHIVED'];
const label=(status:BauStatus,th:boolean)=>th?({DRAFT:'แบบร่าง',ACTIVE:'ใช้งาน',PAUSED:'พัก',ARCHIVED:'เก็บถาวร'})[status]:({DRAFT:'Draft',ACTIVE:'Active',PAUSED:'Paused',ARCHIVED:'Archived'})[status];
function updateQuery(values:Record<string,string>,push=false){
 const url=new URL(window.location.href);
 for(const [key,value] of Object.entries(values))if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
 window.history[push?'pushState':'replaceState'](null,'',url.pathname+url.search+url.hash);
 window.dispatchEvent(new PopStateEvent('popstate'));
}
export function TaskSectionNav({active}:{active:'tasks'|'recurring'}){
 const {language}=useI18n(),th=language==='th';
 return <nav className="bau-section-nav" aria-label={th?'ส่วนงาน':'Task sections'}>
  <Link href="/tasks" aria-current={active==='tasks'?'page':undefined}>{th?'งานของทีม':'Team tasks'}</Link>
  <Link href="/tasks/recurring" aria-current={active==='recurring'?'page':undefined}>{th?'งานประจำตามรอบ':'Recurring BAU'}</Link>
 </nav>;
}
function Message({error,loading,retry,th}:{error:string;loading:boolean;retry:()=>void;th:boolean}){
 if(loading)return <p role="status">{th?'กำลังอ่านข้อมูลตามสิทธิ์…':'Loading scoped schedules…'}</p>;
 if(!error)return null;
 return <div className="error-banner" role="alert"><span>{error}</span><button className="button secondary" type="button" onClick={retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>;
}
export function RecurringBau({bootstrap,refreshKey}:{bootstrap:WorkspaceBootstrap;refreshKey?:string}){
 const {language}=useI18n(),th=language==='th';
 return <><TaskSectionNav active="recurring"/>{bootstrap.features.recurringBau
  ?<RecurringPage key={JSON.stringify([bootstrap.session.workspaceId??bootstrap.session.mode,bootstrap.session.actor.id,bootstrap.actorScope])} bootstrap={bootstrap} refreshKey={refreshKey}/>
  :<section className="panel" role="status">{th?'พื้นที่ทำงานนี้ยังไม่ได้ตั้งค่า Recurring BAU':'Recurring BAU storage is not configured for this workspace.'}</section>}</>;
}
function RecurringPage({bootstrap,refreshKey}:{bootstrap:WorkspaceBootstrap;refreshKey?:string}){
 const {language}=useI18n(),th=language==='th',params=useSearchParams();
 const session=bootstrap.session,scopeStamp=JSON.stringify([session.workspaceId??session.mode,session.actor.id,bootstrap.actorScope]);
 const [createOpen,setCreateOpen]=useState(false);
 const teamId=params?.get('teamId')??'',status=params?.get('status')??'',workstream=params?.get('workstream')??'',ownerId=params?.get('ownerId')??'',offset=Math.max(0,Number(params?.get('offset')??0)||0),selected=params?.get('schedule')??'';
 const {revision,refresh}=useBauRefresh(refreshKey);
 const listRead=useCallback((signal:AbortSignal)=>getRecurringBau({...(teamId?{teamId}:{}),...(status?{status:status as BauStatus}:{}),...(workstream?{workstream}:{}),...(ownerId?{ownerId}:{}),limit:20,offset},signal),[teamId,status,workstream,ownerId,offset]);
 const {data:page,error,loading}=useBauRead(JSON.stringify([teamId,status,workstream,ownerId,offset,scopeStamp]),listRead,revision);
 const writer=useBauWriter(session,scopeStamp);
 const managedTeams=bootstrap.teams.filter(row=>bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN'||bootstrap.actorScope.teamRoles.some(scope=>scope.teamId===row.id&&scope.role==='TEAM_PM'));
 const mayManage=managedTeams.length>0;
 const manageTeam=managedTeams.find(row=>row.id===teamId)?.id||managedTeams[0]?.id||'';
 const visibleTeams=bootstrap.teams.filter(row=>bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN'||bootstrap.actorScope.visibleTeamIds.includes(row.id));
 const ownerTeamKey=JSON.stringify(visibleTeams.filter(row=>!teamId||row.id===teamId).map(row=>row.id));
 const ownersRead=useCallback(async(signal:AbortSignal)=>{
  const contexts=await Promise.all((JSON.parse(ownerTeamKey) as string[]).map(id=>getRecurringBauEditor(id,signal)));
  return [...new Map(contexts.flatMap(context=>context.owners).map(owner=>[owner.id,owner])).values()].sort((a,b)=>a.name.localeCompare(b.name));
 },[ownerTeamKey]);
 const owners=useBauRead(ownerTeamKey,ownersRead,revision);
 const hasFilters=Boolean(teamId||status||workstream||ownerId);
 const clearFilters=()=>updateQuery({teamId:'',status:'',workstream:'',ownerId:'',offset:'',schedule:''});
 return <section className="bau-workspace" role="region" aria-label={th?'งานประจำตามรอบ':'Recurring BAU'}>
  <header className="bau-heading"><p className="muted">{th?'ดูตารางงานตามสิทธิ์ การดูตัวอย่างยังไม่สร้าง Task จนกว่าจะกด Confirm':'View schedules within your access. Preview does not create Tasks; explicit Confirm is required.'}</p>
   {mayManage&&<button type="button" className="button primary" disabled={writer.blocked||!manageTeam} onClick={()=>setCreateOpen(true)}>{th?'สร้างตารางงานใหม่':'New recurring schedule'}</button>}
  </header>
  <RecurringBauPendingRecovery session={session} scopeStamp={scopeStamp}/>
  <div className="panel bau-filters bau-list-filters">
   <Field label={th?'ทีม':'Team'}><select aria-label={th?'ทีม':'Team'} value={teamId} onChange={event=>updateQuery({teamId:event.target.value,workstream:'',ownerId:'',offset:'',schedule:''})}><option value="">{th?'ทีมที่เข้าถึงได้ทั้งหมด':'All accessible teams'}</option>{bootstrap.teams.filter(row=>bootstrap.actorScope.visibleTeamIds.includes(row.id)||bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN').map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Field label={th?'กลุ่มงาน':'Workstream'}><select aria-label="Workstream" value={workstream} onChange={event=>updateQuery({workstream:event.target.value,offset:'',schedule:''})}>
    <option value="">{th?'ทุกกลุ่มงานที่มองเห็น':'All accessible workstreams'}</option>
    {bootstrap.workstreams.filter(row=>(!teamId||row.teamId===teamId)&&(bootstrap.actorScope.workspaceRole==='WORKSPACE_ADMIN'||bootstrap.actorScope.visibleTeamIds.includes(row.teamId))).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
   </select></Field>
   <Field label={th?'สถานะ':'Status'}><select aria-label={th?'สถานะ':'Status'} value={status} onChange={event=>updateQuery({status:event.target.value,offset:'',schedule:''})}><option value="">{th?'ทุกสถานะ':'All statuses'}</option>{statuses.map(value=><option key={value} value={value}>{label(value,th)}</option>)}</select></Field>
   <Field label={th?'เจ้าของตารางงาน':'Schedule owner'} hint={owners.loading?(th?'กำลังอ่านรายชื่อที่เข้าถึงได้…':'Loading accessible owners…'):owners.error?(th?'อ่านรายชื่อไม่ได้ กรุณารีเฟรชเพื่อลองอีกครั้ง':'Owners unavailable. Refresh to try again.'):(th?'แสดงเฉพาะสมาชิกที่เข้าถึงได้ในทีมที่เลือก':'Only accessible members in the selected teams')}>
    <select aria-label={th?'เจ้าของตารางงาน':'Schedule owner'} value={ownerId} disabled={owners.loading||Boolean(owners.error)} onChange={event=>updateQuery({ownerId:event.target.value,offset:'',schedule:''})}>
     <option value="">{th?'เจ้าของที่เข้าถึงได้ทั้งหมด':'All accessible owners'}</option>
     {ownerId&&!owners.data?.some(owner=>owner.id===ownerId)&&<option value={ownerId} disabled>{th?'เจ้าของที่เลือกไม่พร้อมใช้งาน':'Selected owner unavailable'}</option>}
     {owners.data?.map(owner=><option key={owner.id} value={owner.id}>{owner.name}</option>)}
    </select>
   </Field>
   <div className="bau-filter-actions"><button type="button" className="button secondary" disabled={!hasFilters} onClick={clearFilters}>{th?'ล้างตัวกรอง':'Clear filters'}</button></div>
  </div>
  <Message error={error} loading={loading} retry={refresh} th={th}/>
  {!loading&&!error&&page?.items.length===0&&<Empty title={hasFilters?(th?'ไม่มีตารางงานตรงกับตัวกรอง':'No schedules match your filters'):(th?'ยังไม่มีตารางงานประจำในขอบเขตที่เข้าถึงได้':'No recurring schedules in your accessible teams yet')} description={hasFilters?(th?'ลองเปลี่ยนหรือล้างตัวกรองเพื่อดูตารางงานอื่น':'Change or clear the filters to see other schedules'):mayManage?(th?'เริ่มจากปุ่มสร้างตารางงานใหม่ แล้วตรวจตัวอย่างก่อนบันทึกแบบร่าง':'Start with New recurring schedule, then preview before saving a draft.'):(th?'ตารางงานที่คุณมีสิทธิ์จะปรากฏที่นี่เมื่อพร้อมใช้งาน':'Schedules you can access will appear here when available.')}/>}
  {!error&&<div className="bau-grid">{page?.items.map(row=><article className="panel bau-card" data-testid="bau-schedule-card" key={row.id}>
   <div className="bau-card-heading"><h3>{row.title}</h3><span className="count-pill">{label(row.status,th)}</span></div>
   <p className="muted">{row.workstreamName??(th?'Workstream ไม่พร้อมใช้งาน':'Workstream unavailable')} · {row.ownerName??(th?'ไม่พร้อมใช้งาน':'Unavailable')}</p>
   {row.sourceState==='BLOCKED'&&<p role="status">{th?'ข้อมูลอ้างอิงไม่พร้อมใช้งาน':'References unavailable'}</p>}
   <button type="button" className="button secondary" aria-label={(th?'เปิดตารางงาน ':'Open recurring schedule ')+row.title} onClick={()=>updateQuery({schedule:row.id},true)}>{th?'เปิดตารางงาน':'Open recurring schedule'}</button>
  </article>)}</div>}
  {page&&page.total>page.limit&&<nav className="bau-pagination" aria-label={th?'หน้าของตารางงาน':'Schedule pages'}>
   <button type="button" disabled={offset===0} onClick={()=>updateQuery({offset:String(Math.max(0,offset-page.limit)),schedule:''})}>{th?'ก่อนหน้า':'Previous'}</button>
   <span>{offset+1}–{Math.min(page.total,offset+page.items.length)} / {page.total}</span>
   <button type="button" disabled={offset+page.limit>=page.total} onClick={()=>updateQuery({offset:String(offset+page.limit),schedule:''})}>{th?'ถัดไป':'Next'}</button>
  </nav>}
  {selected&&<BauDetail key={selected} id={selected} session={session} scopeStamp={scopeStamp} refreshKey={revision} close={()=>updateQuery({schedule:''})} refreshList={refresh}/>}
  {createOpen&&<BauCreate key={manageTeam} teamId={manageTeam} teams={managedTeams} session={session} scopeStamp={scopeStamp} close={()=>setCreateOpen(false)} created={id=>{setCreateOpen(false);refresh();updateQuery({schedule:id},true);}}/>}
 </section>;
}
function Occurrences({items,th,selected,onToggle,onThis,onSkip}:{items:BauPreviewRow[];th:boolean;selected:string[];onToggle:(day:string)=>void;onThis?:(row:BauPreviewRow)=>void;onSkip?:(row:BauPreviewRow)=>void}){
 return <div className="bau-occurrences">{items.map(row=><article key={row.originalRecurrenceId} className="bau-occurrence" data-testid="bau-occurrence">
  <label><input type="checkbox" checked={selected.includes(row.originalRecurrenceId)} disabled={!row.canConfirm} aria-label={(th?'เลือกรอบ ':'Select occurrence ')+row.originalRecurrenceId} onChange={()=>onToggle(row.originalRecurrenceId)}/>
   <strong>{row.nominalDate}</strong></label>
  <span>{row.startDate} → {row.dueDate}</span>
  {row.task&&<span className="bau-occurrence-title">{row.task.title}</span>}
  <span className="count-pill">{row.status}</span>
  {row.status!=='SKIPPED'&&row.status!=='GENERATED'&&onThis&&<button type="button" className="button secondary" aria-label={th?'แก้ไขเฉพาะรอบนี้':'Edit this occurrence'} onClick={()=>onThis(row)}>{th?'แก้เฉพาะรอบ':'Edit this occurrence'}</button>}
  {row.status!=='SKIPPED'&&row.status!=='GENERATED'&&onSkip&&<button type="button" className="button secondary" aria-label={th?'ข้ามรอบนี้':'Skip occurrence'} onClick={()=>onSkip(row)}>{th?'ข้ามรอบ':'Skip occurrence'}</button>}
  {row.taskId&&<Link href={'/tasks?task='+encodeURIComponent(row.taskId)}>{(th?'เปิด Task ':'Open Task ')+row.originalRecurrenceId}</Link>}
  {row.reason&&<small>{row.reason}</small>}
 </article>)}</div>;
}
function BauDetail({id,session,scopeStamp,refreshKey,close,refreshList}:{id:string;session:SessionInfo;scopeStamp:string;refreshKey:string;close:()=>void;refreshList:()=>void}){
 const {language}=useI18n(),th=language==='th';
 const {revision,refresh}=useBauRefresh(refreshKey),writer=useBauWriter(session,scopeStamp);
 const detailRead=useCallback((signal:AbortSignal)=>getRecurringBauDetail(id,signal),[id]);
 const detail=useBauRead(id,detailRead,revision),schedule=detail.data;
 const [previewWindow,setPreviewWindow]=useState(()=>bauDefaultWindow()),[previewCursors,setPreviewCursors]=useState<string[]>([]);
 const previewAfter=previewCursors.at(-1),days=(Date.parse(previewWindow.endExclusive)-Date.parse(previewWindow.start))/86400000;
 const windowError=days<1||days>366||!Number.isFinite(days)?(th?'ช่วงเวลาต้องอยู่ระหว่าง 1–366 วัน':'Window must contain 1–366 calendar days.'):'';
 const previewRead=useCallback((signal:AbortSignal)=>getRecurringBauPreview(id,previewWindow.start,previewWindow.endExclusive,signal,{limit:12,...(previewAfter?{after:previewAfter}:{})}),[id,previewWindow.start,previewWindow.endExclusive,previewAfter]);
 const preview=useBauRead(JSON.stringify([id,previewWindow,previewAfter]),windowError?null:previewRead,revision);
 const [selected,setSelected]=useState<string[]>([]),[generated,setGenerated]=useState<Record<string,string>>({}),[catchUpReason,setCatchUpReason]=useState('');
 const [historyOpen,setHistoryOpen]=useState(false),[historyOffset,setHistoryOffset]=useState(0);
 const [thisRow,setThisRow]=useState<BauPreviewRow|null>(null),[skipRow,setSkipRow]=useState<BauPreviewRow|null>(null),[futureOpen,setFutureOpen]=useState(false);
 const [editorDirty,setEditorDirty]=useState(false);
 const allowClose=useBauDraftGuard(editorDirty,writer.busy,th?'ทิ้งการแก้ไขรอบงานที่ยังไม่บันทึก?':'Discard unsaved changes to this recurring schedule?');
 const exit=()=>{if(allowClose())close();};
 const cancelEditing=()=>{if(allowClose()){setEditorDirty(false);setThisRow(null);setSkipRow(null);setFutureOpen(false);}};
 const doneEditing=()=>{setEditorDirty(false);setThisRow(null);setSkipRow(null);setFutureOpen(false);refresh();refreshList();};
 const openThis=(row:BauPreviewRow)=>{if(!allowClose())return;setSkipRow(null);setFutureOpen(false);setThisRow(row);setEditorDirty(false);};
 const openSkip=(row:BauPreviewRow)=>{if(!allowClose())return;setThisRow(null);setFutureOpen(false);setSkipRow(row);setEditorDirty(false);};
 const historyRead=useCallback((signal:AbortSignal)=>getRecurringBauHistory(id,{limit:20,offset:historyOffset},signal),[id,historyOffset]);
 const history=useBauRead(id+':history:'+historyOffset,historyOpen?historyRead:null,revision);
 useEffect(()=>{setSelected([]);},[preview.data?.token,preview.data?.version]);
 useEffect(()=>{setPreviewCursors([]);},[schedule?.version]);
 const save=async()=>{if(!preview.data||!schedule||!selected.length)return;
  const result=await writer.write({type:'CONFIRM_BAU_OCCURRENCES',scheduleId:id,expectedVersion:schedule.version,previewToken:preview.data.token,selected, ...(catchUpReason.trim()?{catchUpReason:catchUpReason.trim()}:{})});
  if(Array.isArray(result)){setGenerated(Object.fromEntries(result.map(row=>[row.originalRecurrenceId,row.taskId])));setSelected([]);refresh();refreshList();}
 };
 const setStatus=async(status:'ACTIVE'|'PAUSED'|'ARCHIVED')=>{if(!schedule)return;
  const result=await writer.write({type:'SET_BAU_SCHEDULE_STATE',scheduleId:id,version:schedule.version,status});
  if(result){refresh();refreshList();}
 };
 const rows=preview.data?.items??[],selectedRows=rows.filter(row=>selected.includes(row.originalRecurrenceId));
 return <Dialog title={th?'ตารางงานประจำ':'Recurring schedule'} onClose={exit} wide closeDisabled={writer.busy}>
  <div className="bau-detail">
   <RecurringBauPendingRecovery session={session} scopeStamp={scopeStamp}/>
   <Message th={th} error={detail.error} loading={detail.loading} retry={refresh}/>
   {schedule&&<><header className="bau-detail-title"><h3>{schedule.title}</h3><span className="count-pill">{label(schedule.status,th)} · {th?'รุ่น':'Version'} {schedule.version}</span></header>
    <p className="muted">{schedule.sourceState==='BLOCKED'?(th?'ข้อมูลอ้างอิงไม่พร้อมใช้งาน':'Reference unavailable'):(schedule.definition?describeBauRule(schedule.definition.rule,language):'')}</p>
    <p className="muted">{th?'เจ้าของตารางงาน':'Schedule owner'}: {schedule.ownerName??'—'}</p>
    {schedule.capabilities.manage&&<div className="bau-actions">
     {schedule.status!=='ACTIVE'&&schedule.status!=='ARCHIVED'&&<button type="button" className="button secondary" disabled={writer.blocked} onClick={()=>{if(allowClose())void setStatus('ACTIVE');}}>{th?'เปิดใช้งานตารางงาน':'Activate schedule'}</button>}
     {schedule.status==='ACTIVE'&&<button type="button" className="button secondary" disabled={writer.blocked} onClick={()=>{if(allowClose())void setStatus('PAUSED');}}>{th?'พักตารางงาน':'Pause schedule'}</button>}
     {schedule.status!=='ARCHIVED'&&<button type="button" className="button secondary" disabled={writer.blocked} onClick={()=>{if(window.confirm(th?'เก็บตารางงานนี้ถาวร?':'Archive this schedule?'))void setStatus('ARCHIVED');}}>{th?'เก็บถาวร':'Archive schedule'}</button>}
     {schedule.status!=='ARCHIVED'&&schedule.definition&&<button type="button" className="button secondary" disabled={writer.blocked} onClick={()=>{if(!allowClose())return;setThisRow(null);setSkipRow(null);setEditorDirty(false);setFutureOpen(true);}}>{th?'แก้ตั้งแต่รอบถัดไป':'Edit Future'}</button>}
    </div>}
   </>}
   <h3>{th?'รอบงาน (12 รอบต่อหน้า)':'Occurrences (12 per page)'}</h3>
   <div className="bau-filters bau-preview-window">
    <Field label={th?'จากวันเดิม':'Original date from'}><input type="date" value={previewWindow.start} onChange={event=>{setPreviewCursors([]);setPreviewWindow(value=>({...value,start:event.target.value}));}}/></Field>
    <Field label={th?'ถึงก่อนวันเดิม':'Before original date'}><input type="date" value={previewWindow.endExclusive} onChange={event=>{setPreviewCursors([]);setPreviewWindow(value=>({...value,endExclusive:event.target.value}));}}/></Field>
   </div>
   {windowError&&<p role="alert">{windowError}</p>}
   <Message th={th} error={preview.error} loading={preview.loading} retry={refresh}/>
   {preview.data&&<><p className="muted">{th?'ดูตัวอย่างเท่านั้น ยังไม่มี Task ใหม่':'Preview only — no Tasks are created'} · {previewWindow.start} – {previewWindow.endExclusive}</p>
    <Occurrences items={rows.map(row=>({...row,taskId:generated[row.originalRecurrenceId]??row.taskId}))} th={th} selected={selected} onToggle={day=>setSelected(items=>items.includes(day)?items.filter(value=>value!==day):[...items,day])} onThis={schedule?.capabilities.manage&&!writer.blocked?openThis:undefined} onSkip={schedule?.capabilities.manage&&!writer.blocked?openSkip:undefined}/>
    <div className="bau-preview-summary" role="status" aria-label={th?'สรุปเฉพาะหน้า':'Preview page summary'}>
     {th?'เฉพาะหน้านี้':'This page'}: {th?'พร้อมสร้าง':'Ready'} {preview.data.summary.ready} · {th?'ย้อนหลังยังไม่สร้าง':'Overdue uncreated'} {preview.data.summary.overdue} · {th?'สร้างแล้ว':'Created'} {preview.data.summary.alreadyCreated} · {th?'ติดข้อจำกัด':'Blocked'} {preview.data.summary.blocked} · {th?'รอบก่อนที่ยังเปิดอยู่ในตารางที่มองเห็น':'Open prior cycles in visible schedule'} {preview.data.summary.openPrior}
    </div>
    {(previewCursors.length>0||preview.data.hasMore)&&<nav className="bau-pagination" aria-label={th?'หน้าของรอบงาน':'Occurrence pages'}>
     <button type="button" className="button secondary" disabled={!previewCursors.length||writer.busy} onClick={()=>setPreviewCursors(stack=>stack.slice(0,-1))}>{th?'รอบก่อนหน้า':'Previous occurrences'}</button>
     <span>{th?'หน้า':'Page'} {previewCursors.length+1}</span>
     <button type="button" className="button secondary" disabled={!preview.data.nextCursor||writer.busy} onClick={()=>setPreviewCursors(stack=>preview.data?.nextCursor?[...stack,preview.data.nextCursor]:stack)}>{th?'รอบถัดไป':'Next occurrences'}</button>
    </nav>}
    <div className="bau-actions">
     <Field label={th?'เหตุผลสร้างรอบย้อนหลัง (เมื่อจำเป็น)':'Overdue catch-up reason (if required)'}><input maxLength={1000} value={catchUpReason} onChange={event=>setCatchUpReason(event.target.value)}/></Field>
     <button type="button" className="button primary" disabled={writer.blocked||!schedule?.capabilities.confirm||!selectedRows.length||!selectedRows.every(row=>row.canConfirm)} onClick={()=>void save()}>{th?'สร้าง '+selected.length+' Tasks':'Create '+selected.length+' Tasks'}</button>
    </div>
   </>}
   {schedule&&thisRow&&<BauThisForm key={thisRow.originalRecurrenceId} row={thisRow} schedule={schedule} writer={writer} onDirtyChange={setEditorDirty} onApplied={doneEditing} onCancel={cancelEditing}/>}
   {schedule&&skipRow&&<BauSkipForm key={skipRow.originalRecurrenceId} row={skipRow} schedule={schedule} writer={writer} onDirtyChange={setEditorDirty} onApplied={doneEditing} onCancel={cancelEditing}/>}
   {schedule&&futureOpen&&<BauFutureForm key={schedule.version} schedule={schedule} session={session} writer={writer} onDirtyChange={setEditorDirty} onApplied={doneEditing} onCancel={cancelEditing}/>}
   {Object.entries(generated).filter(([day])=>!rows.some(row=>row.originalRecurrenceId===day)).map(([day,taskId])=><p key={day}><Link href={'/tasks?task='+encodeURIComponent(taskId)}>{(th?'เปิด Task ':'Open Task ')+day}</Link></p>)}
   {writer.error&&<p role="alert">{writer.error}</p>}
   {writer.message==='saved'&&<p role="status">{th?'บันทึกแล้ว':'Saved'}</p>}
   {writer.pending&&<p role="status">{th?'คำขอเดิมยังไม่ยืนยันผล ตรวจผลคำขอเดิมด้านบน':'Original request has an unknown outcome; check its original receipt above.'}</p>}
   {schedule&&<section className="bau-history">
    <button type="button" className="button secondary" onClick={()=>setHistoryOpen(value=>!value)} aria-expanded={historyOpen}>{th?'ประวัติรุ่น':'Version history'}</button>
    {historyOpen&&<div role="region" aria-label={th?'ประวัติตารางงาน':'Schedule history'}>
     <Message th={th} loading={history.loading} error={history.error} retry={refresh}/>
     {history.data?.items.map(row=><article className="bau-history-row" key={row.version}><strong>{th?'รุ่น':'Version'} {row.version}</strong> · {label(row.status,th)} · {row.updatedAt}</article>)}
     {history.data&&history.data.total>history.data.limit+historyOffset&&<button type="button" onClick={()=>setHistoryOffset(x=>x+20)}>{th?'หน้าถัดไป':'Next'}</button>}
    </div>}
   </section>}
  </div>
 </Dialog>;
}
function newBauDefinition(teamId:string):BauScheduleDefinition{
 const today=bauBangkokToday();
 return {id:'bau-'+crypto.randomUUID(),teamId,ownerId:'',task:{title:'',description:'',workstream:'',projectId:'',ownerId:'',priority:'NORMAL',estimatedHours:1,requiresReview:false},
  rule:{kind:'DAILY',anchor:today,interval:1},dueRule:{kind:'CALENDAR_DAYS',offset:0}};
}
function BauCreate({teamId,teams,session,scopeStamp,close,created}:{teamId:string;teams:WorkspaceBootstrap['teams'];session:SessionInfo;scopeStamp:string;close:()=>void;created:(id:string)=>void}){
 const {language}=useI18n(),th=language==='th';
 const [definition,setDefinition]=useState(()=>newBauDefinition(teamId));
 const [preview,setPreview]=useState<Awaited<ReturnType<typeof previewRecurringBauDefinition>>|null>(null);
 const [previewError,setPreviewError]=useState(''),[previewBusy,setPreviewBusy]=useState(false),[dirty,setDirty]=useState(false);
 const [fieldErrors,setFieldErrors]=useState<Record<string,string>>({});
 const writer=useBauWriter(session,scopeStamp);
 const allowClose=useBauDraftGuard(dirty,writer.busy||previewBusy,th?'ทิ้งแบบร่างตารางงานที่ยังไม่บันทึก?':'Discard unsaved recurring schedule draft?');
 const exit=()=>{if(allowClose())close();};
 const {revision:contextRevision,refresh:retryContext}=useBauRefresh(definition.teamId);
 const contextRead=useCallback((signal:AbortSignal)=>getRecurringBauEditor(definition.teamId,signal),[definition.teamId]);
 const context=useBauRead(definition.teamId,contextRead,contextRevision);
 const edit=(draft:BauScheduleDefinition)=>{setDefinition(draft);setPreview(null);setDirty(true);setPreviewError('');};
 const previewDraft=async()=>{
  setPreviewBusy(true);setPreviewError('');setPreview(null);
  try{const valid=parseBauDefinition(definition);
   const result=await previewRecurringBauDefinition(valid,bauDefaultWindow(),session.csrf);
   setPreview(result);
  }catch(cause){setPreviewError(cause instanceof Error?cause.message:'Preview unavailable.');}
  finally{setPreviewBusy(false);}
 };
 const save=async()=>{
  if(!preview)return;const result=await writer.write({type:'SAVE_BAU_SCHEDULE',definition});
  if(result&&!Array.isArray(result)){setDirty(false);created(result.id);}
 };
 return <Dialog title={th?'สร้างตารางงานใหม่':'New recurring schedule'} wide onClose={exit} closeDisabled={writer.busy||previewBusy}>
  <form className="bau-create" noValidate onChange={event=>{
   const input=event.target;
   if((input instanceof HTMLInputElement||input instanceof HTMLSelectElement||input instanceof HTMLTextAreaElement)&&input.validity.valid&&fieldErrors[input.name])setFieldErrors(current=>{const next={...current};delete next[input.name];return next;});
  }} onSubmit={event=>{
   event.preventDefault();
   const invalid=Array.from(event.currentTarget.elements).filter((element):element is HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement=>(element instanceof HTMLInputElement||element instanceof HTMLSelectElement||element instanceof HTMLTextAreaElement)&&!element.validity.valid);
   setFieldErrors(Object.fromEntries(invalid.map(input=>[input.name,input.validity.valueMissing?(th?'กรุณาระบุข้อมูลในช่องนี้':'This field is required.'):(th?'กรุณาตรวจสอบค่าที่ระบุในช่องนี้':'Check the value in this field.')])));
   if(invalid.length){invalid[0].focus({preventScroll:true});invalid[0].scrollIntoView({block:'center'});return;}
   void previewDraft();
  }}>
   <div className="bau-create-body">
   <RecurringBauPendingRecovery session={session} scopeStamp={scopeStamp}/>
   <Field label={th?'ทีม':'Team'}><select value={definition.teamId} onChange={event=>{setFieldErrors({});edit({...definition,teamId:event.target.value,ownerId:'',task:{...definition.task,ownerId:'',workstream:''}});}}>{teams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Message th={th} loading={context.loading} error={context.error} retry={retryContext}/>
   {Object.keys(fieldErrors).length>0&&<p role="alert" className="bau-field-error">{th?'กรุณาตรวจสอบช่องที่ระบุด้านล่างก่อนดูตัวอย่าง':'Check the highlighted fields before previewing.'}</p>}
   {context.data&&<BauTemplateFields context={context.data} definition={definition} onChange={edit} errors={fieldErrors}/>}

   {previewBusy&&<p role="status">{th?'กำลังคำนวณตัวอย่าง…':'Preparing preview…'}</p>}
   {previewError&&<p role="alert">{previewError}</p>}
   {writer.error&&<p role="alert">{writer.error}</p>}
   {preview&&<section role="region" aria-label={th?'ตัวอย่างแบบร่าง':'Draft preview'}>
    <h3>{th?'ตัวอย่างเท่านั้น ยังไม่สร้าง Task':'Preview only — no Tasks created'}</h3>
    <Occurrences items={preview.items} selected={[]} th={th} onToggle={()=>{}}/>
    <p>{th?'ตรวจแล้วกดบันทึกแบบร่างเพื่อดำเนินการต่อ':'Review before saving this draft.'}</p>
   </section>}
   </div>
   <div className="bau-actions">
    <button type="submit" className="button secondary" disabled={previewBusy||!context.data||context.loading||!!context.error}>{th?'ดูตัวอย่างตารางงาน':'Preview schedule'}</button>
    <button type="button" className="button primary" disabled={!preview||writer.blocked||previewBusy} onClick={()=>void save()}>{th?'บันทึกแบบร่าง':'Save draft'}</button>
    <button type="button" className="button secondary" disabled={writer.busy} onClick={exit}>{th?'ยกเลิก':'Cancel'}</button>
   </div>
  </form>
 </Dialog>;
}
