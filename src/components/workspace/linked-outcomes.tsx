'use client';
import Link from 'next/link';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Link2,Plus,Unlink} from 'lucide-react';
import type {OutcomeLink,OutcomeTargetKind} from '@/domain/outcomes';
import type {Envelope} from '@/domain/model';
import {useI18n} from '@/lib/i18n/provider';
import {useOutcomes} from './use-outcomes';
import {Field,type ViewProps} from './shared';
import type {DetailRun} from './task-detail';
export type DetailOutcomeMemory={picker:boolean;search:string;revision:number;unlinkProof?:{requestId:string;linkId:string;version:number;targetId:string;scope:string;epoch:number;accessEpoch:number}};

interface LinkedOutcomesProps {
 targetKind:OutcomeTargetKind;
 targetId:string;
 canManage:boolean;
 canCreate?:boolean;
 mutate:ViewProps['mutate'];
 busy:boolean;
 scopeToken?:string;
 scopeIdentity?:string;
 ownerEpoch?:number;
 accessEpoch?:number;
 isCurrent?:()=>boolean;
 pendingDetail?:Envelope|null;
 runDetail?:DetailRun;
 retryDetail?:(guard?:()=>boolean)=>Promise<void>;
 detailMemory?:DetailOutcomeMemory;
 onMemoryChange?:()=>void;
}

export function LinkedOutcomes(props:LinkedOutcomesProps){
 const [fallback]=useState<DetailOutcomeMemory>(()=>({picker:false,search:'',revision:0})),[,setLocalRevision]=useState(0),memory=props.detailMemory??fallback,notify=props.onMemoryChange??(()=>setLocalRevision(value=>value+1));
 const changePicker=(value:boolean)=>{if(props.isCurrent&&!props.isCurrent())return;memory.revision++;memory.picker=value;notify();},changeSearch=(value:string)=>{if(props.isCurrent&&!props.isCurrent())return;memory.revision++;memory.search=value;notify();};
 return <LinkedOutcomeResults key={props.scopeToken??'shared'} {...props} picker={memory.picker} search={memory.search} changePicker={changePicker} changeSearch={changeSearch} inputRevision={()=>memory.revision} rememberUnlink={(requestId,link)=>{memory.unlinkProof={requestId,linkId:link.id,version:link.version,targetId:props.targetId,scope:props.scopeIdentity??'',epoch:props.ownerEpoch??0,accessEpoch:props.accessEpoch??0};notify();}} unlinkProof={memory.unlinkProof}/>;
}

function LinkedOutcomeResults({targetKind,targetId,canManage,canCreate=canManage,mutate,busy,scopeIdentity='',ownerEpoch=0,accessEpoch=0,isCurrent=()=>true,pendingDetail,runDetail,retryDetail,picker,search,changePicker,changeSearch,inputRevision,rememberUnlink,unlinkProof}:LinkedOutcomesProps&{picker:boolean;search:string;changePicker:(value:boolean)=>void;changeSearch:(value:string)=>void;inputRevision:()=>number;rememberUnlink:(requestId:string,link:OutcomeLink)=>void;unlinkProof?:DetailOutcomeMemory['unlinkProof']}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [settled,setSettled]=useState(search.trim()),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const heading=useRef<HTMLHeadingElement>(null);
 const linkedMoreNode=useRef<HTMLButtonElement|null>(null),choicesMoreNode=useRef<HTMLButtonElement|null>(null);
 const trackMore=useCallback((node:HTMLButtonElement|null,slot:{current:HTMLButtonElement|null})=>{
  const previous=slot.current;slot.current=node;
  if(node||!previous||document.activeElement!==previous)return;
  let interrupted=false;
  const cancel=()=>{interrupted=true;};
  document.addEventListener('focusin',cancel,true);
  window.addEventListener('pointerdown',cancel,true);
  window.addEventListener('keydown',cancel,true);
  queueMicrotask(()=>{
   document.removeEventListener('focusin',cancel,true);
   window.removeEventListener('pointerdown',cancel,true);
   window.removeEventListener('keydown',cancel,true);
   const target=heading.current;
   if(!interrupted&&!previous.isConnected&&target?.isConnected&&document.hasFocus()&&(document.activeElement===document.body||document.activeElement===document.documentElement))target.focus();
  });
 },[]);
 const linkedMoreRef=useCallback((node:HTMLButtonElement|null)=>trackMore(node,linkedMoreNode),[trackMore]);
 const choicesMoreRef=useCallback((node:HTMLButtonElement|null)=>trackMore(node,choicesMoreNode),[trackMore]);
 const retryWithFocus=(button:HTMLButtonElement,retry:()=>void)=>{if(document.activeElement===button)heading.current?.focus();retry();};
 const readIdentity=JSON.stringify([scopeIdentity,ownerEpoch,accessEpoch]);
 const linked=useOutcomes(new URLSearchParams({[targetKind]:targetId,limit:'30'}).toString(),true,undefined,readIdentity);
 const choices=useOutcomes(new URLSearchParams({search:settled,limit:'20'}).toString(),picker&&canCreate,undefined,readIdentity);
 const pendingCommand=pendingDetail?.command,pendingLink=pendingCommand?.type==='LINK_OUTCOME'&&pendingCommand.targetKind===targetKind&&pendingCommand.targetId===targetId?pendingCommand:null,pendingUnlink=pendingCommand?.type==='UNLINK_OUTCOME'&&targetKind==='task'?pendingCommand:null;
 const pendingChoice=useOutcomes(new URLSearchParams({kpi:String(pendingLink?.kpiId??1),limit:'20'}).toString(),!!pendingLink&&canCreate,undefined,readIdentity);
 const current=useRef({linked:linked.items,choices:choices.items,pendingChoice:pendingChoice.items,canManage,canCreate});current.current={linked:linked.items,choices:choices.items,pendingChoice:pendingChoice.items,canManage,canCreate};
 useEffect(()=>{const timer=setTimeout(()=>setSettled(search.trim()),200);return()=>clearTimeout(timer);},[search]);
 const locked=busy||saving||!!pendingDetail;
 const direct=(links:Array<{link:OutcomeLink}>)=>links.find(({link})=>link.targetKind===targetKind&&link.targetId===targetId)?.link;
 async function add(kpiId:number){
  if(locked)return;setSaving(true);setError('');
  const revision=inputRevision(),guard=()=>isCurrent()&&current.current.canCreate&&current.current.choices.some(item=>item.kpiId===kpiId&&!!item.kpi&&!direct(item.links));
  const complete=()=>{if(inputRevision()===revision){changePicker(false);changeSearch('');}linked.reload();};
  try{const command={type:'LINK_OUTCOME' as const,kpiId,targetKind,targetId};if(runDetail)await runDetail(command,{kind:'outcome-picker',revision},guard);else{const result=await mutate(command);if(result)complete();}}
  catch(reason){setError(reason instanceof Error?reason.message:t('เชื่อม KPI ไม่สำเร็จ','Could not link KPI'));}
  finally{setSaving(false);}
 }
 async function remove(link:OutcomeLink){
  if(locked)return;setSaving(true);setError('');
  const guard=()=>isCurrent()&&current.current.canManage&&current.current.linked.some(item=>{const own=direct(item.links);return own?.id===link.id&&own.version===link.version;});
  try{const command={type:'UNLINK_OUTCOME' as const,id:link.id,version:link.version};if(runDetail)await runDetail(command,undefined,guard,requestId=>rememberUnlink(requestId,link));else{const result=await mutate(command);if(result)linked.reload();}}
  catch(reason){setError(reason instanceof Error?reason.message:t('ยกเลิกการเชื่อมไม่สำเร็จ','Could not unlink KPI'));}
  finally{setSaving(false);}
 }
 const pendingGuard=()=>isCurrent()&&(pendingLink?current.current.canCreate&&current.current.pendingChoice.some(item=>item.kpiId===pendingLink.kpiId&&!!item.kpi):!!pendingUnlink&&current.current.canManage&&(current.current.linked.some(item=>{const own=direct(item.links);return own?.id===pendingUnlink.id&&own.version===pendingUnlink.version;})||!!unlinkProof&&unlinkProof.requestId===pendingDetail?.requestId&&unlinkProof.linkId===pendingUnlink.id&&unlinkProof.version===pendingUnlink.version&&unlinkProof.targetId===targetId&&unlinkProof.scope===scopeIdentity&&unlinkProof.epoch===ownerEpoch&&unlinkProof.accessEpoch===accessEpoch));
 return <section className="detail-section linked-outcomes" aria-label={t('ผลลัพธ์ที่เชื่อมโยง','Linked outcomes')}>
  <div className="inline-heading"><h3 ref={heading} tabIndex={-1}><Link2 size={16}/>{t('ผลลัพธ์ที่เชื่อมโยง','Linked outcomes')}</h3>{canCreate&&<button type="button" className="button secondary small-button" disabled={locked} aria-expanded={picker} onClick={()=>changePicker(!picker)}><Plus size={14}/>{t('เชื่อม KPI','Link KPI')}</button>}</div>
  <p className="small muted">{t('ความสัมพันธ์ที่เลือกไว้ ไม่คำนวณคะแนน KPI จากความสำเร็จของงาน','Explicit relationships only. Task completion does not calculate the KPI result.')}</p>
  {error&&<div className="error-banner" role="alert">{error}</div>}
  {linked.error&&<div className="error-banner" role="alert"><span>{linked.error}{linked.errorPage==='more'&&<> · {t('โหลดหน้าถัดไปไม่สำเร็จ','Could not load the next page')}</>}</span><button type="button" className="button secondary small-button" onClick={event=>retryWithFocus(event.currentTarget,linked.errorPage==='more'?linked.retryMore:linked.retryFirst)}>{t('ลองอีกครั้ง','Retry')}</button></div>}
  {(pendingLink||pendingUnlink)&&<div className="warning-banner" role="alert"><p>{t('คำขอ KPI ก่อนหน้ายังไม่ยืนยันผล','The previous KPI request is unconfirmed.')}</p><code>{pendingDetail?.requestId}</code><button type="button" className="button secondary small-button" disabled={busy||saving||!pendingGuard()} onClick={()=>void retryDetail?.(pendingGuard)}>{t('ลองคำขอเดิมอีกครั้ง','Retry original request')}</button></div>}
  {linked.loading&&!linked.items.length&&<p role="status">{t('กำลังโหลดผลลัพธ์…','Loading outcomes…')}</p>}
  {!linked.loading&&!linked.error&&!linked.items.length&&<p className="small muted">{t('ยังไม่มีผลลัพธ์ที่เชื่อมโยง','No linked outcomes')}</p>}
  <ul className="outcome-link-list">{linked.items.map(item=>{
   const own=direct(item.links);
   return <li key={item.kpiId}><div>{item.kpi?<Link className="text-link" href={'/outcomes?'+new URLSearchParams({kpi:String(item.kpiId),[targetKind]:targetId})}>{item.kpi.name}</Link>:<span>{t('KPI ไม่พร้อมใช้งาน','KPI unavailable')} · #{item.kpiId}</span>}{!own&&<small>{t('เชื่อมผ่านโปรเจกต์','Linked through the project')}</small>}</div>{canManage&&own&&<button type="button" className="icon-button" aria-label={t('ยกเลิกการเชื่อม KPI ','Unlink KPI ')+item.kpiId} disabled={locked} onClick={()=>void remove(own)}><Unlink size={16}/></button>}</li>;
  })}</ul>
  {linked.hasMore&&<button ref={linkedMoreRef} type="button" className="button secondary small-button" aria-disabled={linked.loading||!!linked.error} onClick={()=>{if(!linked.loading&&!linked.error)linked.loadMore();}}>{t('แสดงผลลัพธ์เพิ่ม','Show more outcomes')}</button>}
  {picker&&canCreate&&<div className="outcome-picker">
   <Field label={t('ค้นหา KPI','Find KPI')}><input type="search" autoFocus onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}} maxLength={200} value={search} onChange={event=>changeSearch(event.target.value)}/></Field>
   {(choices.loading||settled!==search.trim())&&<p role="status">{t('กำลังค้นหา…','Searching…')}</p>}
   {choices.error&&<div className="error-banner" role="alert"><span>{choices.error}{choices.errorPage==='more'&&<> · {t('โหลดหน้าถัดไปไม่สำเร็จ','Could not load the next page')}</>}</span><button type="button" className="button secondary small-button" onClick={event=>retryWithFocus(event.currentTarget,choices.errorPage==='more'?choices.retryMore:choices.retryFirst)}>{t('ลองอีกครั้ง','Retry')}</button></div>}
   {settled===search.trim()&&<ul className="outcome-link-list">{choices.items.filter(item=>item.kpi).map(item=>{
    const exists=Boolean(direct(item.links));
    return <li key={item.kpiId}><span>{item.kpi!.name}</span><button type="button" className="button secondary small-button" aria-label={t('เชื่อม ','Link ')+item.kpi!.name} disabled={locked||exists} onClick={()=>void add(item.kpiId)}>{exists?t('เชื่อมแล้ว','Linked'):t('เชื่อม','Link')}</button></li>;
   })}</ul>}
   {!choices.loading&&!choices.error&&settled===search.trim()&&choices.items.every(item=>!item.kpi)&&<p>{t('ไม่พบ KPI','No KPIs found')}</p>}
   {choices.hasMore&&<button ref={choicesMoreRef} type="button" className="button secondary small-button" aria-disabled={choices.loading||settled!==search.trim()||!!choices.error} onClick={()=>{if(!choices.loading&&settled===search.trim()&&!choices.error)choices.loadMore();}}>{t('ค้นหาเพิ่มเติม','More matches')}</button>}
  </div>}
 </section>;
}
