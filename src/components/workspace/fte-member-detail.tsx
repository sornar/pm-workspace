'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Plus,Trash2,Save,RefreshCw} from 'lucide-react';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {fteLabel} from '@/lib/i18n/fte-labels';
import {Dialog} from '@/components/ui/dialog';
import type {ViewProps} from './shared';
import {STATUS_LABEL,type Status,type WorkType} from '@/domain/model';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {clientWorkspaceAdmin} from '@/lib/access-client';

type Dimensions={taskId:string;taskTitle:string;projectId:string;workstreamId:string;teamId:string};
type PlanRow={id:string;memberId:string;weekStart:string;workType:WorkType;taskId:string;plannedHours:number;version:number;dimensions:Dimensions};
type ActualRow={id:string;memberId:string;workDate:string;workType:WorkType;taskId:string;entryMode:'DURATION'|'CLOCK';startTime:string;endTime:string;elapsedHours:number|null;actualHours:number;note:string;version:number;dimensions:Dimensions};
type EligibleTask={id:string;title:string;workType:WorkType;ownerId:string;status:string;workFinishedDate:string;dimensions:Dimensions};
type Detail={member:{id:string;name:string;role:'PM'|'MEMBER'};weekStart:string;summary:unknown;eligibleTasks:EligibleTask[];planAllocations:PlanRow[];actualEntries:ActualRow[];capacityOverride:unknown;capacityRequests:{id:string;currentCapacityHours:number|null;requestedCapacityHours:number;status:string}[];planRequests:{id:string;currentHours:number;requestedHours:number;status:string}[];weekSheet:{status:string;version:number}|null;reopenWindows:{id:string;reasonCategory:string;openedAt:string;expiresAt:string}[]};
type Tab='plan'|'actual'|'requests'|'history';
const tabs:Tab[]=['plan','actual','requests','history'];
const weekEnd=(week:string)=>{const d=new Date(week+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+6);return d.toISOString().slice(0,10);};
const hours=(value:number)=>`${Number.isInteger(value)?value:value.toFixed(1)}h`;

export function FteMemberDetail({data,session,mutate,busy,memberId,weekStart,initialTab='plan',onClose,onChanged}:{data:ViewProps['data'];session:ViewProps['session'];mutate:ViewProps['mutate'];busy:boolean;memberId:string;weekStart:string;initialTab?:Tab;onClose:()=>void;onChanged:()=>void}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [detail,setDetail]=useState<Detail|null>(null),[tab,setTab]=useState<Tab>(initialTab),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 const load=useCallback(async()=>{
  active.current?.abort();
  const controller=new AbortController();active.current=controller;
  setLoading(true);setError('');setDetail(null);
  try{
   const next=await api<Detail>(`/api/fte/member?memberId=${encodeURIComponent(memberId)}&weekStart=${weekStart}`,{signal:controller.signal});
   if(!controller.signal.aborted)setDetail(next);
  }catch(e){
   if(!controller.signal.aborted)setError(e instanceof Error?e.message:language==='th'?'โหลดรายละเอียดสมาชิกไม่สำเร็จ':'Could not load member detail');
  }finally{if(!controller.signal.aborted)setLoading(false);}
 },[memberId,weekStart,language]);
 const actorScopeKey=`${session.workspaceId??session.mode}:${session.actor.id}`;
 useEffect(()=>{void load();return()=>active.current?.abort();},[load,actorScopeKey]);
 useEffect(()=>{setTab(initialTab);},[initialTab,memberId]);
 const workspaceAdmin=clientWorkspaceAdmin(data,session),canEditActual=workspaceAdmin||session.actor.id===memberId;
 const saved=async()=>{await load();onChanged();};
 return <Dialog drawer title={t('รายละเอียด FTE สมาชิก','FTE member detail')} closeLabel={t('ปิดรายละเอียด FTE สมาชิก','Close FTE member detail')} onClose={onClose} closeDisabled={busy}>
  <div className="fte-member-content"><div className="fte-member-heading"><h2>{detail?.member.name??t('FTE สมาชิก','Member FTE')}</h2><p>{t('สัปดาห์','Week')} {weekStart} → {weekEnd(weekStart)}</p></div>
   <div className="fte-member-tabs" role="tablist" aria-label={t('ส่วน FTE สมาชิก','Member FTE sections')}>{tabs.map((value,index)=><button key={value} id={`fte-tab-${value}`} role="tab" tabIndex={tab===value?0:-1} aria-selected={tab===value} aria-controls={`fte-panel-${value}`} disabled={busy} onClick={()=>setTab(value)} onKeyDown={event=>{const next=event.key==='ArrowRight'?(index+1)%tabs.length:event.key==='ArrowLeft'?(index+tabs.length-1)%tabs.length:event.key==='Home'?0:event.key==='End'?tabs.length-1:null;if(next!==null){event.preventDefault();setTab(tabs[next]);document.getElementById(`fte-tab-${tabs[next]}`)?.focus();}}}>{({plan:t('แผน','Plan'),actual:t('ใช้จริง','Actual'),requests:t('คำขอ','Requests'),history:t('ประวัติ','History')})[value]}</button>)}</div>
   <div className="fte-member-body" role="tabpanel" id={`fte-panel-${tab}`} aria-labelledby={`fte-tab-${tab}`}>
    {error&&<div className="error-banner" role="alert">{error}<button className="button secondary" onClick={()=>void load()}><RefreshCw size={16}/>{t('ลองอีกครั้ง','Retry')}</button></div>}{loading&&<p className="muted" role="status">{t('กำลังโหลด…','Loading…')}</p>}
    {!loading&&!error&&detail&&<>{tab==='plan'&&<PlanTab detail={detail} isPm={workspaceAdmin} mutate={mutate} busy={busy} onSaved={saved}/>} {tab==='actual'&&<ActualTab detail={detail} canEdit={canEditActual} mutate={mutate} busy={busy} onSaved={saved}/>} {tab==='requests'&&<RequestsTab detail={detail}/>} {tab==='history'&&<HistoryTab detail={detail}/>}</>}
   </div>
  </div>
 </Dialog>;
}

function PlanTab({detail,isPm,mutate,busy,onSaved}:{detail:Detail;isPm:boolean;mutate:ViewProps['mutate'];busy:boolean;onSaved:()=>Promise<void>}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [kind,setKind]=useState<'BAU'|'ADHOC'>('BAU'),[newHours,setNewHours]=useState(''),[edit,setEdit]=useState<Record<string,string>>({}),[error,setError]=useState('');
 const planEditable=isPm&&detail.weekStart>=bangkokWeekStart(new Date());
 const saveNew=async()=>{const value=Number(newHours);if(!Number.isFinite(value)||value<=0)return setError(t('ชั่วโมง Plan ต้องมากกว่า 0','Plan hours must be greater than 0.'));try{await mutate({type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:detail.member.id,weekStart:detail.weekStart,workType:kind,taskId:'',plannedHours:value});setNewHours('');setError('');await onSaved();}catch(e){setError(e instanceof Error?e.message:t('บันทึก Plan ไม่สำเร็จ','Could not save Plan'));}};
 const saveExisting=async(row:PlanRow)=>{const value=Number(edit[row.id]??row.plannedHours);try{await mutate({type:'SAVE_FTE_PLAN',id:row.id,expectedVersion:row.version,memberId:row.memberId,weekStart:row.weekStart,workType:row.workType,taskId:row.taskId,plannedHours:value});await onSaved();}catch(e){setError(e instanceof Error?e.message:t('แก้ไข Plan ไม่สำเร็จ','Could not update Plan'));}};
 const remove=async(row:PlanRow)=>{try{await mutate({type:'DELETE_FTE_PLAN',id:row.id,version:row.version});await onSaved();}catch(e){setError(e instanceof Error?e.message:t('ลบ Plan ไม่สำเร็จ','Could not delete Plan'));}};
 return <fieldset className="fte-detail-stack" disabled={busy}>
  <div className="fte-section-heading"><div><h3>{t('แผนรายสัปดาห์','Weekly Plan')}</h3><p>{t('รายการที่ผูก Task ใช้สิทธิ์ตามเจ้าของงาน ส่วน BAU/ADHOC ที่ไม่ผูก Task ให้ PM จัดการ','Task-linked rows follow Task ownership. Unallocated BAU/ADHOC is PM-managed.')}</p></div></div>{error&&<div className="error-banner" role="alert">{error}</div>}
  {detail.planAllocations.length===0&&<p className="muted">{t('สัปดาห์นี้ยังไม่มีรายการ Plan','No Plan rows for this week.')}</p>}
  {detail.planAllocations.map(row=><div className="fte-ledger-row" key={row.id}><div><strong>{row.dimensions.taskTitle||t(`ไม่ผูกงาน ${row.workType}`,`Unallocated ${row.workType}`)}</strong><small>{row.workType}{row.dimensions.workstreamId?` · ${row.dimensions.workstreamId}`:''}</small></div>{planEditable&&!row.taskId?<><input aria-label={t(`ชั่วโมง Plan ${row.workType}`,`Plan hours ${row.workType}`)} type="number" min="0.25" step="0.25" value={edit[row.id]??String(row.plannedHours)} onChange={e=>setEdit(v=>({...v,[row.id]:e.target.value}))}/><button className="button secondary small-button" disabled={busy} onClick={()=>void saveExisting(row)}><Save size={14}/>{t('บันทึก','Save')}</button><button className="icon-button" aria-label={t(`ลบ Plan ${row.workType}`,`Delete ${row.workType} Plan`)} disabled={busy} onClick={()=>void remove(row)}><Trash2 size={15}/></button></>:<strong>{hours(row.plannedHours)}</strong>}</div>)}
  {planEditable&&<div className="fte-inline-editor"><h4><Plus size={15}/> {t('เพิ่ม Plan ที่ไม่ผูก Task','Add unallocated Plan')}</h4><div className="fte-inline-fields"><label>{t('ประเภทงาน','Work Type')}<select value={kind} onChange={e=>setKind(e.target.value as 'BAU'|'ADHOC')}><option value="BAU">BAU</option><option value="ADHOC">ADHOC</option></select></label><label>{t('ชั่วโมง','Hours')}<input aria-label={t('ชั่วโมง Plan ใหม่ที่ไม่ผูกงาน','New unallocated Plan hours')} type="number" min="0.25" step="0.25" value={newHours} onChange={e=>setNewHours(e.target.value)}/></label><button className="button primary small-button" disabled={busy||!newHours} onClick={()=>void saveNew()}><Plus size={14}/>{t('เพิ่ม Plan','Add Plan')}</button></div></div>}
 </fieldset>;
}

function ActualTab({detail,canEdit,mutate,busy,onSaved}:{detail:Detail;canEdit:boolean;mutate:ViewProps['mutate'];busy:boolean;onSaved:()=>Promise<void>}){
 const {language,tr}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [editing,setEditing]=useState<ActualRow|null>(null),[workDate,setWorkDate]=useState(detail.weekStart),[taskId,setTaskId]=useState(detail.eligibleTasks[0]?.id??''),[workType,setWorkType]=useState<WorkType>(detail.eligibleTasks[0]?.workType??'ADHOC'),[mode,setMode]=useState<'DURATION'|'CLOCK'>('DURATION'),[actualHours,setActualHours]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState(''),[note,setNote]=useState(''),[error,setError]=useState('');
 const activeTasks=detail.eligibleTasks.filter(row=>!['IN_REVIEW','DONE','CANCELLED'].includes(row.status)),correctionTasks=detail.eligibleTasks.filter(row=>['IN_REVIEW','DONE','CANCELLED'].includes(row.status));
 const chooseTask=(id:string)=>{setTaskId(id);const target=detail.eligibleTasks.find(row=>row.id===id);setWorkType(target?.workType??'ADHOC');};
 const reset=()=>{setEditing(null);setWorkDate(detail.weekStart);chooseTask(detail.eligibleTasks[0]?.id??'');setMode('DURATION');setActualHours('');setStart('');setEnd('');setNote('');setError('');};
 const beginEdit=(row:ActualRow)=>{setEditing(row);setWorkDate(row.workDate);setTaskId(row.taskId);setWorkType(row.workType);setMode(row.entryMode);setActualHours(String(row.actualHours));setStart(row.startTime);setEnd(row.endTime);setNote(row.note);setError('');};
 const save=async()=>{const credited=Number(actualHours);if(!Number.isFinite(credited)||credited<=0)return setError(t('ชั่วโมง Actual ต้องมากกว่า 0','Actual hours must be greater than 0.'));try{await mutate({type:'SAVE_FTE_ACTUAL',...(editing?{id:editing.id}:{}),expectedVersion:editing?.version??null,memberId:detail.member.id,workDate,workType,taskId,entryMode:mode,startTime:mode==='CLOCK'?start:'',endTime:mode==='CLOCK'?end:'',actualHours:credited,note});reset();await onSaved();}catch(e){setError(e instanceof Error?e.message:t('บันทึก Actual ไม่สำเร็จ','Could not save Actual'));}};
 const remove=async(row:ActualRow)=>{try{await mutate({type:'DELETE_FTE_ACTUAL',id:row.id,version:row.version});if(editing?.id===row.id)reset();await onSaved();}catch(e){setError(e instanceof Error?e.message:t('ลบ Actual ไม่สำเร็จ','Could not delete Actual'));}};
 return <fieldset className="fte-detail-stack" disabled={busy}>
  <div className="fte-section-heading"><div><h3>{t('ชั่วโมงใช้จริง','Actual effort')}</h3><p>{t('ชั่วโมงที่นับ (Credited Effort) แยกจากเวลาที่ผ่านไปตามนาฬิกา (Elapsed)','Credited effort is reported separately from elapsed clock time.')}</p></div></div>{error&&<div className="error-banner" role="alert">{error}</div>}
  {canEdit&&<div className="fte-actual-editor"><div className="fte-inline-fields">
   <label>{t('วันที่ทำงาน','Work Date')}<input aria-label={t('วันที่ทำงานจริง','Actual work date')} type="date" min={detail.weekStart} max={weekEnd(detail.weekStart)} value={workDate} onChange={e=>setWorkDate(e.target.value)}/></label>
   <label>{t('งาน','Task')}<select aria-label={t('งานที่บันทึก Actual','Actual task')} value={taskId} onChange={e=>chooseTask(e.target.value)}><option value="">{t('ADHOC ไม่ผูกงาน','Unallocated ADHOC')}</option>{activeTasks.length>0&&<optgroup label={t('งานที่ยังทำอยู่','Active tasks')}>{activeTasks.map(row=><option value={row.id} key={row.id}>{row.title}</option>)}</optgroup>}{correctionTasks.length>0&&<optgroup label={t('แก้ไขย้อนหลัง / backfill','Correction / backfill')}>{correctionTasks.map(row=><option value={row.id} key={row.id}>{row.title} · {tr(STATUS_LABEL[row.status as Status]??row.status)}{row.workFinishedDate?` · ${t('เสร็จ','finished')} ${row.workFinishedDate}`:''}</option>)}</optgroup>}</select></label>
   <label>{t('รูปแบบ','Mode')}<select aria-label={t('รูปแบบบันทึก','Actual entry mode')} value={mode} onChange={e=>setMode(e.target.value as 'DURATION'|'CLOCK')}><option value="DURATION">{fteLabel('DURATION',language)}</option><option value="CLOCK">{fteLabel('CLOCK',language)}</option></select></label>
   <label>{t('ชั่วโมงที่นับ','Credited Effort')}<input aria-label={t('ชั่วโมง Actual ที่นับ','Credited Actual hours')} type="number" min="0.25" max="24" step="0.25" value={actualHours} onChange={e=>setActualHours(e.target.value)}/></label>
  </div>{mode==='CLOCK'&&<div className="fte-inline-fields"><label>{t('เวลาเริ่ม','Clock Start')}<input aria-label={t('เวลาเริ่มทำงาน','Actual start time')} type="time" value={start} onChange={e=>setStart(e.target.value)}/></label><label>{t('เวลาสิ้นสุด','Clock End')}<input aria-label={t('เวลาสิ้นสุดทำงาน','Actual end time')} type="time" value={end} onChange={e=>setEnd(e.target.value)}/></label></div>}
  <label className="form-field">{t('หมายเหตุ','Note')}<textarea aria-label={t('หมายเหตุ Actual','Actual note')} rows={2} value={note} onChange={e=>setNote(e.target.value)} placeholder={!taskId?t('จำเป็นสำหรับ ADHOC ที่ไม่ผูกงาน','Required for unallocated ADHOC'):''}/></label><div className="dialog-actions"><button className="button secondary small-button" type="button" onClick={reset}>{t('ล้าง','Clear')}</button><button className="button primary small-button" disabled={busy||!actualHours} onClick={()=>void save()}>{editing?<Save size={14}/>:<Plus size={14}/>} {editing?t('แก้ไข Actual','Update Actual'):t('เพิ่ม Actual','Add Actual')}</button></div></div>}
  {detail.actualEntries.length===0&&<p className="muted">{t('สัปดาห์นี้ยังไม่มีรายการ Actual','No Actual entries for this week.')}</p>}
  {detail.actualEntries.map(row=><div className="fte-ledger-row fte-actual-row" key={row.id}><button className="fte-row-main" disabled={!canEdit} onClick={()=>canEdit&&beginEdit(row)}><strong>{row.dimensions.taskTitle||t('ADHOC ไม่ผูกงาน','Unallocated ADHOC')}</strong><small>{row.workDate} · {fteLabel(row.entryMode,language)}{row.entryMode==='CLOCK'?` ${row.startTime}–${row.endTime}`:''}{row.note?` · ${row.note}`:''}</small></button><strong>{hours(row.actualHours)}</strong>{canEdit&&<button className="icon-button" aria-label={t(`ลบ Actual ${row.id}`,`Delete Actual ${row.id}`)} disabled={busy} onClick={()=>void remove(row)}><Trash2 size={15}/></button>}</div>)}
 </fieldset>;
}

function RequestsTab({detail}:{detail:Detail}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const rows=[...detail.capacityRequests.map(row=>({id:row.id,label:`${t('ความจุ','Capacity')} ${row.currentCapacityHours??'—'} → ${row.requestedCapacityHours}h`,status:row.status})),...detail.planRequests.map(row=>({id:row.id,label:`${t('แผน','Plan')} ${row.currentHours} → ${row.requestedHours}h`,status:row.status}))];
 return <div className="fte-detail-stack"><h3>{t('คำขอ','Requests')}</h3>{rows.length===0?<p className="muted">{t('สัปดาห์นี้ไม่มีคำขอ','No requests for this week.')}</p>:rows.map(row=><div className="fte-ledger-row" key={row.id}><strong>{row.label}</strong><span className="count-pill">{fteLabel(row.status,language)}</span></div>)}</div>;
}
function HistoryTab({detail}:{detail:Detail}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 return <div className="fte-detail-stack"><h3>{t('ลำดับงานรายสัปดาห์','Weekly workflow')}</h3><div className="fte-ledger-row"><div><strong>{fteLabel(detail.weekSheet?.status??'OPEN',language)}</strong><small>{detail.weekSheet?`${t('รุ่น','Version')} ${detail.weekSheet.version}`:t('ยังไม่ได้ส่ง','No submission yet')}</small></div></div>{detail.reopenWindows.map(row=><div className="fte-ledger-row" key={row.id}><div><strong>{t('แก้ไขย้อนหลัง','Backfill')} · {fteLabel(row.reasonCategory,language)}</strong><small>{row.openedAt} → {row.expiresAt}</small></div></div>)}</div>;
}
