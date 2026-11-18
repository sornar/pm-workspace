'use client';
import {useLayoutEffect,useState,useSyncExternalStore} from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {RotateCcw,RotateCw,Layers3,List,ArrowUpRight,Pause,Play} from 'lucide-react';
import type {OverviewPage} from '@/domain/overview-view';
import type {TeamDefinition} from '@/domain/model';
import {groupWorkMap,workplaceWorkers} from '@/domain/work-map';
import {useI18n} from '@/lib/i18n/provider';
import {useTaskQuery} from './use-task-query';
import {Empty,StatusBadge} from './shared';
import {restoreWorkMapView,type WorkMapMemory} from './work-map-memory';
import './work-map.css';

function SceneLoading(){const {language}=useI18n();return <p role="status" className="workmap-message">{language==='th'?'กำลังเตรียมสำนักงาน 3D…':'Preparing the 3D workspace…'}</p>;}
const WorkplaceScene=dynamic(()=>import('./workplace-scene'),{ssr:false,loading:SceneLoading});
const reducedQuery='(prefers-reduced-motion: reduce)';
const subscribeReduced=(notify:()=>void)=>{const media=window.matchMedia(reducedQuery);media.addEventListener('change',notify);return()=>media.removeEventListener('change',notify);};
const reducedSnapshot=()=>window.matchMedia(reducedQuery).matches;
const flatQuery='(max-width: 767px), (prefers-reduced-motion: reduce)';
const subscribe=(notify:()=>void)=>{const media=window.matchMedia(flatQuery);media.addEventListener('change',notify);return()=>media.removeEventListener('change',notify);};
const flatSnapshot=()=>window.matchMedia(flatQuery).matches;
const serverFlatSnapshot=()=>true;
interface Props {overview:OverviewPage;teams:Pick<TeamDefinition,'id'|'name'>[];onOpenTask:(id:string)=>void;memory?:{current:WorkMapMemory|null};memoryScope?:string;}
export function WorkMapOverview({overview,teams,onOpenTask,memory,memoryScope=''}:Props){
 const {language}=useI18n(),th=language==='th';
 const visibleTeams=teams.filter(team=>overview.workstreams.some(stream=>stream.teamId===team.id));
 const [initial]=useState(()=>{const restored=restoreWorkMapView(memory?.current??null,memoryScope,overview.query,visibleTeams.map(row=>row.id),overview.projects.map(row=>row.project.id));
  if(restored.selected){try{const value:unknown=JSON.parse(restored.selected);if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string'||typeof value[1]!=='string'||!visibleTeams.some(row=>row.id===value[0])||!overview.members.some(row=>row.id===value[1]))restored.selected='';}catch{restored.selected='';}}
  return restored;});
 const [team,setTeam]=useState(initial.team),[project,setProject]=useState(initial.project),[status,setStatus]=useState(initial.status);
 const preferredFlat=useSyncExternalStore(subscribe,flatSnapshot,serverFlatSnapshot);
 const [manualFlat,setManualFlat]=useState<boolean|null>(initial.manualFlat),[turn,setTurn]=useState(initial.turn);
 const flat=manualFlat??preferredFlat;
 const reduced=useSyncExternalStore(subscribeReduced,reducedSnapshot,serverFlatSnapshot);
 const [manualPlaying,setManualPlaying]=useState<boolean|null>(initial.manualPlaying),[resetId,setResetId]=useState(initial.resetId),[selected,setSelected]=useState(initial.selected);
 useLayoutEffect(()=>{if(memory)memory.current={scope:memoryScope,state:{team,project,status,manualFlat,turn,manualPlaying,resetId,selected}};},[memory,memoryScope,team,project,status,manualFlat,turn,manualPlaying,resetId,selected]);
 const playing=manualPlaying??!reduced;
 const params=new URLSearchParams({queue:'open',limit:'100',sort:'due'});if(team)params.set('team',team);if(project)params.set('project',project);if(status)params.set('status',status);
 const query=params.toString();
 return <section className="workmap panel" aria-label={th?'ผังภาพรวมการทำงาน':'Work overview map'}>
  <header className="workmap-heading"><div><span className="eyebrow">TEAM · PROJECT · TASK</span><h2>{th?'สำนักงานของทีม':'Team workspace'}</h2><p>{th?'เห็นสมาชิกและงานที่รับผิดชอบในสำนักงานจำลอง เลือกตัวคนเพื่อดูงาน':'Explore members and their assigned work in a miniature office. Select a worker to see their tasks.'}</p></div><span className="count-pill">{th?'อิงสถานะงานล่าสุดที่รีเฟรช':'Latest refreshed task status'}</span></header>
  <div className="workmap-filters">
   <label className="form-field"><span>{th?'ทีม':'Team'}</span><select aria-label={th?'ทีมในผัง':'Map team'} value={team} onChange={event=>{setTeam(event.target.value);setProject('');}}><option value="">{th?'ทุกทีมที่เข้าถึงได้':'All accessible teams'}</option>{visibleTeams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
   <label className="form-field"><span>{th?'โปรเจกต์':'Project'}</span><select aria-label={th?'โปรเจกต์ในผัง':'Map project'} value={project} onChange={event=>setProject(event.target.value)}><option value="">{th?'ทุกโปรเจกต์และงานประจำ':'All projects and routine work'}</option>{overview.projects.map(row=><option key={row.project.id} value={row.project.id}>{row.project.title}</option>)}</select></label>
   <label className="form-field"><span>{th?'สถานะ':'Status'}</span><select aria-label={th?'สถานะในผัง':'Map status'} value={status} onChange={event=>setStatus(event.target.value)}><option value="">{th?'งานที่ยังเปิดทั้งหมด':'All open work'}</option><option value="IN_PROGRESS">{th?'กำลังทำ':'In progress'}</option><option value="BLOCKED">{th?'ติดปัญหา':'Blocked'}</option><option value="IN_REVIEW">{th?'รอตรวจ':'In review'}</option><option value="NOT_STARTED">{th?'ยังไม่เริ่ม':'Not started'}</option></select></label>
  </div>
  <WorkMapTasks key={JSON.stringify([query,overview.checkedAt])} query={query} overview={overview} teams={teams} onOpenTask={onOpenTask} flat={flat} turn={turn} onFlat={setManualFlat} onTurn={setTurn} playing={playing} onPlaying={setManualPlaying} resetId={resetId} onReset={()=>{setTurn(0);setResetId(value=>value+1);}} selected={selected} onSelect={setSelected}/>
 </section>;
}
function WorkMapTasks({query,overview,teams,onOpenTask,flat,turn,onFlat,onTurn,playing,onPlaying,resetId,onReset,selected,onSelect}:Props&{query:string;flat:boolean;turn:number;onFlat:(flat:boolean)=>void;onTurn:(turn:number)=>void;playing:boolean;onPlaying:(playing:boolean)=>void;resetId:number;onReset:()=>void;selected:string;onSelect:(key:string)=>void}){
 const {language,formatDate}=useI18n(),th=language==='th';
 const {items,total,loading,error,reset}=useTaskQuery({enabled:true,query,refreshKey:overview.checkedAt});
 const groups=groupWorkMap(overview,items,teams),workers=workplaceWorkers(groups,overview.members),chosen=workers.find(worker=>worker.key===selected)??workers[0];
 const mapped=groups.reduce((count,team)=>count+team.projects.reduce((sum,project)=>sum+project.tasks.length,0),0);
 const listLink=<Link className="text-link" href={'/tasks?'+query}>{th?'เปิดรายการทั้งหมด':'Open full list'}<ArrowUpRight size={14}/></Link>;
 const owner=(id:string)=>overview.members.find(row=>row.id===id)?.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope');
 const projectName=(name:string|null,kind:string)=>kind==='routine'?(th?'งานประจำ / ไม่ผูกโปรเจกต์':'Routine / no project'):name??(th?'ข้อมูลโปรเจกต์ไม่พร้อมใช้งาน':'Project details unavailable');
 if(loading)return <><p className="workmap-message" role="status">{th?'กำลังอ่านงานตามสิทธิ์…':'Loading accessible work…'}</p><p className="workmap-message">{listLink}</p></>;
 if(error)return <><div className="error-banner" role="alert"><span>{th?'ยังอ่านงานไม่ได้ กรุณาลองอีกครั้ง':'Work is unavailable. Please try again.'}</span><button type="button" className="button secondary" onClick={reset}>{th?'ลองอีกครั้ง':'Retry'}</button></div><p className="workmap-message">{listLink}</p></>;
 return <>
  <div className="workmap-tools"><span role="status">{th?`โหลดแล้ว ${items.length} / ${total} งานที่ระบบรายงาน · จัดเข้าผัง ${mapped} งาน`:`Loaded ${items.length} / ${total} reported tasks · Mapped ${mapped} tasks`}</span><div className="workmap-view-controls" role="group" aria-label={th?'รูปแบบผัง':'Map view'}>
   <button type="button" className="button secondary" aria-pressed={!flat} onClick={()=>onFlat(false)}><Layers3 size={16}/>3D</button>
   <button type="button" className="button secondary" aria-pressed={flat} onClick={()=>onFlat(true)}><List size={16}/>{th?'รายการ 2D':'2D list'}</button>
   {!flat&&<><button type="button" className="button secondary" onClick={()=>onPlaying(!playing)}>{playing?<Pause size={16}/>:<Play size={16}/ >}{playing?(th?'หยุดภาพเคลื่อนไหว':'Pause animation'):(th?'เล่นภาพเคลื่อนไหว':'Play animation')}</button><button type="button" className="icon-button" aria-label={th?'หมุนผังซ้าย':'Rotate map left'} disabled={turn<=-12} onClick={()=>onTurn(Math.max(-12,turn-4))}><RotateCcw size={18}/></button><button type="button" className="icon-button" aria-label={th?'หมุนผังขวา':'Rotate map right'} disabled={turn>=12} onClick={()=>onTurn(Math.min(12,turn+4))}><RotateCw size={18}/></button><button type="button" className="button secondary" onClick={onReset}>{th?'ตั้งมุมมองใหม่':'Reset view'}</button></>}
  </div>{listLink}</div>
  {items.length<total&&<p className="workmap-message">{th?'ผังแสดงไม่เกิน 100 งานต่อครั้ง ระบบรายงานงานมากกว่าที่โหลดไว้ ลองปรับตัวกรองหรือเปิดรายการทั้งหมด':'The map shows up to 100 tasks at a time. More tasks were reported than loaded; refine the filters or open the full list.'}</p>}
  {mapped>0&&mapped<items.length&&<p className="workmap-message">{th?'งานบางรายการที่โหลดมาไม่แสดงในผัง':'Some loaded tasks are not shown in the map.'}</p>}
  <div className="workmap-legend" aria-label={th?'คำอธิบายสถานะ':'Status legend'}>{(['IN_PROGRESS','BLOCKED','IN_REVIEW','NOT_STARTED'] as const).map(status=><StatusBadge key={status} status={status}/>)}</div>
  {!groups.length?<Empty title={items.length?(th?'ไม่มีงานที่โหลดมาแสดงในผังนี้ได้':'No loaded tasks can be shown in this map.'):total?(th?'หน้านี้ไม่มีงานที่ส่งกลับมา':'No tasks were returned on this page.'):(th?'ไม่มีงานตรงกับตัวกรองนี้':'No work matches these filters')} description={items.length||total?(th?'เปิดรายการทั้งหมดหรือลองเปลี่ยนตัวกรอง':'Open the full list or adjust the filters.'):(th?'ลองเลือกงานที่ยังเปิดทั้งหมดหรือเปลี่ยนทีมและโปรเจกต์':'Try All open work or change the team and project.')}/>:flat?<div className="workmap-scene workmap-flat" tabIndex={0} role="region" aria-label={th?'ผังทีม โปรเจกต์ และงาน':'Team, project and task map'}>
   <div className="workmap-board" style={{transform:'none'}}>{groups.map(team=><section className="workmap-team" key={team.id}>
    <header><span className="eyebrow">{th?'ทีม':'TEAM'}</span><h3>{team.name}</h3><span>{team.projects.reduce((n,row)=>n+row.tasks.length,0)} {th?'งานในหน้านี้':'tasks on this page'}</span></header>
    <div className="workmap-projects">{team.projects.map(project=><section className="workmap-project" key={project.id}>
     <h4>{projectName(project.name,project.kind)}</h4><div className="workmap-task-list">{project.tasks.map(task=><button type="button" className={'workmap-task workmap-status-'+task.status.toLowerCase()} key={task.id} onClick={()=>onOpenTask(task.id)}>
      <strong>{task.title}</strong><StatusBadge status={task.status}/><span>{owner(task.ownerId)}</span><small>{formatDate(task.dueDate)}</small>
     </button>)}</div>
    </section>)}</div>
   </section>)}</div>
  </div>:<div className="workplace-layout">
   <div className="workplace-stage"><WorkplaceScene workers={workers.slice(0,12)} selected={chosen?.key??''} onSelect={onSelect} playing={playing} turn={turn} resetId={resetId} onFallback={()=>onFlat(true)} th={th}/></div>
   <aside className="workplace-inspector" aria-label={th?'สมาชิกและงานที่รับผิดชอบ':'Member and assigned work'}>
    <span className="workplace-avatar" aria-hidden="true">{(chosen?.name??'?').slice(0,1)}</span><h3>{chosen?.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope')}</h3><p className="muted">{chosen?.teamName}</p>
    {chosen&&<StatusBadge status={chosen.status}/>}<h4>{th?'งานที่โหลดในหน้านี้':'Work loaded on this page'}</h4>
    <div className="workplace-assigned">{chosen?.tasks.map(task=><button type="button" className="workmap-task" key={task.id} onClick={()=>onOpenTask(task.id)}><strong>{task.title}</strong><small>{chosen.projects.find(project=>project.id===(task.projectId||'__routine__'))?.name??(task.projectId?(th?'ไม่มีชื่อโปรเจกต์ในขอบเขตนี้':'Project name unavailable in this scope'):(th?'งานประจำ':'Routine work'))}</small><StatusBadge status={task.status}/><small>{formatDate(task.dueDate)}</small><span>{th?'เปิดรายละเอียดงาน':'Open task details'}<ArrowUpRight size={14}/></span></button>)}</div>
   </aside>
   <div className="workplace-members" role="group" aria-label={th?'เลือกสมาชิก':'Select a member'}>{workers.map(worker=><button type="button" className="workplace-member" aria-pressed={chosen?.key===worker.key} key={worker.key} onClick={()=>onSelect(worker.key)}><span aria-hidden="true">{(worker.name??'?').slice(0,1)}</span>{worker.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope')}<small>{worker.tasks.length} {th?'งาน':'tasks'}</small></button>)}</div>
   {workers.length>12&&<p className="workmap-message">{th?'ฉาก 3D แสดง 12 สมาชิกแรกจากงานในผัง เลือกรายชื่อหรือรายการ 2D เพื่อดูสมาชิกที่เหลือ':'The scene shows the first 12 members from mapped work. Use the member selector or 2D list for the rest.'}</p>}
  </div>}
  <p className="workmap-footnote">{th?'ตัวคนและการเคลื่อนไหวเป็นภาพประกอบสถานะงานที่โหลด ไม่ใช่ข้อมูลออนไลน์หรือตำแหน่งจริงของสมาชิก ฉากนี้อ่านอย่างเดียว':'Workers and animation illustrate loaded task status, not live presence or a member’s real location. This workspace is read-only.'}</p>
 </>;
}
