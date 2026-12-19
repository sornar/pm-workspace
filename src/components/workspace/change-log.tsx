'use client';
import {useDeferredValue,useEffect,useMemo,useState} from 'react';
import Link from 'next/link';
import {Bug,ExternalLink,GitCommitHorizontal,History,Pencil,Search,ShieldCheck,Sparkles,TrendingUp} from 'lucide-react';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {ReleaseCategory,ReleaseCenterView,ReleaseEntry} from '@/domain/release-center';
import {categories,ChangeEditor,labels} from './change-log-editor';
import {Empty,type ViewProps} from './shared';
export {WhatsNew,useNewRelease} from './change-log-announcement';

const icons={FEATURE:Sparkles,IMPROVEMENT:TrendingUp,FIX:Bug,SECURITY:ShieldCheck};
const stateLabels={
 PRODUCTION_VERIFIED:{th:'ยืนยันการเผยแพร่แล้ว',en:'Verified release'},
 ROLLED_BACK:{th:'ย้อนกลับแล้ว',en:'Rolled back'},
 UNVERIFIED:{th:'รอยืนยันการเผยแพร่',en:'Awaiting verification'},
 HISTORY:{th:'รุ่นก่อนหน้า',en:'Earlier release'}
};
function Tag({type}:{type:ReleaseCategory}){
 const {language}=useI18n();
 const Icon=icons[type];
 return <span className={'change-tag change-tag-'+type.toLowerCase()}><Icon size={14} aria-hidden="true"/>{labels[type][language]}</span>;
}

function IssueLinks({entry}:{entry:ReleaseEntry}){
 const {language}=useI18n(),th=language==='th';
 if(!entry.fixed.length)return null;
 const lost=new Set(entry.lost.map(issue=>issue.id));
 return <div className="change-fixes">
  <h3>{th?'ปัญหาที่ได้รับการแก้ไขในรุ่นนี้':'Issues fixed in this release'}</h3>
  {entry.fixed.map(issue=><div key={issue.id}>
   <Link prefetch={false} href={'/issues?issue='+encodeURIComponent(issue.id)}>{issue.id} · {issue.title}</Link>
   {lost.has(issue.id)&&<span className="change-warning">{th?'การแก้ไขถูกย้อนกลับ':'Fix rolled back'}</span>}
  </div>)}
 </div>;
}
function ReleaseCard({entry,view,mutate,busy,editing,onEdit,onSave}:Pick<ViewProps,'mutate'|'busy'>&{
 entry:ReleaseEntry;view:ReleaseCenterView;editing:boolean;onEdit:(open:boolean)=>void;onSave:()=>void;
}){
 const {formatDate,formatTime,language}=useI18n(),th=language==='th';
 const status=stateLabels[entry.status][language];
 return <article className="change-item" id={'release-'+entry.version}>
  <header>
   <h2>v{entry.version}</h2>
   <span className={entry.status==='ROLLED_BACK'?'change-warning':'change-date'}>{status}</span>
   {entry.date&&<time dateTime={entry.date}>{entry.date.includes('T')?formatTime(entry.date):formatDate(entry.date)}</time>}
  </header>
  <section className="panel change-content" aria-label={'v'+entry.version}>
   <div className="change-row">
    <Tag type={entry.category}/>
    {entry.commit&&<span className="change-commit" title={entry.commit}><GitCommitHorizontal size={16} aria-hidden="true"/>{entry.commit.slice(0,7)}</span>}
    {view.scopes.length>0&&<button type="button" aria-expanded={editing} disabled={busy}
     className="button secondary small-button change-edit" onClick={()=>onEdit(!editing)}>
     <Pencil size={13} aria-hidden="true"/>{th?'แก้ไขคำอธิบาย':'Edit notes'}
    </button>}
   </div>
   {entry.rollbackAt&&<p className="change-warning">{status} · <time dateTime={entry.rollbackAt}>{formatTime(entry.rollbackAt)}</time></p>}
   <ul>{entry[language].map(item=><li key={item}>{item}</li>)}</ul>
   <IssueLinks entry={entry}/>
   {entry.notes.map(note=>{
    const copy=note[language];
    return <div className="change-note" key={note.teamId}>
     <div className="change-row">
      <Tag type={note.category}/>
      <span className="change-date">{note.teamId?(view.scopes.find(team=>team.id===note.teamId)?.name||note.teamId):(th?'ทุกคนในพื้นที่ทำงาน':'Entire workspace')}</span>
     </div>
     <h3>{copy.title}</h3>
     {copy.highlight&&<strong>{copy.highlight}</strong>}
     <p>{copy.description}</p>
     {note.image&&<a href={note.image} target="_blank" rel="noopener noreferrer">{th?'เปิดรูปภาพในแท็บใหม่':'Open image in a new tab'} <ExternalLink size={13} aria-hidden="true"/></a>}
     {note.issueIds.length>0&&<div className="change-row">{th?'ปัญหาที่เกี่ยวข้อง':'Related issues'} {note.issueIds.map(id=>
      <Link prefetch={false} key={id} href={'/issues?issue='+encodeURIComponent(id)}>{id}</Link>)}
     </div>}
    </div>;
   })}
   {editing&&view.scopes.length>0&&<ChangeEditor view={view} entry={entry} mutate={mutate} busy={busy} onClose={()=>onEdit(false)} onSave={onSave}/>}
  </section>
 </article>;
}
function matches(entry:ReleaseEntry,category:ReleaseCategory|'',query:string){
 if(category&&category!==entry.category&&!entry.notes.some(n=>n.category===category))return false;
 if(!query)return true;
 return [entry.version,entry.date,entry.commit,...entry.th,...entry.en,
  ...entry.notes.flatMap(n=>[...Object.values(n.th),...Object.values(n.en),...n.issueIds]),
  ...entry.fixed.flatMap(i=>[i.id,i.title])].some(value=>value?.toLowerCase().includes(query));
}
export function ChangeLog(props:ViewProps){
 // Reset scoped data synchronously if an account changes without a page reload.
 return <Timeline key={JSON.stringify([props.session.workspaceId??props.session.mode,props.session.actor.id])} {...props}/>;
}
function Timeline({mutate,busy,data}:ViewProps){
 const {language,tr}=useI18n(),th=language==='th';
 const [view,setView]=useState<ReleaseCenterView|null>(null),[failed,setFailed]=useState(false);
 const [query,setQuery]=useState(''),[category,setCategory]=useState<ReleaseCategory|''>('');
 const [revision,setRevision]=useState(0),[editing,setEditing]=useState('');
 const search=useDeferredValue(query.trim().toLowerCase());
 const entries=useMemo(()=>view?.releases.filter(entry=>matches(entry,category,search))??[],[view,category,search]);
 useEffect(()=>{
  const abort=new AbortController();
  setFailed(false);
  setView(null);
  void api<ReleaseCenterView>('/api/changelog',{signal:abort.signal}).then(result=>{
   if(!abort.signal.aborted)setView(result);
  }).catch(()=>{if(!abort.signal.aborted)setFailed(true);});
  return ()=>abort.abort();
 },[revision,data]);
 function refresh(){
  setEditing('');
  setRevision(previous=>previous+1);
 }
 const searchLabel=th?'ค้นหาการเปลี่ยนแปลง':'Search changes';
 return <section className="change-log">
  <div className="page-heading"><div>
   <p>{th?'ดูสิ่งที่เปลี่ยนไปในแต่ละรุ่นและปัญหาที่คุณมีสิทธิ์เข้าถึง':'Explore each release and the linked issues you can access.'}</p>
  </div></div>
  <div className="change-tools">
   <label className="change-search"><Search aria-hidden="true" size={17}/>
    <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={e=>setQuery(e.target.value)}/>
   </label>
   <div role="group" className="change-options" aria-label={th?'ประเภทการเปลี่ยนแปลง':'Change type'}>
    <button aria-pressed={!category} onClick={()=>setCategory('')}>{th?'ทั้งหมด':'All'}</button>
    {categories.map(type=><button key={type} aria-pressed={category===type} onClick={()=>setCategory(type)}>{labels[type][language]}</button>)}
   </div>
  </div>
  {failed?<Empty title={th?'โหลดประวัติไม่ได้':'Could not load releases'} action={<button className="button secondary" onClick={refresh}>{th?'ลองใหม่':'Retry'}</button>}/>:
   !view?<p role="status">{th?'กำลังโหลดประวัติ…':'Loading releases…'}</p>:
   !entries.length?<Empty title={th?'ไม่พบรุ่นที่ตรงกับตัวกรอง':'No matching releases'} action={<button className="button secondary" onClick={()=>{setQuery('');setCategory('');}}>{th?'ล้างตัวกรอง':'Clear filters'}</button>}/>:
   <>
    <div className="change-summary"><History aria-hidden="true" size={15}/><span role="status">{entries.length} {th?'รุ่น':entries.length===1?'release':'releases'}</span></div>
    <div className="change-timeline">{entries.map(entry=>
     <ReleaseCard key={entry.version} view={view} entry={entry} mutate={mutate} busy={busy} editing={editing===entry.version}
      onEdit={open=>setEditing(open?entry.version:'')} onSave={refresh}/>)}</div>
    <p className="change-date">{tr('หมายเหตุรุ่นเก่าอธิบายความสามารถ ณ เวลาที่เผยแพร่ ปัจจุบัน Production จัดเก็บข้อมูลบน Supabase PostgreSQL')}</p>
   </>}
 </section>;
}
