'use client';
import {collectExportPages} from '@/lib/paged-export';
import {ExportControl} from './data-transfer';
import type {ExportLease} from './export-scope';
import {useCallback,useMemo,useRef,useState,useEffect} from 'react';
import type {PublicActivity} from '@/domain/model';
import {api} from '@/lib/client';
import {clientAccessEnforced,clientWorkspaceAdmin} from '@/lib/access-client';
import {History,Search,ArrowUpRight} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';
import {activityDetail} from '@/lib/i18n/activity';
import {Avatar,Empty,type ViewProps} from './shared';

export function ActivityLog({data,session,onOpenTask}:ViewProps){
 const {tr,language,formatTime}=useI18n();
 const [selectedSource,setSource]=useState<'PM'|'KPI'>('PM');
 const canReadKpiAudit=!clientAccessEnforced(data)||clientWorkspaceAdmin(data,session);
 const source=canReadKpiAudit?selectedSource:'PM';
 const [query,setQuery]=useState(''),[actor,setActor]=useState(''),[action,setAction]=useState(''),[period,setPeriod]=useState(''),[limit,setLimit]=useState(50);
 const people=useMemo(()=>new Map(data.members.map(member=>[member.id,member.name])),[data.members]);
 const tasks=useMemo(()=>new Map(data.tasks.map(task=>[task.id,task])),[data.tasks]);
 const entityName=(id:string)=>tasks.get(id)?.title??data.projects.find(p=>p.id===id)?.title??data.workstreams.find(w=>w.id===id)?.name??data.governance.find(g=>g.id===id)?.title??people.get(id)??id;
 const [page,setPage]=useState<{items:PublicActivity[];total:number;actors:string[];actions:string[]}>({items:[],total:0,actors:[],actions:[]});
 const [loading,setLoading]=useState(false),[loadError,setLoadError]=useState('');
 useEffect(()=>{setLimit(50);},[data.activity]);
 useEffect(()=>{
  if(source!=='PM')return;
  const abort=new AbortController();
  const timer=setTimeout(()=>{setLoading(true);setLoadError('');const params=new URLSearchParams({q:query.trim(),actor,action,days:period||'0',offset:String(limit-50),limit:'50'});
   void api<typeof page>('/api/activity?'+params,{signal:abort.signal}).then(next=>{if(!abort.signal.aborted)setPage(old=>({...next,items:limit===50?next.items:[...new Map([...old.items,...next.items].map(item=>[item.id,item])).values()]}));}).catch(e=>{if(!abort.signal.aborted)setLoadError(e instanceof Error?e.message:'Could not load activity');}).finally(()=>{if(!abort.signal.aborted)setLoading(false);});
  },150);
  return()=>{clearTimeout(timer);abort.abort();};
 },[query,actor,action,period,limit,source,data.activity]);
 async function exportActivity(lease:ExportLease){const all:PublicActivity[]=[];for(let offset=0;offset<20000;offset+=100){lease.assertCurrent();const result=await api<{items:PublicActivity[];total:number}>('/api/activity?'+new URLSearchParams({q:query.trim(),actor,action,days:period||'0',offset:String(offset),limit:'100'}),{signal:lease.signal});lease.assertCurrent();all.push(...result.items);if(all.length>=result.total||!result.items.length)return [...new Map(all.map(e=>[e.id,e])).values()].map(e=>({...e,detail:activityDetail(e,language),actorName:people.get(e.actorId)??e.actorId,entityName:entityName(e.entityId)}));}throw Error('More than 20,000 events. Narrow the activity filters before exporting.');}
 const actions=page.actions,actors=[...page.actors].sort((a,b)=>(people.get(a)??a).localeCompare(people.get(b)??b)),events=page.items;
 const reset=()=>{setQuery('');setActor('');setAction('');setPeriod('');setLimit(50);};
 return <>{canReadKpiAudit&&<div className="view-tabs" role="group" aria-label="Activity source"><button className={`button ${source==='PM'?'primary':'secondary'}`} aria-pressed={source==='PM'} onClick={()=>setSource('PM')}>PM activity</button><button className={`button ${source==='KPI'?'primary':'secondary'}`} aria-pressed={source==='KPI'} onClick={()=>setSource('KPI')}>KPI audit & imports</button></div>}{source==='KPI'?<KpiAudit/>:<section className="panel activity-tracking" aria-label={tr('ประวัติกิจกรรม')}>
  <div className="panel-heading"><div><h2><History size={19}/>{tr('ประวัติกิจกรรม')}</h2><p>{tr('ประวัติการเปลี่ยนแปลงที่คุณมีสิทธิ์ดู · อ่านอย่างเดียว · เวลาไทย')}</p></div><span className="count-pill" role="status">{tr('พบ {0} รายการ',{'0':page.total})}</span></div>
  <ExportControl name="activity" loadRows={exportActivity} headers={['id','actorId','actorName','action','entityId','entityName','detail','createdAt']}/><div className="activity-tracking-filters">
   <label className="form-field"><span>{tr('ค้นหากิจกรรม')}</span><div className="activity-search"><Search size={16} aria-hidden="true"/><input value={query} onChange={e=>{setQuery(e.target.value);setLimit(50);}} placeholder={tr('ค้นหากิจกรรม')}/></div></label>
   <label className="form-field"><span>{tr('ผู้ดำเนินการ')}</span><select value={actor} onChange={e=>{setActor(e.target.value);setLimit(50);}}><option value="">{tr('ทุกคน')}</option>{actors.map(id=><option key={id} value={id}>{people.get(id)??id}</option>)}</select></label>
   <label className="form-field"><span>{tr('ประเภทกิจกรรม')}</span><select value={action} onChange={e=>{setAction(e.target.value);setLimit(50);}}><option value="">{tr('ทุกประเภท')}</option>{actions.map(value=><option key={value} value={value}>{value.replaceAll('_',' ')}</option>)}</select></label>
   <label className="form-field"><span>{tr('ช่วงเวลา')}</span><select value={period} onChange={e=>{setPeriod(e.target.value);setLimit(50);}}><option value="">{tr('ทั้งหมด')}</option><option value="1">{tr('24 ชั่วโมงล่าสุด')}</option><option value="7">{tr('7 วันล่าสุด')}</option><option value="30">{tr('30 วันล่าสุด')}</option></select></label>
   <button className="button secondary" onClick={reset}>{tr('ล้างตัวกรอง')}</button>
  </div>
  {loadError&&<p role="alert">{loadError}</p>}
  {events.length?<ol className="activity-tracking-list">{events.map(event=><li key={event.id}>
   <Avatar small name={people.get(event.actorId)??event.actorId}/><div className="activity-tracking-content"><div className="activity-tracking-meta"><strong>{people.get(event.actorId)??event.actorId}</strong><time dateTime={event.createdAt}>{formatTime(event.createdAt)}</time></div><span className="activity-action-code">{event.action.replaceAll('_',' ')}</span><p>{activityDetail(event,language)}</p><div className="activity-tracking-target">{tasks.has(event.entityId)?<button className="text-link" onClick={()=>onOpenTask(event.entityId)}>{entityName(event.entityId)}<ArrowUpRight size={14}/></button>:<span>{entityName(event.entityId)}</span>}</div></div>
  </li>)}</ol>:loading?<p role="status">{tr('กำลังโหลด')}</p>:<Empty title={tr('ไม่พบกิจกรรม')} description={tr('ลองเปลี่ยนตัวกรองหรือรีเฟรชเพื่ออ่านประวัติล่าสุด')}/>}
  {page.total>events.length&&<div className="activity-tracking-more"><button className="button secondary" disabled={loading} onClick={()=>setLimit(value=>value+50)}>{tr('แสดงเพิ่ม')}</button></div>}
 </section>}</>;
}

type AuditEvent={id:string;actorId:string;actorName:string;action:string;importId?:string;kpiId?:number;createdAt:string;before:unknown;after:unknown};
function KpiAudit(){
 const {formatTime}=useI18n();
 const [events,setEvents]=useState<AuditEvent[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[more,setMore]=useState(true);
 const active=useRef<AbortController|null>(null),pageOffset=useRef(0);
 const load=useCallback(async(reset=false)=>{
  active.current?.abort();
  const controller=new AbortController();active.current=controller;
  setBusy(true);setError('');
  try{
   const offset=reset?0:pageOffset.current;
   const next=await api<AuditEvent[]>('/api/kpi/audit?offset='+offset,{signal:controller.signal});
   if(controller.signal.aborted)return;
   pageOffset.current=offset+next.length;
   setEvents(old=>reset?next:[...old,...next]);
   setMore(next.length===100);
  }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load audit');}
  finally{if(!controller.signal.aborted)setBusy(false);}
 },[]);
 useEffect(()=>{void load(true);return()=>active.current?.abort();},[load]);
 const groups=new Map<string,AuditEvent[]>();for(const event of events){const key=event.importId??event.id;groups.set(key,[...(groups.get(key)??[]),event]);}
 async function exportAudit(lease:ExportLease){const all=await collectExportPages(async offset=>{lease.assertCurrent();const page=await api<AuditEvent[]>('/api/kpi/audit?offset='+offset,{signal:lease.signal});lease.assertCurrent();return page;});return all.map(e=>({...e,before:JSON.stringify(e.before),after:JSON.stringify(e.after)}));}
 return <section className="panel activity-tracking"><ExportControl name="kpi-audit" loadRows={exportAudit} headers={['id','actorId','actorName','action','importId','kpiId','createdAt','before','after']}/><div className="panel-heading"><div><h2>KPI audit trail</h2><p>Read-only · before and after values · retained for at least 24 months</p></div><button className="button secondary" disabled={busy} onClick={()=>void load(true)}>Refresh</button></div>{error&&<p role="alert">{error}</p>}
 {[...groups].map(([key,items])=><details key={key} className="settings-card"><summary>{items[0].importId?'Import '+key:items[0].action+' · KPI '+items[0].kpiId} · {items[0].actorName} · {formatTime(items[0].createdAt)} · {items.length} events</summary>{items.map(event=><div key={event.id}><p><strong>{event.action}</strong> · {event.actorName} · {formatTime(event.createdAt)} · KPI {event.kpiId??'—'}</p><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify({before:event.before,after:event.after},null,2)}</pre></div>)}</details>)}
 {!events.length&&!busy&&!error&&<p>No KPI changes recorded yet.</p>}{more&&<button className="button secondary" disabled={busy} onClick={()=>void load()}>Load more</button>}</section>;
}
