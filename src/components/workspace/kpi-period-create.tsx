'use client';
import {useEffect,useRef,useState} from 'react';
import type {KpiCatalogSource,KpiPeriodCatalogPage} from '@/domain/kpi-period-edit-view';
import type {KpiAggregation,KpiDirection,KpiCycleDefinition} from '@/domain/kpi-period-model';
import type {SessionInfo} from '@/domain/model';
import {getKpiPeriodBoundOutcome,getKpiPeriodCatalog,sendKpiPeriodCommand} from '@/lib/kpi-period-client';
import {createKpiPeriodRecovery,kpiPeriodRecoveryKey} from '@/lib/kpi-period-recovery';
import {createBoundJournal} from '@/lib/bound-recovery-journal';
import {parseKpiPeriodEnvelope} from '@/domain/kpi-period-envelope';
import {useI18n} from '@/lib/i18n/provider';
import {ApiError} from '@/lib/client';
import {Field} from './shared';
import {KpiPeriodAction} from './kpi-period-submit';
import {KpiPeriodAggregationField} from './kpi-period-aggregation-field';
import {useKpiPeriodScope} from './kpi-period-scope';
import {periodWorkflowKey,type PeriodDraftMemory} from './kpi-period-draft-memory';
import {useKpiPeriodDraft} from './use-kpi-period-draft';
import {catalogDefinition,inspectCreateSelections,isCatalogPage,parseCreateDraftRows,unresolvedCreateSelections,type CreateDraftRow} from './kpi-period-catalog-draft';

const quantity=/^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,6})?$/;
const emptyPages:ReadonlyMap<number,KpiPeriodCatalogPage>=new Map();
type CatalogBatch={generation:number;epoch:number;pages:Map<number,KpiPeriodCatalogPage>};
type CreateJournalHint={id:string;requestId:string;generation:number;epoch:number;state:'pending'|'settled'};
type CreateReview={id:string;requestId:string;generation:number;epoch:number;status:'completed'|'rejected'};

export function KpiPeriodCreateForm({teamId,initialMonth,session,memory,onCreated,onCancel}:{teamId:string;initialMonth:string;session:SessionInfo;memory:PeriodDraftMemory;onCreated:(id:string)=>void;onCancel:()=>void}){
 const {language}=useI18n(),th=language==='th',scope=useKpiPeriodScope();
 const owner={workspaceId:session.workspaceId??session.mode,actorId:session.actor.id},period=periodWorkflowKey('create',teamId,initialMonth),binding=JSON.stringify(['create-v1',scope.fingerprint,teamId]);
 const [newId]=useState(()=> 'period-'+crypto.randomUUID()),[offset,setOffset]=useState(0),[epoch,setEpoch]=useState(0),epochFence=useRef(0),requestFence=useRef(0);
 const [batch,setBatch]=useState<CatalogBatch|null>(null),[catalogError,setCatalogError]=useState<{generation:number;epoch:number;message:string}|null>(null),[catalogBlocked,setCatalogBlocked]=useState(false),[message,setMessage]=useState(''),[locksAvailable,setLocksAvailable]=useState(false),blockedRef=useRef(false),alive=useRef(false);
 useEffect(()=>{alive.current=true;setLocksAvailable(Boolean(navigator.locks));return()=>{alive.current=false;};},[]);
 const pages=batch?.generation===scope.generation&&batch.epoch===epoch?batch.pages:emptyPages,authority=pages.get(0),catalog=pages.get(offset);
 const formScope={...scope,ready:scope.ready&&!!authority&&!catalogBlocked,isCurrent:()=>scope.isCurrent()&&!!authority&&!blockedRef.current&&epochFence.current===epoch};
 const initial={id:newId,month:initialMonth,scheme:'',rows:'[]'};
 const draft=useKpiPeriodDraft({memory,owner,period,form:'create',binding,scope:formScope,initial});
 const rows=draft.ready?parseCreateDraftRows(draft.fields.rows):null;
 const needed=JSON.stringify([...new Set([0,offset,...(rows?.map(row=>row.pageOffset)??[])])].sort((a,b)=>a-b));
 useEffect(()=>{
  if(catalogBlocked||!scope.ready||!scope.isCurrent()||epochFence.current!==epoch)return;
  const requested=JSON.parse(needed) as number[],existing=batch?.generation===scope.generation&&batch.epoch===epoch?batch.pages:emptyPages;
  const missing=requested.filter(value=>!existing.has(value));if(!missing.length)return;
  const controller=new AbortController(),request=++requestFence.current;
  const current=()=>!controller.signal.aborted&&requestFence.current===request&&epochFence.current===epoch&&scope.isCurrent();
  void (async()=>{
   const received=new Map<number,KpiPeriodCatalogPage>();
   for(let index=0;index<missing.length;index+=4){
    const group=missing.slice(index,index+4),results=await Promise.all(group.map(pageOffset=>getKpiPeriodCatalog({teamId,offset:pageOffset,limit:20},controller.signal)));
    if(!current())return;
    for(let part=0;part<group.length;part++){const page=results[part];if(!isCatalogPage(page,teamId,group[part]))throw Error('Unable to verify the KPI catalog page.');received.set(group[part],page);}
   }
   if(current()){setBatch(previous=>{const merged=previous?.generation===scope.generation&&previous.epoch===epoch?new Map(previous.pages):new Map<number,KpiPeriodCatalogPage>();for(const [key,value] of received)merged.set(key,value);return {generation:scope.generation,epoch,pages:merged};});setCatalogError(null);}
  })().catch((cause:unknown)=>{if(current()){if(cause instanceof ApiError&&(cause.status===401||cause.status===403))denyCatalog();else setCatalogError({generation:scope.generation,epoch,message:cause instanceof Error?cause.message:'KPI catalog unavailable'});}});
  return()=>controller.abort();
 // Required offsets and the epoch identify the exact guarded read set.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[teamId,scope.ready,scope.generation,epoch,needed,batch,catalogBlocked]);
 const denyCatalog=()=>{if(!alive.current||!scope.isCurrent())return;blockedRef.current=true;setCatalogBlocked(true);setCatalogError({generation:scope.generation,epoch,message:th?'สิทธิ์ทะเบียน KPI ไม่พร้อมใช้งาน กรุณาตรวจอีกครั้ง':'KPI catalog access is unavailable. Check access again.'});};
 const reloadCatalog=(nextOffset=offset)=>{blockedRef.current=false;setCatalogBlocked(false);const next=++epochFence.current;requestFence.current++;setEpoch(next);setOffset(nextOffset);setCatalogError(null);};
 const selection=rows?inspectCreateSelections(rows,pages):'checking',unresolved=rows?unresolvedCreateSelections(rows,pages):null,failed=catalogBlocked?(catalogError?.message??'KPI catalog access is unavailable.'):catalogError?.generation===scope.generation&&catalogError.epoch===epoch?catalogError.message:'';
 const visible=draft.ready&&!!catalog&&!!rows&&selection==='ready'&&!failed;
 const journalKey=kpiPeriodRecoveryKey(owner.workspaceId,owner.actorId);
 const [hint,setHint]=useState<CreateJournalHint|null>(null),[review,setReview]=useState<CreateReview|null>(null),[reviewBusy,setReviewBusy]=useState(false),[reviewError,setReviewError]=useState('');
 const reviewFlight=useRef(false);
 useEffect(()=>{
  if(!visible||!draft.dirty)return;
  const inspect=()=>{
   if(!formScope.isCurrent()||!draft.isRevision())return;
   try{
    const journal=createBoundJournal(localStorage,journalKey,parseKpiPeriodEnvelope),pending=journal.read(),settled=pending?null:journal.settlement(),envelope=pending??settled?.envelope;
    const next=envelope?.command.type==='CREATE_KPI_CYCLE'&&envelope.command.id===draft.fields.id
     ?{id:envelope.command.id,requestId:envelope.requestId,generation:scope.generation,epoch,state:pending?'pending' as const:'settled' as const}:null;
    setHint(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next);
   }catch{setHint(null);}
  };
  inspect();window.addEventListener('storage',inspect);window.addEventListener('pm-kpi-period-journal-changed',inspect);
  return()=>{window.removeEventListener('storage',inspect);window.removeEventListener('pm-kpi-period-journal-changed',inspect);};
 // The hint never proves an outcome; current scope and draft revision bind each observation.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[visible,draft.dirty,draft.fields.id,draft.revision,journalKey,scope.generation,epoch]);
 const currentHint=visible&&hint?.id===draft.fields.id&&hint.generation===scope.generation&&hint.epoch===epoch?hint:null;
 const currentReview=currentHint?.state==='settled'&&review?.id===currentHint.id&&review.requestId===currentHint.requestId&&review.generation===scope.generation&&review.epoch===epoch?review:null;
 const needsReview=!!currentHint&&(currentHint.state==='pending'||currentReview?.status!=='rejected');
 const patchRows=(transform:(current:CreateDraftRow[])=>CreateDraftRow[])=>{
  if(!visible||!formScope.isCurrent())return false;
  return draft.mutate(current=>{const previous=parseCreateDraftRows(current.rows);return previous?{rows:JSON.stringify(transform(previous))}:{};});
 };
 const edit=(sourceId:number,patch:Partial<CreateDraftRow>)=>{patchRows(previous=>previous.map(row=>row.sourceId===sourceId?{...row,...patch}:row));};
 const add=(source:KpiCatalogSource)=>{
  if(!rows||!catalog)return;
  if(rows.length>=100){setMessage(th?'เพิ่ม KPI ได้ไม่เกิน 100 รายการต่องวด':'A period can contain at most 100 KPIs.');return;}
  setMessage('');patchRows(previous=>previous.some(row=>row.sourceId===source.id)?previous:[...previous,{sourceId:source.id,pageOffset:offset,definition:catalogDefinition(source),aggregation:'',direction:'',target:String(source.target),weight:'',editorId:'',inputKey:'',sourceContract:''}]);
 };
 const weightTotal=rows?.reduce((total,row)=>total+(/^\d+$/.test(row.weight)?Number(row.weight):0),0)??0;
 const validMonth=/^\d{4}-(?:0[1-9]|1[0-2])$/.test(draft.fields.month);
 const valid=visible&&validMonth&&draft.fields.scheme.trim().length>0&&!!rows?.length&&weightTotal===10000&&rows.every(row=>
  ['RATIO_OF_SUMS','WEIGHTED_MEAN','SUM','LAST'].includes(row.aggregation)&&['HIGHER_IS_BETTER','LOWER_IS_BETTER'].includes(row.direction)&&quantity.test(row.target)&&/^\d+$/.test(row.weight)&&Number(row.weight)>0&&Number.isSafeInteger(Number(row.weight))&&Boolean(catalog?.members.some(member=>member.id===row.editorId))&&row.inputKey.trim().length>0&&row.sourceContract.trim().length>0);
 const manifest:KpiCycleDefinition[]=visible&&rows?rows.map(row=>{
  const source=pages.get(row.pageOffset)!.items.find(item=>item.id===row.sourceId)!;
  return {kpiId:source.id,definitionVersion:source.definitionVersion,title:source.title,unit:source.unit,aggregation:row.aggregation as KpiAggregation,direction:row.direction as KpiDirection,sourceTarget:source.target,target:row.target,weightBps:Number(row.weight),editorIds:[row.editorId],slots:[{inputKey:row.inputKey.trim(),required:true,sourceContract:row.sourceContract.trim()}]};
 }):[];
 const isCurrent=()=>visible&&draft.isRevision()&&formScope.isCurrent();
 const reviewPrevious=async(prepare:boolean)=>{
  if(reviewFlight.current||!currentHint||currentHint.state!=='settled'||!isCurrent()||!navigator.locks)return;
  if(prepare&&(currentReview?.status!=='completed'||!window.confirm(th?'เตรียมฉบับร่างแยกด้วยรหัสใหม่โดยเก็บข้อมูลเดิมไว้หรือไม่? ระบบยังไม่ส่งคำขอและเซิร์ฟเวอร์จะตรวจว่าสร้างงวดได้หรือไม่':'Prepare a separate draft with a new ID and keep these fields? Nothing will be submitted, and the server will check whether another period is allowed.')))return;
  const expected=currentHint,guard=()=>alive.current&&isCurrent();
  if(!guard())return;reviewFlight.current=true;setReviewBusy(true);setReviewError('');
  try{
   const writer=createKpiPeriodRecovery({storage:localStorage,key:journalKey,owner,owns:guard,
    lock:<T,>(name:string,work:()=>Promise<T>)=>new Promise<T>((resolve,reject)=>{void navigator.locks.request(name,work).then(resolve,reject);}),
    send:sendKpiPeriodCommand,outcome:envelope=>getKpiPeriodBoundOutcome(envelope,session.csrf)});
   const checked=await writer.reviewSettlement();if(!guard())return;
   if(!checked||checked.envelope.requestId!==expected.requestId||checked.envelope.command.type!=='CREATE_KPI_CYCLE'||checked.envelope.command.id!==expected.id)throw Error('Previous create result unavailable');
   if(prepare){
    if(checked.status!=='completed')throw Error('Previous create was not completed');
    const id='period-'+crypto.randomUUID();if(id===expected.id)throw Error('New draft identifier unavailable');
    if(draft.mutate(current=>current.id===expected.id?{id}:{})){setReview(null);setHint(null);}
   }else setReview({id:expected.id,requestId:expected.requestId,generation:scope.generation,epoch,status:checked.status});
  }catch(cause:unknown){
   if(guard()){
    if(cause instanceof ApiError&&(cause.status===401||cause.status===403))denyCatalog();
    else setReviewError(th?'ยังยืนยันผลคำขอเดิมไม่ได้ ข้อมูลร่างยังคงอยู่':'Could not verify the original result. Your draft is retained.');
   }
  }finally{reviewFlight.current=false;if(alive.current)setReviewBusy(false);}
 };
 return <section role="region" aria-label={th?'สร้างงวด KPI':'Create KPI period'} className="panel kpi-period-create">
  <h3>{th?'สร้างงวด KPI จากรายการที่ตรวจสอบสิทธิ์แล้ว':'Create KPI period from authorized catalog'}</h3>
  <p className="muted">{th?'กำหนดสูตร เป้าหมาย น้ำหนัก ผู้บันทึก และแหล่งข้อมูลอย่างชัดเจน ไม่คัดลอกค่า Actual อัตโนมัติ':'Choose each formula, target, score weight, assigned editor and input source explicitly. No current Actual is copied.'}</p>
  {failed?<div className="error-banner" role="alert"><span>{failed}</span><button type="button" className="button secondary" onClick={()=>reloadCatalog()}>{th?'ลองอีกครั้ง':'Retry'}</button></div>:!authority||!catalog||draft.ready&&selection==='checking'?<p role="status">{th?'กำลังตรวจทะเบียน KPI และสิทธิ์…':'Checking KPI catalog and access…'}</p>:null}
  {(draft.unavailable||draft.ready&&(!rows||selection==='conflict'))&&<div className="warning-banner" role="alert"><p>{th?'ฉบับร่างถูกเก็บไว้ แต่ทะเบียนหรือสิทธิ์เปลี่ยน จึงยังเปิดไม่ได้':'A draft is retained, but the catalog or access changed. It cannot be opened yet.'}</p><button type="button" className="button secondary small-button" onClick={()=>reloadCatalog()}>{th?'ตรวจทะเบียนอีกครั้ง':'Recheck catalog'}</button>{!failed&&authority&&draft.ready&&unresolved&&unresolved.length>0&&<button type="button" className="button secondary small-button" onClick={()=>{if(!formScope.isCurrent()||!window.confirm(th?'นำรายการที่ตรวจสอบไม่ได้ออกจากฉบับร่าง โดยเก็บรายการอื่นไว้หรือไม่?':'Remove unavailable selections and keep the other draft fields?'))return;draft.mutate(current=>{const saved=parseCreateDraftRows(current.rows),missing=saved&&unresolvedCreateSelections(saved,pages);return saved&&missing?{rows:JSON.stringify(saved.filter(row=>!missing.includes(row.sourceId)))}:{};});}}>{th?'นำรายการที่ตรวจสอบไม่ได้ออก':'Remove unavailable selections'}</button>}</div>}
  {visible&&catalog&&rows&&<>
   {currentHint&&<div className="warning-banner">
    {currentHint.state==='pending'?<p role="status">{th?'คำขอสร้างเดิมยังรอตรวจผล กรุณาตรวจคำขอเดิมก่อนส่งอีกครั้ง':'An earlier create request is awaiting confirmation. Check the original request before sending again.'}</p>:<>
     <p role="status">{currentReview?.status==='completed'?(th?'สร้างงวดจากคำขอเดิมแล้ว ข้อมูลที่แก้เพิ่มยังไม่ได้ส่ง':'The original period was created. Your newer edits have not been submitted.'):
      currentReview?.status==='rejected'?(th?'คำขอสร้างเดิมถูกปฏิเสธ กรุณาตรวจข้อมูลร่างก่อนส่งอีกครั้ง':'The original create request was rejected. Review your draft before trying again.'):
       (th?'มีผลคำขอสร้างเดิมที่ต้องตรวจสอบอีกครั้ง':'An earlier create result needs to be checked again.')}</p>
     <button type="button" className="button secondary small-button" disabled={reviewBusy||!locksAvailable} onClick={()=>void reviewPrevious(false)}>{th?'ตรวจผลการสร้างเดิม':'Review previous create result'}</button>
     {!locksAvailable&&<p>{th?'ต้องใช้เบราว์เซอร์ที่รองรับ Web Locks เพื่อตรวจผลคำขอเดิม':'Web Locks are required to verify the original request.'}</p>}
     {currentReview?.status==='completed'&&<><button type="button" className="button secondary small-button" disabled={reviewBusy} onClick={()=>{if(isCurrent())onCreated(currentReview.id);}}>{th?'เปิดงวดที่สร้างแล้ว':'Open created period'}</button><button type="button" className="button secondary small-button" disabled={reviewBusy||!locksAvailable} onClick={()=>void reviewPrevious(true)}>{th?'เตรียมฉบับร่างแยก':'Prepare a separate draft'}</button></>}
     {reviewError&&<p role="alert">{reviewError}</p>}
    </>}
   </div>}
   <div className="kpi-period-create-fields">
    <Field label={th?'เดือน':'Month'}><input type="month" value={draft.fields.month} onChange={event=>{draft.update('month',event.target.value);}}/></Field>
    <Field label={th?'รหัสชุดงวด':'Period scheme ID'}><input value={draft.fields.scheme} onChange={event=>{draft.update('scheme',event.target.value);}}/></Field>
   </div>
   <div className="kpi-period-create-catalog"><h4>{th?'เลือก KPI ที่จะรวมในงวด':'Select KPIs for this period'}</h4>
    {catalog.items.map(item=><div key={item.id} className="kpi-period-create-choice"><span>{item.title} ({item.unit})</span><button type="button" className="button secondary small-button" disabled={rows.some(row=>row.sourceId===item.id)} onClick={()=>add(item)}>{th?'เพิ่ม ':'Add '}{item.title}</button></div>)}
    {catalog.total===0&&<p>{th?'ไม่พบ KPI ในทีมนี้':'No KPIs in this Team'}</p>}
    {(offset>0||catalog.total>catalog.limit)&&<nav aria-label={th?'หน้ารายการ KPI':'KPI catalog pages'} className="kpi-period-pagination"><button type="button" className="button secondary" disabled={offset===0} onClick={()=>reloadCatalog(Math.max(0,offset-20))}>{th?'ก่อนหน้า':'Previous'}</button><span>{catalog.items.length?`${offset+1}–${Math.min(offset+catalog.items.length,catalog.total)}`:'0'} / {catalog.total}</span><button type="button" className="button secondary" disabled={offset+catalog.limit>=catalog.total} onClick={()=>reloadCatalog(offset+20)}>{th?'ถัดไป':'Next'}</button></nav>}
   </div>
   {rows.map(row=>{const source=pages.get(row.pageOffset)!.items.find(item=>item.id===row.sourceId)!;return <fieldset key={row.sourceId} className="kpi-period-create-definition"><legend>{source.title} · {source.unit}</legend><div className="kpi-period-create-fields">
    <KpiPeriodAggregationField value={row.aggregation} language={language} variant="create" onChange={value=>edit(row.sourceId,{aggregation:value})}/>
    <Field label={th?'ทิศทางคะแนน':'Direction'}><select value={row.direction} onChange={event=>edit(row.sourceId,{direction:event.target.value})}><option value="">{th?'เลือกทิศทาง':'Select direction'}</option><option value="HIGHER_IS_BETTER">{th?'ค่าสูงดีกว่า':'Higher is better'}</option><option value="LOWER_IS_BETTER">{th?'ค่าต่ำดีกว่า':'Lower is better'}</option></select></Field>
    <Field label={th?'เป้าหมาย':'Target'}><input value={row.target} inputMode="decimal" onChange={event=>edit(row.sourceId,{target:event.target.value})}/></Field>
    <Field label={th?'น้ำหนัก (basis points)':'Weight (basis points)'}><input type="number" min={1} max={10000} step={1} value={row.weight} onChange={event=>edit(row.sourceId,{weight:event.target.value})}/></Field>
    <Field label={th?'ผู้บันทึกที่ได้รับมอบหมาย':'Assigned editor'}><select value={row.editorId} onChange={event=>edit(row.sourceId,{editorId:event.target.value})}><option value="">{th?'เลือกสมาชิก':'Select member'}</option>{catalog.members.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}</select></Field>
    <Field label={th?'รหัสข้อมูลนำเข้า':'Input key'}><input value={row.inputKey} onChange={event=>edit(row.sourceId,{inputKey:event.target.value})}/></Field>
    <Field label={th?'เงื่อนไขแหล่งข้อมูล':'Source contract'}><input value={row.sourceContract} onChange={event=>edit(row.sourceId,{sourceContract:event.target.value})}/></Field>
   </div><button type="button" className="button secondary small-button" onClick={()=>{patchRows(previous=>previous.filter(item=>item.sourceId!==row.sourceId));}}>{th?'ลบ ':'Remove '}{source.title}</button></fieldset>;})}
   {message&&<p role="status">{message}</p>}
   <p role="status">{th?'น้ำหนักรวม ':'Total score weight: '}{weightTotal}/10000</p>
   <KpiPeriodAction id={draft.fields.id} command={{type:'CREATE_KPI_CYCLE',id:draft.fields.id,teamId,periodSchemeId:draft.fields.scheme.trim(),month:draft.fields.month,manifest}}
    availability={{allowed:valid&&!needsReview,reason:needsReview?(th?'ตรวจผลคำขอสร้างเดิมก่อนส่งฉบับร่างนี้':'Review the original create result before sending this draft.'):(valid?null:(th?'ระบุเดือน รหัสงวด KPI ผู้บันทึก แหล่งข้อมูล และน้ำหนักรวม 10000 ให้ครบ':'Choose a month, scheme, KPIs, editors, sources and weights totaling 10000.'))}}
    session={session} isDraftCurrent={isCurrent} onAccessDenied={denyCatalog} onSubmitted={()=>{draft.discard(draft.revision??0);onCreated(draft.fields.id);}}/>
  </>}
  <button type="button" className="button secondary" onClick={onCancel}>{th?'ยกเลิก':'Cancel'}</button>
 </section>;
}
