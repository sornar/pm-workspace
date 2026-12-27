'use client';
import {useCallback,useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {RotateCcw,RotateCw,Layers3,List,ArrowUpRight,ArrowLeft,Pause,Play} from 'lucide-react';
import type {OverviewPage} from '@/domain/overview-view';
import type {TeamDefinition} from '@/domain/model';
import {groupWorkMap,workplaceWorkers} from '@/domain/work-map';
import {meetingAgenda,type AgendaFilter} from '@/domain/meeting-agenda';
import {agendaChoices,MeetingAgendaView} from './meeting-agenda';
import type {AgendaReads} from './weekly-fte';
import {useI18n} from '@/lib/i18n/provider';
import type {TaskQueryPage} from '@/domain/task-query';
import {api} from '@/lib/client';
import {useScopedRead} from './use-scoped-read';
import {Empty,StatusBadge} from './shared';
import {rooms,roomTitles,type Room,type Quality} from './office-layout';
import type {WalkPose} from './office-camera';
import {OfficePanel,useOffice} from './office-panel';
import {Maximize2,Minimize2,Building2,Users,Presentation,ClipboardList,ChartNoAxesCombined,Repeat2,Sun,Moon,Footprints,Orbit,House} from 'lucide-react';
import './work-map.css';
const roomIcons={Projects:Building2,Team:Users,Executive:Presentation,Review:ClipboardList,KPI:ChartNoAxesCombined,Operations:Repeat2};

function SceneLoading(){const {language}=useI18n();return <p role="status" className="workmap-message">{language==='th'?'กำลังเตรียมสำนักงาน 3D…':'Preparing the 3D workspace…'}</p>;}
const WorkplaceScene=dynamic(()=>import('./workplace-scene'),{ssr:false,loading:SceneLoading});
const reducedQuery='(prefers-reduced-motion: reduce)';
const subscribeReduced=(notify:()=>void)=>{const media=window.matchMedia(reducedQuery);media.addEventListener('change',notify);return()=>media.removeEventListener('change',notify);};
const reducedSnapshot=()=>window.matchMedia(reducedQuery).matches;
const flatQuery='(max-width: 767px), (prefers-reduced-motion: reduce)';
const subscribe=(notify:()=>void)=>{const media=window.matchMedia(flatQuery);media.addEventListener('change',notify);return()=>media.removeEventListener('change',notify);};
const flatSnapshot=()=>window.matchMedia(flatQuery).matches;
const serverFlatSnapshot=()=>true;
interface Props {detailTaskId?:string;weekly:AgendaReads;overview:OverviewPage;teams:Pick<TeamDefinition,'id'|'name'>[];onOpenTask:(id:string)=>void;}
export function WorkMapOverview({detailTaskId,weekly,overview,teams,onOpenTask}:Props){
 const {language}=useI18n(),th=language==='th';
 const [team,setTeam]=useState(overview.query.teamId??''),[project,setProject]=useState(overview.query.projectId??''),[status,setStatus]=useState('IN_PROGRESS');
 const visibleTeams=teams.filter(team=>overview.workstreams.some(stream=>stream.teamId===team.id));
 // Reconcile before issuing a read so the selected option always describes
 // the request. A removed option must not silently persist or reappear.
 if(team&&!visibleTeams.some(row=>row.id===team)){setTeam('');setProject('')}
 else if(project&&!overview.projects.some(row=>row.project.id===project))setProject('');
 const preferredFlat=useSyncExternalStore(subscribe,flatSnapshot,serverFlatSnapshot);
 const [quality,setQuality]=useState<Quality>('Auto');
 const [manualFlat,setManualFlat]=useState<boolean|null>(null),[turn,setTurn]=useState(0);
 const flat=manualFlat??preferredFlat;
 const reduced=useSyncExternalStore(subscribeReduced,reducedSnapshot,serverFlatSnapshot);
 const [manualPlaying,setManualPlaying]=useState<boolean|null>(null),[resetId,setResetId]=useState(0),[selected,setSelected]=useState('');
 const playing=manualPlaying??!reduced;
 const params=new URLSearchParams({queue:'open',limit:'100',sort:'due'});if(team)params.set('team',team);if(project)params.set('project',project);if(status)params.set('status',status);
 const query=params.toString();
 return <section className="workmap panel" aria-label={th?'ผังภาพรวมการทำงาน':'Work overview map'}>
  <header className="workmap-heading"><div><span className="eyebrow">SmartKPI NEXUS · {th?'สำนักงานเสมือน':'WORKSPACE'}</span><h2>{th?'สำนักงานของทีม':'Team workspace'}</h2></div><span className="count-pill">{th?'อัปเดตล่าสุด':'Last refreshed'} · {new Date(overview.checkedAt).toLocaleTimeString(th?'th-TH':'en-GB',{timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit'})} ICT</span></header>
  <div className="workmap-filters">
   <label className="form-field"><span>{th?'ทีม':'Team'}</span><select aria-label={th?'ทีมในผัง':'Map team'} value={team} onChange={event=>{setTeam(event.target.value);setProject('');}}><option value="">{th?'ทุกทีมที่เข้าถึงได้':'All accessible teams'}</option>{visibleTeams.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
   <label className="form-field"><span>{th?'โปรเจกต์':'Project'}</span><select aria-label={th?'โปรเจกต์ในผัง':'Map project'} value={project} onChange={event=>setProject(event.target.value)}><option value="">{th?'ทุกโปรเจกต์และงานประจำ':'All projects and routine work'}</option>{overview.projects.map(row=><option key={row.project.id} value={row.project.id}>{row.project.title}</option>)}</select></label>
   <label className="form-field"><span>{th?'สถานะ':'Status'}</span><select aria-label={th?'สถานะในผัง':'Map status'} value={status} onChange={event=>setStatus(event.target.value)}><option value="">{th?'งานที่ยังเปิดทั้งหมด':'All open work'}</option><option value="IN_PROGRESS">{th?'กำลังทำ':'In progress'}</option><option value="BLOCKED">{th?'ติดปัญหา':'Blocked'}</option><option value="IN_REVIEW">{th?'รอตรวจ':'In review'}</option><option value="NOT_STARTED">{th?'ยังไม่เริ่ม':'Not started'}</option></select></label>
  </div>
  <WorkMapTasks detailTaskId={detailTaskId} quality={quality} setQuality={setQuality} weekly={weekly} reduced={reduced} query={query} overview={overview} teams={teams} onOpenTask={onOpenTask} flat={flat} turn={turn} onFlat={setManualFlat} onTurn={setTurn} playing={playing} onPlaying={setManualPlaying} resetId={resetId} onReset={()=>{setTurn(0);setResetId(value=>value+1);}} selected={selected} onSelect={setSelected}
   teamId={team} includeAll={status?()=>setStatus(''):undefined}/>
 </section>;
}
interface MapProps extends Props{
 quality:Quality;setQuality:(q:Quality)=>void;reduced:boolean;query:string;flat:boolean;turn:number;
 onFlat:(flat:boolean)=>void;onTurn:(turn:number)=>void;playing:boolean;onPlaying:(playing:boolean)=>void;
 resetId:number;onReset:()=>void;selected:string;onSelect:(key:string)=>void;teamId:string;includeAll?:()=>void;
}
function WorkMapTasks({detailTaskId,quality,setQuality,weekly,reduced,query,overview,teams,onOpenTask,flat,turn,onFlat,onTurn,playing,onPlaying,resetId,onReset,selected,onSelect,teamId,includeAll}:MapProps){
 const {language,formatDate}=useI18n(),th=language==='th';
 // Keep the renderer inside the actor-scoped dashboard. A new page or refresh
 // invalidates the previous rows synchronously, without recreating WebGL.
 const read=useCallback((signal:AbortSignal)=>api<TaskQueryPage>('/api/tasks?'+query,{signal}),[query]);
 const {data,loading,error,retry}=useScopedRead(query,read,overview.checkedAt,'Tasks unavailable');
 const items=data?.items??[],total=data?.total??0;
 // The detail refresh replaces the original row. Return only after the
 // scoped drawer has closed and the current filter has finished reading.
 const board=useRef<HTMLDivElement>(null);
 const returnRow=useRef<{id:string;query:string;opened:boolean;previousDetailId?:string;agenda:boolean}|null>(null);
 useEffect(()=>{
  const row=returnRow.current;
  if(!row)return;
  // The previous drawer may still be refreshing when a new row opens.
  // Ignore its cached detail only until the requested task arrives.
  const previousPending=!row.opened&&detailTaskId===row.previousDetailId;
  if((!flat&&!row.agenda)||row.query!==query||error||(detailTaskId&&detailTaskId!==row.id&&!previousPending)){
   returnRow.current=null;
   return;
  }
  if(detailTaskId===row.id){row.opened=true;return;}
  if(!row.opened||loading)return;
  returnRow.current=null;
  if(document.activeElement!==document.body||document.querySelector('dialog[open]'))return;
  const id=CSS.escape(row.id);
  if(row.agenda)detail.current?.querySelector<HTMLButtonElement>(`button[data-agenda-task="${id}"]`)?.focus();
  else board.current?.querySelector<HTMLButtonElement>(`button[data-task-id="${id}"]`)?.focus();
 },[detailTaskId,flat,query,error,loading]);
 function openRow(id:string,agenda=false){
  returnRow.current={id,query,opened:false,previousDetailId:detailTaskId,agenda};
  onOpenTask(id);
 }
 const groups=useMemo(()=>groupWorkMap(overview,data?.items??[],teams),[overview,data,teams]);
 const workers=useMemo(()=>workplaceWorkers(groups,overview.members),[groups,overview.members]);
 const chosen=workers.find(worker=>worker.key===selected)??workers[0];
 const owner=(id:string)=>overview.members.find(row=>row.id===id)?.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope');
 const projectName=(name:string|null,kind:string)=>kind==='routine'?(th?'งานประจำ / ไม่ผูกโปรเจกต์':'Routine / no project'):name??(th?'ข้อมูลโปรเจกต์ไม่พร้อมใช้งาน':'Project details unavailable');
 const [expanded,setExpanded]=useState(false);
 const [room,setRoom]=useState<Room>('Team'),[walk,setWalk]=useState(false),[night,setNight]=useState(false);
 const [destination,setDestination]=useState<Room>('Team');
 const [visit,setVisit]=useState(0);
 // Keep only the local camera pose across quality changes and 2D fallback.
 const walkPose=useRef<WalkPose|null>(null);
 const stage=useRef<HTMLDivElement>(null),detail=useRef<HTMLElement>(null);
 const office=useOffice(overview,items,weekly.summary?.signals.overCapacityMembers,loading||error?'Team':room,th);
 // Revisiting a filter starts a new selection, even if its URL is identical.
 const scope=useMemo(()=>({query}),[query]);
 const [topic,setTopic]=useState<{scope:typeof scope;value:AgendaFilter}>();
 const filter=topic?.scope===scope?topic.value:'ALL';
 const agenda=useMemo(()=>room==='Review'&&data
  ?meetingAgenda(groups,overview.checkedAt,overview.query.weekStart,teamId):null,
  [room,data,groups,overview.checkedAt,overview.query.weekStart,teamId]);
 // A desk visit is tied to the authorized page and topic. An ordinary room
 // change, refresh or selection of another owner ends the round trip.
 const [connection,setConnection]=useState<{page:TaskQueryPage;filter:AgendaFilter;id:string;desk?:string}>();
 const current=connection&&connection.page===data&&connection.filter===filter
  &&(connection.desk?room==='Team'&&chosen?.key===connection.desk:room==='Review')?connection:null;
 if(connection&&!current)setConnection(undefined);
 const selectTopic=(value:AgendaFilter)=>{setConnection(undefined);setTopic({scope,value})};
 const topics=useMemo(()=>agenda?agendaChoices(agenda,filter,th):null,[agenda,filter,th]);
 const returnToTopics=useRef(false);
 useEffect(()=>{
  if(!returnToTopics.current||loading)return;
  returnToTopics.current=false;
  if(agenda&&!includeAll&&document.activeElement===document.body){
   detail.current?.querySelector<HTMLButtonElement>('[data-agenda-filter="ALL"]')?.focus();
  }
 },[agenda,includeAll,loading]);
 const focusDesk=(index:number)=>{
  const topic=topics?.[index],band=office.choices[index];
  if(topic)selectTopic(topic.key);
  else if(room==='KPI'&&band)office.selectBand(band.key);
  else return;
  const selector=topic?'[data-agenda-filter="'+topic.key+'"]':'[data-performance-filter="'+band.key+'"]';
  const button=detail.current?.querySelector<HTMLButtonElement>(selector);
  button?.focus({preventScroll:true});
  button?.scrollIntoView({block:'center',inline:'nearest'});
 };
 const returnToRoom=()=>{
  const target=stage.current?.querySelector('canvas')??detail.current?.closest('.workmap')?.querySelector<HTMLButtonElement>('[data-room="'+room+'"]');
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'center'});
 };
 const enter=(next:Room)=>{setDestination(next);setRoom(next);onTurn(0);setVisit(n=>n+1)};
 // The access check completes asynchronously. Focus the actual mounted
 // button, even if React schedules this transition after the next frame.
 const focusReturn=useCallback((button:HTMLButtonElement|null)=>{button?.focus()},[]);
 const visitOwner=()=>{
  if(!current)return;
  const worker=workers.find(w=>w.tasks.some(task=>task.id===current.id));
  if(!worker?.name)return;
  setConnection({...current,desk:worker.key});onSelect(worker.key);enter('Team');
 };
 const backToAgenda=()=>{
  if(!current?.desk)return;
  setConnection({...current,desk:undefined});enter('Review');
  requestAnimationFrame(()=>detail.current?.querySelector<HTMLButtonElement>('.agenda-connect[aria-expanded="true"]')?.focus());
 };
 const home=()=>{enter('Team');setWalk(false);onReset()};
 const toggleView=()=>{
  setExpanded(value=>!value);
  requestAnimationFrame(()=>stage.current?.closest('.workplace-layout')?.previousElementSibling?.scrollIntoView({block:'start'}));
 };
 const focusView=()=>stage.current?.querySelector('canvas')?.focus({preventScroll:true});
 const openFallback=()=>{
  setExpanded(false);onFlat(true);
  requestAnimationFrame(()=>{
   const panel=detail.current;
   if(!panel||document.activeElement!==document.body)return;
   const selected=panel.querySelector<HTMLButtonElement>(
    '[data-agenda-filter][aria-pressed="true"],[data-performance-filter][aria-pressed="true"]');
   (selected??panel).focus();
  });
 };
 const step=(dir:string)=>{const canvas=stage.current?.querySelector('canvas');canvas?.dispatchEvent(new CustomEvent('office-step',{detail:dir}));focusView()};
 // The desk sign summarizes only this team's visible tasks for this person.
 // The general team panel remains available below the focused work list.
 const blocked=current?.desk&&chosen?chosen.tasks.filter(task=>task.status==='BLOCKED').length:0;
 const deskDisplay=current?.desk&&chosen?{
  title:th?'โต๊ะผู้รับผิดชอบ':'Owner’s desk',
  stat:String(chosen.tasks.length),caption:th?'งานของคนนี้ในทีมที่โหลด':'Loaded tasks for this owner and team',
  secondary:String(blocked),basis:th?'ติดปัญหา':'Blocked',alert:blocked>0
 }:null;
 const panel=<OfficePanel room={room} office={office} overview={overview} onOpenTask={onOpenTask} onReturn={returnToRoom}/>;
 if(error)return <div className="error-banner" role="alert"><span>{th?'ยังอ่านงานไม่ได้ กรุณาลองอีกครั้ง':'Work is unavailable. Please try again.'}</span><button type="button" className="button secondary" onClick={retry}>{th?'ลองอีกครั้ง':'Retry'}</button></div>;
 return <>
  {loading&&<p className="workmap-message" role="status">{th?'กำลังอ่านงานตามสิทธิ์…':'Loading accessible work…'}</p>}
  <div inert={loading} style={{visibility:loading?'hidden':undefined}}>
  <div className="workmap-tools"><span role="status">{th?'แสดง':'Showing'} {items.length} / {total} {th?'งาน':'tasks'}</span><div className="workmap-view-controls" role="group" aria-label={th?'รูปแบบผัง':'Map view'}>
   <button type="button" className="button secondary" aria-pressed={!flat} onClick={()=>onFlat(false)}><Layers3 size={16}/>3D</button>
   <button type="button" className="button secondary" aria-pressed={flat} onClick={()=>{setExpanded(false);onFlat(true)}}><List size={16}/>{th?'รายการ 2D':'2D list'}</button>
   {!flat&&<><button type="button" className="button secondary" onClick={()=>onPlaying(!playing)}>{playing?<Pause size={16}/>:<Play size={16}/ >}{playing?(th?'หยุดภาพเคลื่อนไหว':'Pause animation'):(th?'เล่นภาพเคลื่อนไหว':'Play animation')}</button><button type="button" className="icon-button" aria-label={th?'หมุนผังซ้าย':'Rotate map left'} disabled={turn<=-12} onClick={()=>onTurn(Math.max(-12,turn-4))}><RotateCcw size={18}/></button><button type="button" className="icon-button" aria-label={th?'หมุนผังขวา':'Rotate map right'} disabled={turn>=12} onClick={()=>onTurn(Math.min(12,turn+4))}><RotateCw size={18}/></button><button type="button" className="button secondary" onClick={()=>{enter(room);setWalk(false);onReset()}}>{th?'ตั้งมุมมองใหม่':'Reset view'}</button></>}
  </div></div>
  {items.length<total&&<p className="workmap-message">{th?'ผังแสดงไม่เกิน 100 งานต่อครั้ง ปรับตัวกรองหรือเปิดรายการทั้งหมดเพื่อดูงานที่เหลือ':'The map shows up to 100 tasks at a time. Refine the filters or open the full list for the rest.'} <Link className="text-link" href={'/tasks?'+query}>{th?'เปิดรายการทั้งหมด':'Open full list'}<ArrowUpRight size={14}/></Link></p>}
  <nav className="office-zones" aria-label={th?'ไปยังห้อง':'Go to room'}>{rooms.map(id=>{
   const Icon=roomIcons[id];return <button type="button" data-room={id} aria-pressed={room===id} key={id} onClick={()=>enter(id)}><Icon size={17}/>{roomTitles[id][th?1:0]}</button>;
  })}</nav>
  <div className={'workplace-layout'+(!flat&&expanded?' office-expanded':'')} onKeyDown={e=>{if(expanded&&e.key==='Escape')toggleView()}}>
   <div className="office-main">
   {flat?<div className="office-list">
    <div className="workmap-legend" aria-label={th?'คำอธิบายสถานะ':'Status legend'}>{(['IN_PROGRESS','BLOCKED','IN_REVIEW','NOT_STARTED'] as const).map(status=><StatusBadge key={status} status={status}/>)}</div>
    {!groups.length?<Empty title={th?'ไม่มีงานตรงกับตัวกรองนี้':'No work matches these filters'} description={th?'ลองเปลี่ยนทีม โปรเจกต์ หรือสถานะ':'Change the team, project or status.'}/>:<div className="workmap-scene workmap-flat" tabIndex={0} role="region" aria-label={th?'ผังทีม โปรเจกต์ และงาน':'Team, project and task map'}>
   <div ref={board} className="workmap-board" style={{transform:'none'}}>{groups.map(team=><section className="workmap-team" key={team.id}>
    <header><span className="eyebrow">{th?'ทีม':'TEAM'}</span><h3>{team.name}</h3><span>{team.projects.reduce((n,row)=>n+row.tasks.length,0)} {th?'งานในหน้านี้':'tasks on this page'}</span></header>
    <div className="workmap-projects">{team.projects.map(project=><section className="workmap-project" key={project.id}>
     <h4>{projectName(project.name,project.kind)}</h4><div className="workmap-task-list">{project.tasks.map(task=><button type="button" className={'workmap-task workmap-status-'+task.status.toLowerCase()} key={task.id} data-task-id={task.id} onClick={()=>openRow(task.id)}>
      <strong>{task.title}</strong><StatusBadge status={task.status}/><span>{owner(task.ownerId)}</span><small>{formatDate(task.dueDate)}</small>
     </button>)}</div>
    </section>)}</div>
   </section>)}</div>
    </div>}</div>:<>
    <div className="office-tools">
     <button type="button" onClick={home} aria-label={th?'กลับห้องทีม':'Home'}><House size={17}/></button>
     <button type="button" aria-pressed={!walk} onClick={()=>{enter(room);setWalk(false);focusView()}}><Orbit size={16}/>{th?'หมุนดู':'Orbit'}</button>
     <button type="button" aria-pressed={walk} onClick={()=>{enter(room);setWalk(true);focusView()}}><Footprints size={16}/>{th?'เดิน':'Walk'}</button>
     <button type="button" aria-pressed={night} onClick={()=>setNight(!night)}>{night?<Sun size={16}/>:<Moon size={16}/>}{night?(th?'กลางวัน':'Day'):(th?'กลางคืน':'Night')}</button>
     <button type="button" aria-pressed={expanded} onClick={toggleView}>{expanded?<Minimize2 size={16}/>:<Maximize2 size={16}/>}{expanded?(th?'ย่อมุมมอง':'Compact'):(th?'ขยายมุมมอง':'Expand')}</button>
     <label>{th?'คุณภาพ':'Quality'} <select value={quality} onChange={e=>setQuality(e.target.value as Quality)}>{(['Auto','Ultra','High','Medium','Low'] as Quality[]).map((value,i)=><option key={value} value={value}>{th?['อัตโนมัติ','สูงสุด','สูง','ปานกลาง','ต่ำ'][i]:value}</option>)}</select></label>
    </div>
    <div className="workplace-stage" ref={stage}>
     <WorkplaceScene worker={chosen} onSelect={()=>{enter('Team');requestAnimationFrame(()=>detail.current?.focus())}} playing={playing} turn={turn} resetId={resetId+visit} onFallback={openFallback} th={th}
      displays={deskDisplay?{...office.displays,Team:deskDisplay}:office.displays} destination={destination} walkPose={walkPose} onApproach={setRoom} room={room} onRoom={enter} walk={walk} reduced={reduced} night={night} quality={quality}
      desk={topics?{room:'Review',choices:topics,onChoose:focusDesk}
       :room==='KPI'?{room:'KPI',choices:office.choices,note:office.deskNote,onChoose:focusDesk}:undefined}/>
     {agenda&&<button type="button" className="agenda-launch" onClick={()=>focusDesk(0)}>
      <ClipboardList size={16} aria-hidden="true"/>{th?'เปิดวาระประชุม':'Open meeting agenda'}<b aria-hidden="true">{agenda.total}</b>
     </button>}
     {room==='KPI'&&office.performance.length>0&&<button type="button" className="agenda-launch" onClick={()=>focusDesk(0)}>
      <ChartNoAxesCombined size={16} aria-hidden="true"/>{th?'ดูผล KPI':'View KPI results'}<b aria-hidden="true">{office.performance.length}</b>
     </button>}
    </div>
    <div className="office-navigation">
     <div className="office-plan" role="group" aria-label={th?'แผนผังสำนักงาน':'Floor plan'}>
      {rooms.map(id=>{const Icon=roomIcons[id];return <button type="button" key={id} aria-label={(th?'ไปที่ ':'Go to ')+roomTitles[id][th?1:0]} title={roomTitles[id][th?1:0]} aria-pressed={room===id} onClick={()=>enter(id)}><Icon size={16}/></button>})}
     </div>
     {walk&&<div className="office-pad">{['left','forward','back','right'].map((d,i)=><button type="button" key={d} aria-label={(th?['หันซ้าย','เดินหน้า','ถอยหลัง','หันขวา']:['Turn left','Step forward','Step back','Turn right'])[i]} onClick={()=>step(d)}>{['↶','↑','↓','↷'][i]}</button>)}</div>}
     <p className="office-hint">{agenda
      ?(th?'แตะหัวข้อบนโต๊ะเพื่อดูงานที่โหลดตามตัวกรอง ป้ายผนังแสดงยอดภาพรวมตามสิทธิ์':'Choose a topic on the table to see filtered tasks. The wall shows your overall totals.')
      :room==='KPI'&&office.performance.length?(th?'แตะจอบนโต๊ะเพื่อกรอง KPI ที่ประกาศแล้ว แตะซ้ำเพื่อดูทั้งหมด':'Choose a group on the desk to filter published KPIs. Select it again to see all results.')
      :walk?(th?'ลากเพื่อมองรอบตัว ใช้ WASD ปุ่มลูกศร หรือปุ่มเดินบนจอ':'Drag to look around. Use WASD, arrow keys or the walk buttons.'):(th?'ลากเพื่อหมุน บีบเพื่อซูม หรือเลือกห้องจากแผนผัง':'Drag to orbit, pinch or scroll to zoom, or select a room on the floor plan.')}</p>
    </div>
   </>}
   </div>
   <aside className="workplace-inspector" tabIndex={-1} ref={detail} aria-label={th?'รายละเอียดห้องและงาน':'Room and work details'} key={room}>
    {agenda&&topics&&<MeetingAgendaView agenda={agenda} choices={topics} filter={filter} onFilter={selectTopic} onReturn={returnToRoom}
     selected={current?.id??null} onExpand={id=>setConnection(id&&data?{page:data,filter,id}:undefined)} onVisit={visitOwner}
     loaded={items.length} total={total} weekStart={overview.query.weekStart} workers={workers} teamId={teamId} weekly={weekly}
     includeAll={includeAll?()=>{returnToTopics.current=true;includeAll()}:undefined} onOpenTask={id=>openRow(id,true)}/>}
    {current?.desk&&<button type="button" className="return-agenda" ref={focusReturn} onClick={backToAgenda}>
     <ArrowLeft size={17} aria-hidden="true"/>{th?'กลับไปยังงานในวาระ':'Back to agenda task'}
    </button>}
    {!current?.desk&&panel}
    {(!flat||current?.desk)&&room==='Team'&&(chosen?<div className="office-member">
    <span className="workplace-avatar" aria-hidden="true">{(chosen?.name??'?').slice(0,1)}</span><h3>{chosen?.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope')}</h3><p className="muted">{chosen?.teamName}</p>
    {deskDisplay?<p className="desk-summary" role="status">{deskDisplay.caption} · {deskDisplay.stat} · {deskDisplay.basis} {deskDisplay.secondary}</p>:<StatusBadge status={chosen.status}/>}<h4>{th?'งานที่โหลดในหน้านี้':'Work loaded on this page'}</h4>
    <div className="workplace-assigned">{chosen?.tasks.map(task=><button type="button" className="workmap-task" key={task.id} aria-current={current?.id===task.id?true:undefined} onClick={()=>onOpenTask(task.id)}>{current?.id===task.id&&<small>{th?'จากวาระประชุม':'From meeting agenda'}</small>}<strong>{task.title}</strong><small>{chosen.projects.find(project=>project.id===(task.projectId||'__routine__'))?.name??(task.projectId?(th?'ไม่มีชื่อโปรเจกต์ในขอบเขตนี้':'Project name unavailable in this scope'):(th?'งานประจำ':'Routine work'))}</small><StatusBadge status={task.status}/><small>{formatDate(task.dueDate)}</small><span>{th?'เปิดรายละเอียดงาน':'Open task details'}<ArrowUpRight size={14}/></span></button>)}</div>
    </div>:<p>{th?'ไม่มีงานตรงกับตัวกรองนี้':'No work matches these filters'}</p>)}
    {current?.desk&&panel}
   </aside>
   {!flat&&workers.length>0&&<>
   <div className="workplace-members" role="group" aria-label={th?'เลือกสมาชิก':'Select a member'}>{workers.map(worker=><button type="button" className="workplace-member" aria-pressed={chosen?.key===worker.key} key={worker.key} onClick={()=>{onSelect(worker.key);enter('Team')}}><span aria-hidden="true">{(worker.name??'?').slice(0,1)}</span>{worker.name??(th?'ไม่มีชื่อในขอบเขตนี้':'Name unavailable in this scope')}<small>{worker.tasks.length} {th?'งาน':'tasks'}</small></button>)}</div>
   </>}
  </div>
  <p className="workmap-footnote">{th?'ฉากจำลองแสดงผู้รับผิดชอบที่เลือกเท่านั้น ตัวละครและการเคลื่อนไหวไม่บอกตำแหน่ง การเข้างาน หรือประสิทธิภาพของบุคคล':'The scene illustrates the selected assignee. Animation does not indicate attendance, location or productivity.'}</p>
  </div>
 </>;
}
