'use client';
import {useEffect,useRef,useState} from 'react';
import {Check,Copy,MessagesSquare} from 'lucide-react';
import type {ProjectReviewPage} from '@/domain/project-review';
import {briefCopy,reviewSnapshot,type BriefLanguage,type ReviewBriefResult} from '@/domain/project-review-brief';
import {api,ApiError} from '@/lib/client';

interface BriefProps {
 page:ProjectReviewPage;
 query:string;
 language:BriefLanguage;
 csrf:string;
 refresh:()=>void;
 deny:(status:number)=>void;
}

export function ProjectReviewBrief({page,query,language,csrf,refresh,deny}:BriefProps){
 const th=language==='th',t=(thai:string,english:string)=>th?thai:english;
 const [result,setResult]=useState<ReviewBriefResult|'loading'|'changed'|null>(null);
 const [copy,setCopy]=useState<'idle'|'copied'|'failed'>('idle');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);

 async function request(){
  if(active.current)return;
  setCopy('idle');
  if(!page.facts.open){setResult({source:'local'});return;}
  const controller=new AbortController();
  active.current=controller;
  setResult('loading');
  try{
   const data=await api<ReviewBriefResult>('/api/project-review/brief?'+query,{
    method:'POST',headers:{'X-CSRF-Token':csrf},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12_000)]),
    body:JSON.stringify({language,snapshot:reviewSnapshot(page.facts)}),
   });
   if(!controller.signal.aborted)setResult(data);
  }catch(error){
   if(controller.signal.aborted)return;
   if(error instanceof ApiError){
    if([401,403,404].includes(error.status)){deny(error.status);return;}
    if(error.status===409){setResult('changed');return;}
   }
   setResult({source:'local'});
  }finally{active.current=null;}
 }

 const title=t('สรุปสำหรับประชุม','Meeting brief');
 const completed=result&&typeof result==='object'?result:null;
 const advice=completed?.source==='arsa'?completed:null;
 const content=completed?briefCopy(page.facts,page.weeklyHours,language,advice):null;
 const source=advice?t('คำถามแนะนำโดย ARSA','Question suggested by ARSA'):t('สรุปจากรายงาน','Local brief');
 // The owner filter narrows task counts. FTE still covers every permitted
 // task in the selected project and team, including in the copied brief.
 const current=page.query.ownerId?t('งานล่าสุดของผู้รับผิดชอบที่เลือก','Current tasks for the selected owner')
  :page.query.teamId?t('งานล่าสุดของทีมที่เลือก','Current tasks for the selected team'):t('สถานะงานล่าสุด','Current tasks');
 const effortScope=page.query.teamId?t('ทุกงานที่ดูได้ในโปรเจกต์และทีมที่เลือก','All visible project tasks for this team')
  :t('ทุกงานที่ดูได้ในโปรเจกต์นี้','All visible tasks in this project');
 const week=t('สัปดาห์ FTE เริ่ม','FTE week of')+' '+page.weekStart+(page.query.ownerId||page.query.teamId?' · '+effortScope:'');
 const signals=content?.signals?content.signals+' '+t('(งานหนึ่งอาจอยู่หลายกลุ่ม)','(tasks may overlap)'):'';
 const copyBrief=async()=>{
  if(!content)return;
  const text=[title,current+' · '+content.status,week+' · '+content.effort,signals,content.topic,content.question,source].filter(Boolean).join('\n');
  try{await navigator.clipboard.writeText(text);setCopy('copied');}
  catch{setCopy('failed');}
 };
 return <section className="panel review-brief project-review-screen-only" aria-label={title}>
  <div className="review-brief-head">
   <div className="review-brief-intro">
    <h3><MessagesSquare size={19} aria-hidden="true"/>{title}</h3>
    {!result&&<p className="small muted">{page.facts.open?t('เมื่อกดสร้างสรุป ระบบอาจส่งเฉพาะจำนวนงานให้ OpenAI ผ่าน ARSA โดยไม่ส่งชื่อ ข้อความ หรือชั่วโมงทำงาน','Only task counts may be sent to OpenAI through ARSA when you create a brief. Names, text and hours stay here.'):t('สรุปจากรายงานนี้ได้โดยไม่ส่งข้อมูลให้ OpenAI','This brief uses the report only. No data goes to OpenAI.')}</p>}
    {completed&&<p className="small muted">{source}</p>}
   </div>
   <div className="review-brief-actions">
    {content?<button type="button" className="button secondary" onClick={()=>void copyBrief()}>
     {copy==='copied'?<Check size={16} aria-hidden="true"/>:<Copy size={16} aria-hidden="true"/>}
     {copy==='copied'?t('คัดลอกแล้ว','Copied'):t('คัดลอกสรุป','Copy brief')}
    </button>:null}
    <button type="button" className={content?'button secondary':'button primary'} disabled={result==='loading'}
     onClick={()=>{if(content)setResult(null);else if(result==='changed')refresh();else void request();}}>
     {content?t('ซ่อนสรุป','Hide brief'):result==='loading'?t('กำลังสรุป…','Preparing…'):result==='changed'?t('โหลดรายงานใหม่','Refresh review'):t('สร้างสรุป','Create brief')}
    </button>
   </div>
  </div>
  <div aria-live="polite" aria-atomic="true">
   {result==='changed'&&<p>{t('จำนวนงานเปลี่ยนไป กรุณาโหลดรายงานใหม่ก่อนสร้างสรุป','Task counts changed. Refresh the review to create a new brief.')}</p>}
   {content&&<>
    <dl className="review-brief-facts">
     <div><dt>{current}</dt><dd>{content.status}</dd></div>
     <div><dt>{week}</dt><dd>{content.effort}</dd></div>
    </dl>
    {signals&&<p className="small muted">{signals}</p>}
    {content.question&&<div className="review-brief-focus"><strong>{content.topic}</strong><p>{content.question}</p></div>}
    {copy==='failed'&&<p className="small">{t('คัดลอกไม่สำเร็จ เลือกข้อความสรุปแล้วคัดลอกได้โดยตรง','Clipboard unavailable. Select and copy the text directly.')}</p>}
   </>}
  </div>
 </section>;
}
