'use client';
import {useContext,useEffect,useRef,useState,type ChangeEvent} from 'react';
import {ArrowDownToLine,ArrowUpFromLine} from 'lucide-react';
import {Dialog} from '@/components/ui/dialog';
import {useI18n} from '@/lib/i18n/provider';
import {columns,exportRows,prepareImport,type DataRow,type ImportKind,type ImportRow} from '@/domain/data-transfer';
import {parseEnvelope} from '@/domain/validation';
import {exportFile,readImportFile} from '@/lib/transfer-files';
import {readPending,readRecoveryMarker,recoveryKey} from '@/lib/request-recovery';
import {ApiError,type WorkspaceBootstrap} from '@/lib/client';
import type {ViewProps} from './shared';
import type {WorkspaceData} from '@/domain/model';
import {clientWorkspaceAdmin} from '@/lib/access-client';
import {ExportScopeContext,type ExportLease} from './export-scope';
import type {TaskSurfaceScope} from './task-scope-gate';

export function ExportControl({name,rows,headers,loadRows,disabled=false}:{name:string;rows?:object[];headers?:string[];loadRows?:(lease:ExportLease)=>Promise<object[]>;disabled?:boolean}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const scope=useContext(ExportScopeContext),[format,setFormat]=useState<'csv'|'xlsx'>('csv'),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=useRef<ExportLease|null>(null),mounted=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;active.current?.cancel();};},[]);
 async function start(){
  if(disabled||active.current||!scope?.ready)return;
  const lease=scope.acquire();if(!lease)return;active.current=lease;
  const cancel=()=>{if(active.current!==lease)return;active.current=null;lease.release();if(mounted.current)setBusy(false);};
  lease.signal.addEventListener('abort',cancel,{once:true});
  if(lease.signal.aborted){cancel();return;}
  setBusy(true);setError('');
  try{
   lease.assertCurrent();const selected=(loadRows?await loadRows(lease):rows??[]) as DataRow[];
   lease.assertCurrent();await exportFile(name,headers??[...new Set(selected.flatMap(Object.keys))],selected,format,lease.assertCurrent);
  }catch(e){if(active.current===lease&&lease.isCurrent()&&mounted.current)setError(e instanceof Error?e.message:t('ส่งออกไม่สำเร็จ','Export failed'));}
  finally{lease.signal.removeEventListener('abort',cancel);if(active.current===lease){active.current=null;lease.release();if(mounted.current)setBusy(false);}}
 }
 return <div className="transfer-export"><label className="sr-only" htmlFor={'format-'+name}>{t('รูปแบบส่งออก','Export format')}</label><select id={'format-'+name} value={format} onChange={e=>setFormat(e.target.value as 'csv'|'xlsx')} disabled={busy||disabled||!scope?.ready}><option value="csv">CSV</option></select><button className="button secondary" disabled={busy||disabled||!scope?.ready} onClick={()=>void start()}><ArrowDownToLine size={16}/>{busy?t('กำลังส่งออก…','Exporting…'):t('ส่งออก','Export')}</button>{error&&<span role="alert" className="transfer-error">{error}</span>}</div>;
}

type Batch={kind:ImportKind;rows:ImportRow[];createdAt:string};
class InvalidImportBatch extends Error {}
function warnBeforeUnloadWhilePending(){const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);}
const batchCommands:Record<ImportKind,readonly string[]>={tasks:['CREATE_TASK','CREATE_SUBTASK','UPDATE_TASK'],projects:['CREATE_PROJECT','UPDATE_PROJECT'],governance:['CREATE_GOVERNANCE','UPDATE_GOVERNANCE'],members:['INVITE_MEMBER','UPDATE_MEMBER'],workstreams:['CREATE_WORKSTREAM','UPDATE_WORKSTREAM'],updates:['ADD_UPDATE']};
function parseSavedBatch(raw:string|null,kind:ImportKind):Batch|null{
 if(raw===null)return null;
 try{
  const value:unknown=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value))throw Error();const batch=value as Partial<Batch>;
  if(batch.kind!==kind||typeof batch.createdAt!=='string'||!Array.isArray(batch.rows)||batch.rows.length>200)throw Error();
  const ids=new Set<string>(),lines=new Set<number>();
  for(const row of batch.rows){
   if(!row||typeof row!=='object'||!Number.isSafeInteger(row.line)||row.line<2||typeof row.requestId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(row.requestId)||ids.has(row.requestId)||lines.has(row.line)||!['ready','invalid','saved','failed','checking','skipped'].includes(row.state)||!row.input||typeof row.input!=='object'||Array.isArray(row.input)||(row.reason!==undefined&&typeof row.reason!=='string')||(row.resultId!==undefined&&typeof row.resultId!=='string'))throw Error();
   ids.add(row.requestId);lines.add(row.line);
   if(row.command){const parsed=parseEnvelope({requestId:row.requestId,command:row.command});if(!batchCommands[kind].includes(parsed.command.type))throw Error();}
   else if(['ready','failed','checking','saved'].includes(row.state))throw Error();
   if(row.state==='saved'&&!row.resultId?.trim())throw Error();
  }
  return batch as Batch;
 }catch{throw new InvalidImportBatch();}
}
type DataTransferProps=Omit<ViewProps,'data'>&{data?:WorkspaceData;actorScope?:WorkspaceBootstrap['actorScope'];kind:ImportKind;rows:object[];exportHeaders?:string[];exportName?:string;loadRows?:(lease:ExportLease)=>Promise<object[]>;loadData?:()=>Promise<WorkspaceData>;taskScope?:TaskSurfaceScope};
export function DataTransfer({kind,rows,exportHeaders,exportName,loadRows,loadData,actorScope,taskScope,...props}:DataTransferProps){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const exportScope=useContext(ExportScopeContext),templateActive=useRef(false);
 const {session,data,mutate,busy}=props,workspaceAdmin=data?clientWorkspaceAdmin(data,session):actorScope?actorScope.workspaceRole==='WORKSPACE_ADMIN':session.actor.role==='PM',teamManager=data?(data.access?.manageableTeamIds?.length??0)>0:Boolean(actorScope?.teamRoles.some(row=>row.role==='TEAM_PM')),canImport=workspaceAdmin||!['members','workstreams','projects'].includes(kind)||(kind==='workstreams'&&teamManager);
 const key=`pm-import:${session.workspaceId??session.mode}:${session.actor.id}:${kind}`,backupKey='pm-import-clear-backup:v1:'+encodeURIComponent(key);
 const [open,setOpen]=useState(false),[dialogRequest,setDialogRequest]=useState(0),[batch,setBatch]=useState<Batch|null>(null),[running,setRunning]=useState(false),[error,setError]=useState(''),[clearRecovery,setClearRecovery]=useState(false),[unreadable,setUnreadable]=useState(false);
 const current=useRef<Batch|null>(null),rawBatch=useRef<string|null>(null),ownerLease=useRef<object|null>(null),importTrigger=useRef<HTMLButtonElement|null>(null),stop=useRef(false),fileActive=useRef(false),runningRef=useRef(false);
 const updateRunning=(value:boolean)=>{runningRef.current=value;setRunning(value);};
 useEffect(()=>{const lease={};ownerLease.current=lease;current.current=null;rawBatch.current=null;stop.current=false;fileActive.current=false;runningRef.current=false;setRunning(false);setBatch(null);setError('');setClearRecovery(false);setUnreadable(false);let backupKnown=false;try{const backup=localStorage.getItem(backupKey);backupKnown=true;setClearRecovery(backup!==null);const raw=localStorage.getItem(key),saved=parseSavedBatch(raw,kind);rawBatch.current=raw;if(saved){current.current=saved;setBatch(saved);}}catch{setUnreadable(true);if(!backupKnown)setClearRecovery(true);/* Preserve unreadable recovery bytes; later writes must not replace them. */}return()=>{if(ownerLease.current===lease)ownerLease.current=null;stop.current=true;};},[key,backupKey,kind]);
 useEffect(()=>{if(!canImport)setOpen(false);},[canImport]);
 const conflict=()=>Error(t('รายการนำเข้าเปลี่ยนหรือกำลังใช้อยู่ในแท็บอื่น กรุณาตรวจรายการที่บันทึกไว้ก่อน','This import changed or is in use in another tab. Review the saved batch before continuing.'));
 const recoveryRequired=()=>Error(t('ต้องกู้รายการนำเข้าเดิมก่อนดำเนินการต่อ','Restore the saved import before continuing.'));
 const assertNoClearRecovery=()=>{if(localStorage.getItem(backupKey)!==null)throw recoveryRequired();};
 const showBatchError=(error:unknown,fallback:string)=>{try{if(localStorage.getItem(backupKey)!==null)setClearRecovery(true);}catch{setClearRecovery(true);}if(error instanceof InvalidImportBatch){setUnreadable(true);setError('');}else setError(error instanceof Error?error.message:fallback);};
 const withBatchLock=async<T,>(work:()=>Promise<T>):Promise<T>=>{if(!navigator.locks)throw Error(t('เบราว์เซอร์นี้ไม่รองรับการประสานรายการนำเข้า','This browser cannot safely coordinate imports.'));return navigator.locks.request('pm-import-lock:v1:'+key,{ifAvailable:true},async lock=>{if(!lock)throw conflict();return work();});};
 const writeBatch=(expected:string|null,next:Batch,lease:object):string=>{if(localStorage.getItem(key)!==expected)throw conflict();const raw=JSON.stringify(next);localStorage.setItem(key,raw);if(localStorage.getItem(key)!==raw)throw Error(t('ตรวจสอบการบันทึกรายการนำเข้าไม่ได้ กรุณาตรวจรายการเดิม','Could not verify the saved import. Review the original batch.'));if(ownerLease.current===lease){rawBatch.current=raw;current.current=next;setBatch(next);}return raw;};
 const batchIdentity=(value:Batch)=>JSON.stringify({kind:value.kind,createdAt:value.createdAt,rows:value.rows.map(row=>({line:row.line,requestId:row.requestId,input:row.input,command:row.command}))});
 async function importContext(){if(loadData)return loadData();if(data)return data;throw new Error(t('ต้องโหลดข้อมูลพื้นที่ทำงานก่อนนำเข้า','Workspace data is required before importing.'));}
 async function selectFile(event:ChangeEvent<HTMLInputElement>){
  const element=event.currentTarget,file=element.files?.[0],lease=ownerLease.current;if(!file||!lease||unreadable||fileActive.current||runningRef.current)return;
  const binding=exportScope?.captureFileScope();if(!canImport||!binding){element.value='';return;}
  const initialRevision=binding.revision(),releaseUnload=warnBeforeUnloadWhilePending();fileActive.current=true;setError('');updateRunning(true);let stale=false,expectedRevision=initialRevision;
  try{
   const input=await readImportFile(file);if(!binding.isCurrent()||binding.revision()!==initialRevision){stale=true;return;}
   const pending=importContext(),revision=binding.revision();expectedRevision=revision;const context=await pending;
   if(taskScope&&!await taskScope.waitForRead(binding,revision)||!binding.isCurrent()||binding.revision()!==revision){stale=true;return;}
   const next={kind,rows:prepareImport(kind,input,context,session),createdAt:new Date().toISOString()};
   await withBatchLock(async()=>{if(ownerLease.current!==lease||!binding.isCurrent()||binding.revision()!==expectedRevision){stale=true;return;}assertNoClearRecovery();if(rawBatch.current!==null||current.current!==null)throw conflict();writeBatch(null,next,lease);});
  }catch(e){if(ownerLease.current!==lease||!binding.isCurrent()||binding.revision()!==expectedRevision)stale=true;else{element.value='';showBatchError(e,'Could not read file');}}
  finally{releaseUnload();if(stale)element.value='';if(ownerLease.current===lease){if(stale)setError(t('สิทธิ์หรือข้อมูลเปลี่ยนระหว่างเตรียมไฟล์ กรุณาเลือกไฟล์อีกครั้ง','Access or data changed while preparing the file. Select it again.'));fileActive.current=false;updateRunning(false);}}
 }
 async function run(){
  const lease=ownerLease.current,original=current.current;if(!canImport||!lease||!original||unreadable||runningRef.current)return;const binding=exportScope?.captureFileScope();if(!binding)return;const revision=binding.revision(),valid=()=>ownerLease.current===lease&&binding.isCurrent()&&binding.revision()===revision,releaseUnload=warnBeforeUnloadWhilePending();let working=structuredClone(original),expected=rawBatch.current,started=false;updateRunning(true);setError('');stop.current=false;
  try{await withBatchLock(async()=>{
   if(!valid())return;assertNoClearRecovery();if(expected===null||localStorage.getItem(key)!==expected)throw conflict();
   const persist=(next:Batch)=>{expected=writeBatch(expected,next,lease);working=next;};
   for(let i=0;i<working.rows.length&&!stop.current;i++){
    if(!valid())break;
    const row=working.rows[i];if(!row.command||!['ready','failed','checking'].includes(row.state))continue;
    const journal=readPending(localStorage,recoveryKey(session.workspaceId??session.mode,session.actor.id));
    if(journal&&(journal.requestId!==row.requestId||JSON.stringify(journal.command)!==JSON.stringify(row.command)))throw Error(t('มีคำขออื่นที่ต้องตรวจสอบก่อนนำเข้าต่อ','Resolve the other pending request before continuing this import.'));
    if(row.state==='checking'&&!journal)throw Error(t('ผลของรายการนี้ต้องได้รับการตรวจสอบก่อนลองอีกครั้ง','This import result requires review before the row can be retried.'));
    let next=structuredClone(working);next.rows[i].state='checking';persist(next);started=true;
    if(!valid()){next=structuredClone(working);next.rows[i]=row;persist(next);break;}
    let result:Awaited<ReturnType<typeof mutate>>;
    try{result=await mutate(row.command,row.requestId,{deferRefresh:true,scopeGuard:valid,...(journal?{expectedPending:journal}:{})});if(!result)throw Error('No confirmed result');}
    catch(e){const recovery=recoveryKey(session.workspaceId??session.mode,session.actor.id),pending=readPending(localStorage,recovery),marker=readRecoveryMarker(localStorage,recovery);next=structuredClone(working);next.rows[i].state=!pending&&marker?.requestId===row.requestId&&marker.state==='first-rejected'?'failed':'checking';next.rows[i].reason=e instanceof Error?e.message:'Import failed';persist(next);if(!valid()||next.rows[i].state==='checking'||(e instanceof ApiError&&(e.code==='CONFLICT'||e.status===401||e.status===403)))break;continue;}
    next=structuredClone(working);next.rows[i]={...next.rows[i],state:'saved',resultId:result.id,reason:undefined};persist(next);
   }
  });}catch(e){if(ownerLease.current===lease)showBatchError(e,'Import stopped');}finally{try{if(started&&valid())await props.refresh();}catch(e){if(ownerLease.current===lease)showBatchError(e,'Could not refresh after importing');}finally{releaseUnload();if(ownerLease.current===lease)updateRunning(false);}}
 }
 async function clearBatch(){
  const lease=ownerLease.current,seen=current.current,expected=rawBatch.current,scope=exportScope?.captureFileScope();if(!canImport||!scope||!lease||!seen||unreadable||expected===null||runningRef.current||seen.rows.some(row=>row.state==='checking'))return;const revision=scope.revision();
  if(seen.rows.some(row=>row.state==='ready'||row.state==='failed')&&!window.confirm(t('ล้างรายการนำเข้าที่ยังไม่เสร็จ?','Clear this unfinished import?')))return;
  try{await withBatchLock(async()=>{await navigator.locks.request(recoveryKey(session.workspaceId??session.mode,session.actor.id),{ifAvailable:true},async lock=>{
   if(!lock||ownerLease.current!==lease||!scope.isCurrent()||scope.revision()!==revision||localStorage.getItem(key)!==expected)throw conflict();assertNoClearRecovery();const pending=readPending(localStorage,recoveryKey(session.workspaceId??session.mode,session.actor.id));if(pending&&seen.rows.some(row=>row.requestId===pending.requestId))throw conflict();
   const finish=()=>{if(ownerLease.current===lease){rawBatch.current=null;current.current=null;setBatch(null);setClearRecovery(false);setUnreadable(false);setError('');}};let mainVerified=false;
   try{localStorage.setItem(backupKey,expected);if(localStorage.getItem(backupKey)!==expected)throw Error(t('ตรวจสอบสำเนาสำรองไม่ได้','Could not verify the import recovery copy.'));localStorage.removeItem(key);if(localStorage.getItem(key)!==null)throw Error(t('ตรวจสอบการล้างรายการนำเข้าไม่ได้','Could not verify that the import was cleared.'));mainVerified=true;localStorage.removeItem(backupKey);if(localStorage.getItem(backupKey)!==null)throw Error(t('ตรวจสอบสำเนาสำรองไม่ได้','Could not verify the import recovery copy.'));finish();}
   catch(error){if(mainVerified){try{if(localStorage.getItem(key)===null&&localStorage.getItem(backupKey)===null){finish();return;}}catch{/* Keep the prior view when storage cannot be inspected. */}}throw error;}
  });});}catch(e){if(ownerLease.current===lease){try{setClearRecovery(localStorage.getItem(backupKey)!==null);}catch{setClearRecovery(true);}setError(e instanceof Error?e.message:'Could not clear the import');}}
 }
 async function restoreClearedBatch(){
  const lease=ownerLease.current,previous=current.current,scope=exportScope?.captureFileScope();if(!canImport||!scope||!lease||runningRef.current)return;const revision=scope.revision();
  try{await withBatchLock(async()=>{
   if(ownerLease.current!==lease||!scope.isCurrent()||scope.revision()!==revision)return;const raw=localStorage.getItem(backupKey);if(raw===null){const primary=localStorage.getItem(key),alreadyRestored=parseSavedBatch(primary,kind);if(!alreadyRestored||previous&&batchIdentity(previous)!==batchIdentity(alreadyRestored))throw recoveryRequired();if(ownerLease.current===lease){rawBatch.current=primary;current.current=alreadyRestored;setBatch(alreadyRestored);setClearRecovery(false);setUnreadable(false);setError('');}return;}const saved=parseSavedBatch(raw,kind);if(!saved)throw recoveryRequired();if(previous&&batchIdentity(previous)!==batchIdentity(saved))throw conflict();
   const existing=localStorage.getItem(key);if(existing!==null&&existing!==raw)throw conflict();if(existing===null){localStorage.setItem(key,raw);if(localStorage.getItem(key)!==raw)throw Error(t('ตรวจสอบการกู้รายการนำเข้าไม่ได้','Could not verify the restored import.'));}
   localStorage.removeItem(backupKey);if(localStorage.getItem(backupKey)!==null)throw recoveryRequired();if(ownerLease.current===lease){rawBatch.current=raw;current.current=saved;setBatch(saved);setClearRecovery(false);setUnreadable(false);setError('');}
  });}catch(e){if(ownerLease.current===lease){setClearRecovery(true);if(e instanceof InvalidImportBatch){setUnreadable(true);setError('');}else setError(e instanceof Error?e.message:'Could not restore the import');}}
 }
 async function reviewSavedBatch(){
  const lease=ownerLease.current,previous=current.current,scope=exportScope?.captureFileScope();if(!canImport||!scope||!lease||runningRef.current)return;const revision=scope.revision();
  try{await withBatchLock(async()=>{
   if(ownerLease.current!==lease||!scope.isCurrent()||scope.revision()!==revision)return;assertNoClearRecovery();const raw=localStorage.getItem(key),saved=parseSavedBatch(raw,kind);
   if(previous&&(!saved||batchIdentity(previous)!==batchIdentity(saved)))throw conflict();
   if(ownerLease.current===lease){rawBatch.current=raw;current.current=saved;setBatch(saved);setUnreadable(false);setError('');}
  });}catch(e){if(ownerLease.current===lease)showBatchError(e,'Could not review the saved import');}
 }
 const template=async()=>{
  if(templateActive.current)return;const scope=exportScope?.captureFileScope();if(!scope)return;templateActive.current=true;
  const pending=importContext(),revision=scope.revision(),current=()=>scope.isCurrent()&&scope.revision()===revision;
  const assertCurrent=()=>{if(!current())throw Error('Export scope changed');};
  try{const context=await pending;if(taskScope&&!await taskScope.waitForRead(scope,revision))return;assertCurrent();
  const values:DataRow={id:'',version:'',title:'Example',description:'',ownerId:session.actor.id,workstream:context.workstreams.find(w=>w.active!==false)?.id??'',projectId:'',priority:'NORMAL',dueDate:'',requiresReview:false,workType:'BAU',estimatedHours:8,parentTaskId:'',status:'NOT_STARTED'};
  if(kind==='governance')Object.assign(values,{kind:'RISK',projectId:context.projects.find(p=>!p.archived)?.id??'',status:'OPEN',outcome:'PROPOSED',mitigation:'Next action',likelihood:3,impact:3});
  if(kind==='projects')Object.assign(values,{startDate:'',archived:false});
  if(kind==='members')Object.assign(values,{name:'Example member',email:'member@example.com',role:'MEMBER',active:true});
  if(kind==='workstreams')Object.assign(values,{name:'Example workstream',active:true});
  if(kind==='updates')Object.assign(values,{id:context.tasks.find(task=>task.status==='IN_REVIEW')?.id??'',kind:'PROGRESS',message:'Progress update'});
  await exportFile(kind+'-template',columns[kind],[values],'csv',assertCurrent);
  }catch(error){if(current())throw error;}finally{templateActive.current=false;}
 };
 const exportResults=async()=>{
  const lease=ownerLease.current,expected=rawBatch.current;if(!lease||!batch||unreadable||expected===null)return;const scope=exportScope?.captureFileScope();if(!scope)return;
  const revision=scope.revision(),current=()=>scope.isCurrent()&&scope.revision()===revision,assertCurrent=()=>{if(!current())throw Error('Export scope changed');};
  try{await withBatchLock(async()=>{const assertBatch=()=>{assertCurrent();assertNoClearRecovery();if(ownerLease.current!==lease||localStorage.getItem(key)!==expected)throw conflict();};assertBatch();await exportFile(kind+'-import-results',['line','state','reason','resultId'],batch.rows.map(r=>({line:r.line,state:r.state,reason:r.reason,resultId:r.resultId})),'csv',assertBatch);});}
  catch(e){if(current()&&ownerLease.current===lease)showBatchError(e,'Could not export the import results');}
 };
 return <><div className="transfer-toolbar"><ExportControl name={exportName??kind} rows={exportRows(kind,rows)} headers={exportHeaders??columns[kind]} loadRows={loadRows?async lease=>exportRows(kind,await loadRows(lease)):undefined}/>{canImport&&<button ref={importTrigger} className="button secondary" disabled={busy||!exportScope?.ready} onClick={()=>{if(!exportScope?.captureFileScope())return;if(open)setDialogRequest(value=>value+1);else setOpen(true);}}><ArrowUpFromLine size={16}/>{batch||taskScope&&open?t('นำเข้า / ดำเนินการต่อ','Import / resume'):t('นำเข้า','Import')}</button>}</div>{open&&canImport&&<Dialog title={t('นำเข้าข้อมูล','Import data')} wide closeDisabled={running} onClose={()=>setOpen(false)} suspended={!exportScope?.ready||!!taskScope&&!taskScope.ready} suspensionVersion={taskScope?.version} canRestore={taskScope?.canRestoreDialog??(()=>{const active=document.activeElement;return !active||active===document.body||active===document.documentElement||active===importTrigger.current;})} resumeRequest={dialogRequest}><div className="dialog-body transfer-dialog">
  <p>{t('ตรวจสอบก่อนบันทึก รหัสเดิมใช้แก้ไข เว้นรหัสว่างเพื่อสร้างใหม่ ต้องระบุเวอร์ชันเดิมเมื่อแก้ไข','Review before saving. Existing IDs update records; blank IDs create records. Updates require the exported version.')}</p>
  <p className="small">{kind==='updates'?t('ระบุ id ของงาน และ kind เป็น PROGRESS, BLOCKER หรือ FOLLOW_UP การอนุมัติยังทำในหน้าตรวจงาน','Use the task ID and PROGRESS, BLOCKER or FOLLOW_UP. Approvals remain in Reviews.'):t('ใช้รหัสสมาชิก โปรเจกต์ และกลุ่มงานจากไฟล์ส่งออก วันที่ YYYY-MM-DD สถานะงาน ผลอนุมัติ การเก็บเข้าคลัง และการปิดกลุ่มงานเปลี่ยนผ่านหน้าจอเดิม','Use member, project and workstream IDs from exports. Dates: YYYY-MM-DD. Task status, approval outcomes, archiving and workstream activation use the existing workspace actions.')}</p>
  {kind==='tasks'&&<p className="small">{t('นำเข้างานหลักก่อน แล้วใช้ id ของงานหลักใน parentTaskId เพื่อนำเข้างานย่อย การแก้ไขรายละเอียดงานที่ส่งตรวจจะกลับเป็นกำลังทำ','Import parent tasks first, then use their exported IDs in parentTaskId for subtasks. Editing task details returns submitted work to In progress.')}</p>}
  <button className="button secondary" disabled={running||!exportScope?.ready} onClick={()=>void template().catch(e=>setError(String(e)))}>{t('ดาวน์โหลดเทมเพลต CSV','Download CSV template')}</button>
  {!batch&&<label className="form-field"><span>{t('ไฟล์ CSV ไม่เกิน 5 MB / 200 แถว','CSV file, up to 5 MB / 200 rows')}</span><input type="file" accept=".csv" disabled={running||busy||clearRecovery||unreadable} onChange={event=>void selectFile(event)}/></label>}
  {(error||clearRecovery||unreadable)&&<><p className="error-banner" role="alert">{error||(unreadable?t('ไม่สามารถอ่านรายการนำเข้าที่บันทึกไว้ ข้อมูลเดิมยังคงอยู่','The saved import is unreadable. Its original data has been kept.'):t('พบสำเนารายการนำเข้าที่ยังต้องกู้คืน','An import recovery copy needs to be restored.'))}</p><button className="button secondary" type="button" disabled={running||busy} onClick={()=>void (clearRecovery?restoreClearedBatch():reviewSavedBatch())}>{clearRecovery?t('กู้รายการนำเข้าที่บันทึกไว้','Restore saved batch'):unreadable?t('ลองอ่านรายการที่บันทึกอีกครั้ง','Retry reading saved batch'):t('ตรวจรายการนำเข้าที่บันทึกไว้','Review saved batch')}</button></>}
  {batch&&<><p role="status">{t('พร้อม','Ready')}: {batch.rows.filter(r=>r.state==='ready').length} · {t('บันทึกแล้ว','Saved')}: {batch.rows.filter(r=>r.state==='saved').length} · {t('ผิดพลาด','Errors')}: {batch.rows.filter(r=>r.state==='invalid'||r.state==='failed').length} · {t('รอยืนยัน','Checking')}: {batch.rows.filter(r=>r.state==='checking').length} · {t('ข้าม','Skipped')}: {batch.rows.filter(r=>r.state==='skipped').length}</p>
   <div className="transfer-preview">{batch.rows.map(row=><details key={row.line}><summary>{t('แถว','Row')} {row.line} · {String(row.input.title??row.input.name??row.input.id??'')} · {row.state}</summary><pre>{JSON.stringify(row.input,null,2)}</pre>{row.reason&&<p role="alert">{row.reason}</p>}{row.resultId&&<p>ID: {row.resultId}</p>}</details>)}</div>
   <div className="dialog-actions"><button className="button secondary" disabled={running||clearRecovery||unreadable||!exportScope?.ready} onClick={()=>void exportResults()}>{t('ดาวน์โหลดผลลัพธ์','Download results')}</button>
   {batch.rows.some(r=>r.command&&['ready','failed','checking'].includes(r.state))&&<button className="button primary" disabled={running||busy||clearRecovery||unreadable} onClick={()=>void run()}><ArrowUpFromLine size={16}/>{running?t('กำลังนำเข้า…','Importing…'):t('นำเข้าแถวที่ใช้ได้ / ลองอีกครั้ง','Import valid rows / retry')}</button>}
   {running&&<button className="button secondary" onClick={()=>{stop.current=true;}}>{t('หยุดหลังแถวปัจจุบัน','Stop after current row')}</button>}
   <button className="button secondary" disabled={running||clearRecovery||unreadable||batch.rows.some(r=>r.state==='checking')} onClick={()=>void clearBatch()}>{t('ล้างรายการ / เลือกไฟล์ใหม่','Clear batch / choose new file')}</button></div></>}
 </div></Dialog>}</>;
}
