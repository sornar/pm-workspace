'use client';
import {useEffect,useRef,useState} from 'react';
import {ArrowDownToLine,ArrowUpFromLine} from 'lucide-react';
import {Dialog} from '@/components/ui/dialog';
import {useI18n} from '@/lib/i18n/provider';
import {columns,exportRows,prepareImport,type DataRow,type ImportKind,type ImportRow} from '@/domain/data-transfer';
import {exportFile,readImportFile} from '@/lib/transfer-files';
import {readPending,recoveryKey} from '@/lib/request-recovery';
import {ApiError,type WorkspaceBootstrap} from '@/lib/client';
import type {ViewProps} from './shared';
import type {WorkspaceData} from '@/domain/model';
import {clientWorkspaceAdmin} from '@/lib/access-client';

export function ExportControl({name,rows,headers,loadRows,disabled=false}:{name:string;rows?:object[];headers?:string[];loadRows?:()=>Promise<object[]>;disabled?:boolean}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [format,setFormat]=useState<'csv'|'xlsx'>('csv'),[busy,setBusy]=useState(false),[error,setError]=useState('');
 return <div className="transfer-export"><label className="sr-only" htmlFor={'format-'+name}>{t('รูปแบบส่งออก','Export format')}</label><select id={'format-'+name} value={format} onChange={e=>setFormat(e.target.value as 'csv'|'xlsx')} disabled={busy||disabled}><option value="csv">CSV</option></select><button className="button secondary" disabled={busy||disabled} onClick={async()=>{setBusy(true);setError('');try{const selected=(loadRows?await loadRows():rows??[]) as DataRow[];await exportFile(name,headers??[...new Set(selected.flatMap(Object.keys))],selected,format);}catch(e){setError(e instanceof Error?e.message:t('ส่งออกไม่สำเร็จ','Export failed'));}finally{setBusy(false);}}}><ArrowDownToLine size={16}/>{busy?t('กำลังส่งออก…','Exporting…'):t('ส่งออก','Export')}</button>{error&&<span role="alert" className="transfer-error">{error}</span>}</div>;
}

type Batch={kind:ImportKind;rows:ImportRow[];createdAt:string};
type DataTransferProps=Omit<ViewProps,'data'>&{data?:WorkspaceData;actorScope?:WorkspaceBootstrap['actorScope'];kind:ImportKind;rows:object[];exportHeaders?:string[];exportName?:string;loadRows?:()=>Promise<object[]>;loadData?:()=>Promise<WorkspaceData>};
export function DataTransfer({kind,rows,exportHeaders,exportName,loadRows,loadData,actorScope,...props}:DataTransferProps){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const {session,data,mutate,busy}=props,workspaceAdmin=data?clientWorkspaceAdmin(data,session):actorScope?actorScope.workspaceRole==='WORKSPACE_ADMIN':session.actor.role==='PM',teamManager=data?(data.access?.manageableTeamIds?.length??0)>0:Boolean(actorScope?.teamRoles.some(row=>row.role==='TEAM_PM')),canImport=workspaceAdmin||!['members','workstreams','projects'].includes(kind)||(kind==='workstreams'&&teamManager);
 const key=`pm-import:${session.workspaceId??session.mode}:${session.actor.id}:${kind}`;
 const [open,setOpen]=useState(false),[batch,setBatch]=useState<Batch|null>(null),[running,setRunning]=useState(false),[error,setError]=useState('');
 const current=useRef<Batch|null>(null),stop=useRef(false);
 useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem(key)??'null');if(saved?.kind===kind&&Array.isArray(saved.rows)){current.current=saved;setBatch(saved);}}catch{/* Ignore malformed local recovery data and start with no batch. */}return()=>{stop.current=true;};},[key,kind]);
 const persist=(next:Batch)=>{localStorage.setItem(key,JSON.stringify(next));current.current=next;setBatch(next);};
 async function importContext(){if(loadData)return loadData();if(data)return data;throw new Error(t('ต้องโหลดข้อมูลพื้นที่ทำงานก่อนนำเข้า','Workspace data is required before importing.'));}
 useEffect(()=>{if(!running)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[running]);
 async function run(){
  if(!current.current)return;setRunning(true);setError('');stop.current=false;
  try{for(let i=0;i<current.current.rows.length&&!stop.current;i++){
   const row=current.current.rows[i];if(!row.command||row.state==='saved'||row.state==='invalid')continue;
   let next=structuredClone(current.current);next.rows[i].state='checking';persist(next);
   try{const result=await mutate(row.command,row.requestId,{deferRefresh:true});if(!result)throw Error('No confirmed result');next=structuredClone(current.current!);next.rows[i]={...next.rows[i],state:'saved',resultId:result.id,reason:undefined};persist(next);}
   catch(e){const pending=readPending(localStorage,recoveryKey(session.workspaceId??session.mode,session.actor.id));next=structuredClone(current.current!);next.rows[i].state=pending?'checking':'failed';next.rows[i].reason=e instanceof Error?e.message:'Import failed';persist(next);if(pending||(e instanceof ApiError&&(e.code==='CONFLICT'||e.status===401||e.status===403)))break;}
  }}catch(e){setError(e instanceof Error?e.message:'Import stopped');}finally{try{await props.refresh();}finally{setRunning(false);}}
 }
 const template=async()=>{
  const context=await importContext();
  const values:DataRow={id:'',version:'',title:'Example',description:'',ownerId:session.actor.id,workstream:context.workstreams.find(w=>w.active!==false)?.id??'',projectId:'',priority:'NORMAL',dueDate:'',requiresReview:false,workType:'BAU',estimatedHours:8,parentTaskId:'',status:'NOT_STARTED'};
  if(kind==='governance')Object.assign(values,{kind:'RISK',projectId:context.projects.find(p=>!p.archived)?.id??'',status:'OPEN',outcome:'PROPOSED',mitigation:'Next action',likelihood:3,impact:3});
  if(kind==='projects')Object.assign(values,{startDate:'',archived:false});
  if(kind==='members')Object.assign(values,{name:'Example member',email:'member@example.com',role:'MEMBER',active:true});
  if(kind==='workstreams')Object.assign(values,{name:'Example workstream',active:true});
  if(kind==='updates')Object.assign(values,{id:context.tasks.find(task=>task.status==='IN_REVIEW')?.id??'',kind:'PROGRESS',message:'Progress update'});
  return exportFile(kind+'-template',columns[kind],[values],'csv');
 };
 return <><div className="transfer-toolbar"><ExportControl name={exportName??kind} rows={exportRows(kind,rows)} headers={exportHeaders??columns[kind]} loadRows={loadRows?async()=>exportRows(kind,await loadRows()):undefined}/>{canImport&&<button className="button secondary" disabled={busy} onClick={()=>setOpen(true)}><ArrowUpFromLine size={16}/>{batch?t('นำเข้า / ดำเนินการต่อ','Import / resume'):t('นำเข้า','Import')}</button>}</div>{open&&<Dialog title={t('นำเข้าข้อมูล','Import data')} wide closeDisabled={running} onClose={()=>setOpen(false)}><div className="dialog-body transfer-dialog">
  <p>{t('ตรวจสอบก่อนบันทึก รหัสเดิมใช้แก้ไข เว้นรหัสว่างเพื่อสร้างใหม่ ต้องระบุเวอร์ชันเดิมเมื่อแก้ไข','Review before saving. Existing IDs update records; blank IDs create records. Updates require the exported version.')}</p>
  <p className="small">{kind==='updates'?t('ระบุ id ของงาน และ kind เป็น PROGRESS, BLOCKER หรือ FOLLOW_UP การอนุมัติยังทำในหน้าตรวจงาน','Use the task ID and PROGRESS, BLOCKER or FOLLOW_UP. Approvals remain in Reviews.'):t('ใช้รหัสสมาชิก โปรเจกต์ และกลุ่มงานจากไฟล์ส่งออก วันที่ YYYY-MM-DD สถานะงาน ผลอนุมัติ การเก็บเข้าคลัง และการปิดกลุ่มงานเปลี่ยนผ่านหน้าจอเดิม','Use member, project and workstream IDs from exports. Dates: YYYY-MM-DD. Task status, approval outcomes, archiving and workstream activation use the existing workspace actions.')}</p>
  {kind==='tasks'&&<p className="small">{t('นำเข้างานหลักก่อน แล้วใช้ id ของงานหลักใน parentTaskId เพื่อนำเข้างานย่อย การแก้ไขรายละเอียดงานที่ส่งตรวจจะกลับเป็นกำลังทำ','Import parent tasks first, then use their exported IDs in parentTaskId for subtasks. Editing task details returns submitted work to In progress.')}</p>}
  <button className="button secondary" disabled={running} onClick={()=>void template().catch(e=>setError(String(e)))}>{t('ดาวน์โหลดเทมเพลต CSV','Download CSV template')}</button>
  {!batch&&<label className="form-field"><span>{t('ไฟล์ CSV ไม่เกิน 5 MB / 200 แถว','CSV file, up to 5 MB / 200 rows')}</span><input type="file" accept=".csv" disabled={running||busy} onChange={async e=>{const file=e.target.files?.[0];if(!file)return;setError('');setRunning(true);try{const input=await readImportFile(file),context=await importContext();persist({kind,rows:prepareImport(kind,input,context,session),createdAt:new Date().toISOString()});}catch(e){setError(e instanceof Error?e.message:'Could not read file');}finally{setRunning(false);}}}/></label>}
  {error&&<p className="error-banner" role="alert">{error}</p>}
  {batch&&<><p role="status">{t('พร้อม','Ready')}: {batch.rows.filter(r=>r.state==='ready').length} · {t('บันทึกแล้ว','Saved')}: {batch.rows.filter(r=>r.state==='saved').length} · {t('ผิดพลาด','Errors')}: {batch.rows.filter(r=>r.state==='invalid'||r.state==='failed').length} · {t('รอยืนยัน','Checking')}: {batch.rows.filter(r=>r.state==='checking').length} · {t('ข้าม','Skipped')}: {batch.rows.filter(r=>r.state==='skipped').length}</p>
   <div className="transfer-preview">{batch.rows.map(row=><details key={row.line}><summary>{t('แถว','Row')} {row.line} · {String(row.input.title??row.input.name??row.input.id??'')} · {row.state}</summary><pre>{JSON.stringify(row.input,null,2)}</pre>{row.reason&&<p role="alert">{row.reason}</p>}{row.resultId&&<p>ID: {row.resultId}</p>}</details>)}</div>
   <div className="dialog-actions"><button className="button secondary" disabled={running} onClick={()=>void exportFile(kind+'-import-results',['line','state','reason','resultId'],batch.rows.map(r=>({line:r.line,state:r.state,reason:r.reason,resultId:r.resultId})),'csv').catch(e=>setError(String(e)))}>{t('ดาวน์โหลดผลลัพธ์','Download results')}</button>
   {batch.rows.some(r=>r.command&&['ready','failed','checking'].includes(r.state))&&<button className="button primary" disabled={running||busy} onClick={()=>void run()}><ArrowUpFromLine size={16}/>{running?t('กำลังนำเข้า…','Importing…'):t('นำเข้าแถวที่ใช้ได้ / ลองอีกครั้ง','Import valid rows / retry')}</button>}
   {running&&<button className="button secondary" onClick={()=>{stop.current=true;}}>{t('หยุดหลังแถวปัจจุบัน','Stop after current row')}</button>}
   <button className="button secondary" disabled={running||batch.rows.some(r=>r.state==='checking')} onClick={()=>{if(batch.rows.some(r=>r.state==='ready'||r.state==='failed')&&!window.confirm(t('ล้างรายการนำเข้าที่ยังไม่เสร็จ?','Clear this unfinished import?')))return;try{localStorage.removeItem(key);current.current=null;setBatch(null);}catch(e){setError(String(e));}}}>{t('ล้างรายการ / เลือกไฟล์ใหม่','Clear batch / choose new file')}</button></div></>}
 </div></Dialog>}</>;
}
