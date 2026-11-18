'use client';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {Activity,AlertTriangle,Clock3,FolderKanban,Target,Workflow} from 'lucide-react';
import type {PortfolioPage,PortfolioTeamSummary} from '@/domain/portfolio';
import {api,type WorkspaceBootstrap} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {Empty,Field} from './shared';

export function Portfolio({bootstrap,refreshKey}:{bootstrap:WorkspaceBootstrap;refreshKey?:string}){
 const {language}=useI18n(),params=useSearchParams(),t=(th:string,en:string)=>language==='th'?th:en;
 const [page,setPage]=useState<PortfolioPage>({items:[]}),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const active=useRef<AbortController|null>(null);
 const query=useMemo(()=>{
  const value=new URLSearchParams();
  for(const key of ['team','workstream','project','kpi','from','to']){const item=params?.get(key);if(item)value.set(key,item);}
  return value.toString();
 },[params]);
 const load=useCallback(async()=>{
  active.current?.abort();const controller=new AbortController();active.current=controller;setLoading(true);setError('');setPage({items:[]});
  try{const value=await api<PortfolioPage>('/api/portfolio'+(query?'?'+query:''),{signal:controller.signal});if(!controller.signal.aborted)setPage(value);}
  catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:language==='th'?'โหลด Portfolio ไม่สำเร็จ':'Could not load portfolio');}
  finally{if(!controller.signal.aborted)setLoading(false);}
 },[query,language]);
 useEffect(()=>{void load();return()=>active.current?.abort();},[load,refreshKey]);
 const set=(key:string,value:string)=>{const url=new URL(window.location.href);if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);if(key==='team')url.searchParams.delete('workstream');window.history.replaceState(null,'',url.pathname+url.search);window.dispatchEvent(new PopStateEvent('popstate'));};
 const clear=()=>{window.history.replaceState(null,'','/portfolio');window.dispatchEvent(new PopStateEvent('popstate'));};
 const team=params?.get('team')??'';
 return <section className="portfolio-workspace" aria-label={t('Portfolio ข้ามทีม','Cross-team portfolio')}>
  <div className="panel portfolio-filters">
   <Field label={t('ทีม','Team')}><select value={team} onChange={event=>set('team',event.target.value)}><option value="">{t('ทุกทีมที่เข้าถึงได้','All accessible teams')}</option>{bootstrap.teams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Field label={t('กลุ่มงาน','Workstream')}><select value={params?.get('workstream')??''} onChange={event=>set('workstream',event.target.value)}><option value="">{t('ทุกกลุ่มงาน','All workstreams')}</option>{bootstrap.workstreams.filter(row=>!team||row.teamId===team).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Field label={t('ตั้งแต่','From')}><input type="date" value={params?.get('from')??''} onChange={event=>set('from',event.target.value)}/></Field>
   <Field label={t('ถึง','To')}><input type="date" value={params?.get('to')??''} onChange={event=>set('to',event.target.value)}/></Field>
   <button type="button" className="button secondary" onClick={clear}>{t('ล้างตัวกรอง','Clear filters')}</button>
  </div>
  <div className="portfolio-toolbar"><p className="muted" role="status" tabIndex={-1}>{loading?t('กำลังโหลด Portfolio…','Loading portfolio…'):error?t('โหลด Portfolio ไม่สำเร็จ','Could not load portfolio'):`${page.items.length} ${t('ทีม','teams')}`}</p><button type="button" className="button secondary small-button" onClick={()=>void load()} disabled={loading}>{t('รีเฟรชข้อมูล','Refresh data')}</button></div>
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button type="button" className="button secondary small-button" onClick={()=>void load()}>{t('ลองอีกครั้ง','Retry')}</button></div>}
  {!loading&&!error&&!page.items.length&&<Empty title={t('ไม่มีข้อมูล Portfolio ตามสิทธิ์และตัวกรอง','No portfolio data matches your access and filters')}/>}
  <div className="portfolio-team-grid">{page.items.map(item=><TeamPortfolio key={item.teamId} item={item} teamName={bootstrap.teams.find(row=>row.id===item.teamId)?.name??item.teamId}/>)}</div>
 </section>;
}

function TeamPortfolio({item,teamName}:{item:PortfolioTeamSummary;teamName:string}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const sections=[
  {label:t('ผลลัพธ์','Outcomes'),icon:Target,primary:item.outcomes.kpis,detail:`${item.outcomes.openTasks} ${t('งานเปิด','open')} · ${item.outcomes.blockedTasks} ${t('ติดปัญหา','blocked')} · ${item.outcomes.overdueTasks} ${t('เกินกำหนด','overdue')}`},
  {label:t('โปรเจกต์','Projects'),icon:FolderKanban,primary:item.projects.active,detail:`${item.projects.overdue} ${t('เกินกำหนด','overdue')}`},
  {label:t('งาน','Tasks'),icon:Activity,primary:item.tasks.open,detail:`${item.tasks.inReview} ${t('รอตรวจ','in review')} · ${item.tasks.blocked} ${t('ติดปัญหา','blocked')} · ${item.tasks.overdue} ${t('เกินกำหนด','overdue')}`},
  {label:'FTE',icon:Clock3,primary:item.fte.actualHours,detail:`${t('Actual','Actual')} ${formatHours(item.fte.actualHours)} · ${t('Plan','Plan')} ${formatHours(item.fte.plannedHours)}`},
  {label:t('Automation','Automation'),icon:Workflow,primary:item.automation.escalations,detail:t('รายการ escalation ที่ยังเปิด','open escalations')}
 ];
 return <article className="panel portfolio-team" data-testid="portfolio-team">
  <header className="portfolio-team-head"><div><span className="eyebrow">TEAM</span><h2>{teamName}</h2></div>{(item.tasks.blocked>0||item.tasks.overdue>0||item.automation.escalations>0)&&<AlertTriangle size={18} aria-label={t('มีรายการต้องติดตาม','Attention required')}/>}</header>
  <div className="portfolio-section-grid">{sections.map(({label,icon:Icon,primary,detail})=><section className="portfolio-section" key={label} aria-label={label}><div className="portfolio-section-label"><Icon size={16}/><span>{label}</span></div><strong>{label==='FTE'?formatHours(primary):primary.toLocaleString()}</strong><small>{detail}</small></section>)}</div>
  <footer className="portfolio-links"><span>{item.outcomes.linkedProjects} {t('โปรเจกต์เชื่อม KPI','KPI-linked projects')}</span><span>{item.outcomes.linkedTasks} {t('งานเชื่อม KPI','KPI-linked tasks')}</span></footer>
 </article>;
}
const formatHours=(value:number)=>`${Number(value.toFixed(1)).toLocaleString()}h`;
