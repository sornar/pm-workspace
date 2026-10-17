'use client';
import Link from 'next/link';
import {useEffect,useState} from 'react';
import {Link2,Plus,Unlink} from 'lucide-react';
import type {OutcomeLink,OutcomeTargetKind} from '@/domain/outcomes';
import {useI18n} from '@/lib/i18n/provider';
import {useOutcomes} from './use-outcomes';
import {Field,type ViewProps} from './shared';

interface LinkedOutcomesProps {
 targetKind:OutcomeTargetKind;
 targetId:string;
 canManage:boolean;
 canCreate?:boolean;
 mutate:ViewProps['mutate'];
 busy:boolean;
}

export function LinkedOutcomes({targetKind,targetId,canManage,canCreate=canManage,mutate,busy}:LinkedOutcomesProps){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const [picker,setPicker]=useState(false),[search,setSearch]=useState(''),[settled,setSettled]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const linked=useOutcomes(new URLSearchParams({[targetKind]:targetId,limit:'30'}).toString());
 const choices=useOutcomes(new URLSearchParams({search:settled,limit:'20'}).toString(),picker&&canCreate);
 useEffect(()=>{const timer=setTimeout(()=>setSettled(search.trim()),200);return()=>clearTimeout(timer);},[search]);
 const locked=busy||saving;
 const direct=(links:Array<{link:OutcomeLink}>)=>links.find(({link})=>link.targetKind===targetKind&&link.targetId===targetId)?.link;
 async function add(kpiId:number){
  if(locked)return;setSaving(true);setError('');
  try{const result=await mutate({type:'LINK_OUTCOME',kpiId,targetKind,targetId});if(result){setPicker(false);setSearch('');linked.reload();}}
  catch(reason){setError(reason instanceof Error?reason.message:t('เชื่อม KPI ไม่สำเร็จ','Could not link KPI'));}
  finally{setSaving(false);}
 }
 async function remove(link:OutcomeLink){
  if(locked)return;setSaving(true);setError('');
  try{const result=await mutate({type:'UNLINK_OUTCOME',id:link.id,version:link.version});if(result)linked.reload();}
  catch(reason){setError(reason instanceof Error?reason.message:t('ยกเลิกการเชื่อมไม่สำเร็จ','Could not unlink KPI'));}
  finally{setSaving(false);}
 }
 return <section className="detail-section linked-outcomes" aria-label={t('ผลลัพธ์ที่เชื่อมโยง','Linked outcomes')}>
  <div className="inline-heading"><h3><Link2 size={16}/>{t('ผลลัพธ์ที่เชื่อมโยง','Linked outcomes')}</h3>{canCreate&&<button type="button" className="button secondary small-button" disabled={locked} aria-expanded={picker} onClick={()=>setPicker(value=>!value)}><Plus size={14}/>{t('เชื่อม KPI','Link KPI')}</button>}</div>
  <p className="small muted">{t('ความสัมพันธ์ที่เลือกไว้ ไม่คำนวณคะแนน KPI จากความสำเร็จของงาน','Explicit relationships only. Task completion does not calculate the KPI result.')}</p>
  {(error||linked.error)&&<div className="error-banner" role="alert">{error||linked.error}{linked.error&&<button type="button" className="button secondary small-button" onClick={linked.reload}>{t('ลองอีกครั้ง','Retry')}</button>}</div>}
  {linked.loading&&!linked.items.length&&<p role="status">{t('กำลังโหลดผลลัพธ์…','Loading outcomes…')}</p>}
  {!linked.loading&&!linked.error&&!linked.items.length&&<p className="small muted">{t('ยังไม่มีผลลัพธ์ที่เชื่อมโยง','No linked outcomes')}</p>}
  <ul className="outcome-link-list">{linked.items.map(item=>{
   const own=direct(item.links);
   return <li key={item.kpiId}><div>{item.kpi?<Link className="text-link" href={'/outcomes?'+new URLSearchParams({kpi:String(item.kpiId),[targetKind]:targetId})}>{item.kpi.name}</Link>:<span>{t('KPI ไม่พร้อมใช้งาน','KPI unavailable')} · #{item.kpiId}</span>}{!own&&<small>{t('เชื่อมผ่านโปรเจกต์','Linked through the project')}</small>}</div>{canManage&&own&&<button type="button" className="icon-button" aria-label={t('ยกเลิกการเชื่อม KPI ','Unlink KPI ')+item.kpiId} disabled={locked} onClick={()=>void remove(own)}><Unlink size={16}/></button>}</li>;
  })}</ul>
  {linked.hasMore&&<button type="button" className="button secondary small-button" disabled={linked.loading} onClick={linked.loadMore}>{t('แสดงผลลัพธ์เพิ่ม','Show more outcomes')}</button>}
  {picker&&canCreate&&<div className="outcome-picker">
   <Field label={t('ค้นหา KPI','Find KPI')}><input type="search" autoFocus onKeyDown={event=>{if(event.key==='Enter')event.preventDefault();}} maxLength={200} value={search} onChange={event=>setSearch(event.target.value)}/></Field>
   {(choices.loading||settled!==search.trim())&&<p role="status">{t('กำลังค้นหา…','Searching…')}</p>}
   {choices.error&&<div className="error-banner" role="alert">{choices.error}<button type="button" className="button secondary small-button" onClick={choices.reload}>{t('ลองอีกครั้ง','Retry')}</button></div>}
   {!choices.loading&&settled===search.trim()&&<ul className="outcome-link-list">{choices.items.filter(item=>item.kpi).map(item=>{
    const exists=Boolean(direct(item.links));
    return <li key={item.kpiId}><span>{item.kpi!.name}</span><button type="button" className="button secondary small-button" aria-label={t('เชื่อม ','Link ')+item.kpi!.name} disabled={locked||exists} onClick={()=>void add(item.kpiId)}>{exists?t('เชื่อมแล้ว','Linked'):t('เชื่อม','Link')}</button></li>;
   })}</ul>}
   {!choices.loading&&!choices.error&&choices.items.every(item=>!item.kpi)&&<p>{t('ไม่พบ KPI','No KPIs found')}</p>}
   {choices.hasMore&&<button type="button" className="button secondary small-button" disabled={choices.loading||settled!==search.trim()} onClick={choices.loadMore}>{t('ค้นหาเพิ่มเติม','More matches')}</button>}
  </div>}
 </section>;
}
