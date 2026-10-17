'use client';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {ExternalLink} from 'lucide-react';
import type {OutcomePortfolioItem} from '@/domain/outcome-view';
import {useI18n} from '@/lib/i18n/provider';
import {Empty,Field,type ViewProps} from './shared';
import {useOutcomes} from './use-outcomes';

export function Outcomes({data}:ViewProps){
 const {language}=useI18n(),params=useSearchParams(),t=(th:string,en:string)=>language==='th'?th:en;
 const query=new URLSearchParams(params?.toString());query.set('limit','30');
 const results=useOutcomes(query.toString(),true,data);
 const set=(key:string,value:string)=>{
  const url=new URL(window.location.href);url.searchParams.delete('cursor');
  if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);
  if(key==='team')url.searchParams.delete('workstream');
  window.history.replaceState(null,'',url.pathname+url.search);window.dispatchEvent(new PopStateEvent('popstate'));
 };
 const clear=()=>{window.history.replaceState(null,'','/outcomes');window.dispatchEvent(new PopStateEvent('popstate'));};
 const team=params?.get('team')??'';
 return <section className="outcome-workspace" aria-label={t('ภาพรวมผลลัพธ์','Outcome Portfolio')}>
  <div className="outcome-filters">
   <Field label={t('ค้นหาผลลัพธ์','Search outcomes')}><input type="search" maxLength={200} value={params?.get('search')??''} onChange={event=>set('search',event.target.value)}/></Field>
   <Field label={t('ทีม','Team')}><select value={team} onChange={event=>set('team',event.target.value)}><option value="">{t('ทุกทีม','All teams')}</option>{data.teams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Field label={t('กลุ่มงาน','Workstream')}><select value={params?.get('workstream')??''} onChange={event=>set('workstream',event.target.value)}><option value="">{t('ทุกกลุ่มงาน','All workstreams')}</option>{data.workstreams.filter(row=>!team||row.teamId===team).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
   <Field label={t('โปรเจกต์','Project')}><select value={params?.get('project')??''} onChange={event=>set('project',event.target.value)}><option value="">{t('ทุกโปรเจกต์','All projects')}</option>{data.projects.map(row=><option key={row.id} value={row.id}>{row.title}</option>)}</select></Field>
   <Field label="KPI ID"><input type="number" min={1} step={1} value={params?.get('kpi')??''} onChange={event=>set('kpi',event.target.value)}/></Field>
   <Field label={t('งานที่ต้องติดตาม','Delivery attention')}><select value={params?.get('attention')??''} onChange={event=>set('attention',event.target.value)}><option value="">{t('ทั้งหมด','All')}</option><option value="blocked">{t('ติดปัญหา','Blocked')}</option><option value="overdue">{t('เกินกำหนด','Overdue')}</option></select></Field>
  </div>
  <div className="outcome-toolbar"><p className="muted" role="status">{results.loading?t('กำลังโหลดผลลัพธ์…','Loading outcomes…'):`${results.total} ${t('ผลลัพธ์','outcomes')}`}</p><button type="button" className="button secondary small-button" onClick={clear}>{t('ล้างตัวกรองผลลัพธ์','Clear outcome filters')}</button></div>
  <p className="small muted">{t('ผล KPI มาจากข้อมูล KPI โดยตรง จำนวนงานใช้แสดงการส่งมอบ ไม่ใช่คะแนนผลลัพธ์หรือสัดส่วนการมีส่วนร่วม','KPI values come directly from the KPI record. Delivery counts are not an outcome score or contribution percentage.')}</p>
  {results.error&&<div className="error-banner" role="alert">{results.error}<button type="button" className="button secondary small-button" onClick={results.reload}>{t('ลองอีกครั้ง','Retry')}</button></div>}
  {!results.loading&&!results.error&&!results.items.length&&<Empty title={t('ไม่มีผลลัพธ์ตามตัวกรอง','No outcomes match these filters')}/>}
  <div className="outcome-list">{results.items.map(item=><OutcomeCard key={item.kpiId} item={item} teams={data.teams}/>)}</div>
  {results.hasMore&&<button type="button" className="button secondary" disabled={results.loading} onClick={results.loadMore}>{t('แสดงผลลัพธ์เพิ่ม','Show more outcomes')}</button>}
 </section>;
}

function OutcomeCard({item,teams}:{item:OutcomePortfolioItem;teams:ViewProps['data']['teams']}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const kpi=item.kpi;
 return <article className="panel outcome-card" data-testid={'outcome-'+item.kpiId}>
  <header><div><span className="small muted">{kpi?teams.find(team=>team.id===kpi.teamId)?.name??kpi.teamId:'#'+item.kpiId}</span><h2>{kpi?.name??t('KPI ไม่พร้อมใช้งาน','KPI unavailable')}</h2></div>{kpi&&<Link className="button secondary small-button" href={'/kpi?kpi='+item.kpiId}>{t('เปิด KPI','Open KPI')}<ExternalLink size={14}/></Link>}</header>
  {kpi&&<div className="outcome-values"><strong>{kpi.actual.toLocaleString()} / {kpi.target.toLocaleString()} {kpi.unit}</strong><span className="count-pill">{t('ระดับที่บันทึก','Recorded rating')}: {kpi.ratingGrade}</span></div>}
  {!kpi&&<p className="small muted">{t('เก็บความสัมพันธ์ไว้โดยไม่แสดงข้อมูล KPI ที่ลบหรือเข้าไม่ถึง','The relationship is retained without showing deleted or inaccessible KPI data.')}</p>}
  <dl className="outcome-delivery">
   <div><dt>{t('โปรเจกต์ที่เชื่อมโยง','Linked projects')}</dt><dd>{item.delivery.linkedProjects}</dd></div>
   <div><dt>{t('งานที่เชื่อมโยง','Linked tasks')}</dt><dd>{item.delivery.linkedTasks}</dd></div>
   <div><dt>{t('งานที่ยังเปิด','Open tasks')}</dt><dd>{item.delivery.openTasks}</dd></div>
   <div><dt>{t('ติดปัญหา','Blocked')}</dt><dd>{item.delivery.blockedTasks}</dd></div>
   <div><dt>{t('เกินกำหนด','Overdue')}</dt><dd>{item.delivery.overdueTasks}</dd></div>
  </dl>
  <ul className="outcome-link-list">{item.links.map(({link,target})=><li key={link.id}>{target?<Link className="text-link" href={target.kind==='task'?'/tasks?task='+encodeURIComponent(target.id):'/tasks?project='+encodeURIComponent(target.id)}>{target.title}</Link>:<span>{t('รายการไม่พร้อมใช้งาน','Target unavailable')} · {link.targetId}</span>}<small>{link.targetKind==='task'?t('งาน','Task'):t('โปรเจกต์','Project')}</small></li>)}</ul>
  {!item.links.length&&<p className="small muted">{t('ยังไม่ได้เชื่อมงานหรือโปรเจกต์','No projects or tasks explicitly linked')}</p>}
 </article>;
}
