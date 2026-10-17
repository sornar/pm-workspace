'use client';
import {DataTransfer} from './data-transfer';
import {useI18n} from '@/lib/i18n/provider';
import {useState,type FormEvent} from 'react';
import {Layers3,Plus,Pencil,Save} from 'lucide-react';
import type {TeamDefinition,WorkstreamDefinition} from '@/domain/model';
import {Dialog} from '@/components/ui/dialog';
import {Field,type ViewProps} from './shared';

export function WorkstreamSettings(props:ViewProps){
 const {data,session,busy,mutate}=props;
 const {tr,language}=useI18n();
 const [editing,setEditing]=useState<WorkstreamDefinition|'new'|null>(null);
 const [error,setError]=useState('');
 const access=data.access,enforced=access?.mode==='ENFORCED',workspaceAdmin=access?access.workspaceAdmin:session.actor.role==='PM',manageable=new Set(access?.manageableTeamIds??[]);
 const visibleTeams=enforced&&!workspaceAdmin?data.teams.filter(team=>manageable.has(team.id)):data.teams,visibleTeamIds=new Set(visibleTeams.map(team=>team.id));
 const visibleWorkstreams=data.workstreams.filter(workstream=>visibleTeamIds.has(workstream.teamId)),canManageTeam=(teamId:string)=>workspaceAdmin||Boolean(enforced&&manageable.has(teamId)),canAdmin=workspaceAdmin||Boolean(enforced&&manageable.size);
 async function toggle(w:WorkstreamDefinition){setError('');try{await mutate({type:'SET_WORKSTREAM_ACTIVE',id:w.id,version:w.version,active:w.active===false});}catch(e){setError(e instanceof Error?e.message:tr('บันทึกกลุ่มงานไม่สำเร็จ'));}}

 return <section className="panel" id="workspace-workstreams" aria-label={tr("กลุ่มงาน")}><DataTransfer {...props} kind="workstreams" rows={visibleWorkstreams}/>
  <div className="panel-heading"><div><h2><Layers3 size={19}/>{tr(" กลุ่มงาน ")}<span className="count-pill">{visibleWorkstreams.length}</span></h2><p>{language==='th'?'จัดกลุ่มงานภายใต้ทีมเดียวกันสำหรับ Task และ KPI':'Organize Workstreams under Teams for both Tasks and KPIs'}</p></div>
   {canAdmin&&<button className="button primary" disabled={busy||!visibleTeams.some(t=>t.active&&canManageTeam(t.id))} onClick={()=>setEditing('new')}><Plus size={16}/>{tr("สร้างกลุ่มงาน")}</button>}
  </div>
  {error&&<div className="error-banner" role="alert">{tr(error)}</div>}
  <p className="panel-footnote">{language==='th'?'Workstream ต้องอยู่ภายใต้ Team เดียวตลอดอายุข้อมูล การปิดใช้งานจะไม่ย้ายหรือลบงานเดิม':'A Workstream keeps one parent Team for its lifetime. Deactivation does not move or delete existing work.'}</p>
  <div className="workstream-settings-list">{visibleTeams.map(team=>{
   const workstreams=visibleWorkstreams.filter(w=>w.teamId===team.id);
   return <div key={team.id} className="workstream-team-group"><div className="panel-heading"><div><h3>{team.name}</h3><p>{workstreams.length} {language==='th'?'Workstream':'Workstreams'}</p></div><span className="count-pill">{team.active?(language==='th'?'Team เปิดใช้งาน':'Active Team'):(language==='th'?'Team ปิดใช้งาน':'Inactive Team')}</span></div>
    {workstreams.length?workstreams.map(w=><div className="workstream-settings-row" key={w.id}>
     <div className="workstream-settings-info"><h3>{w.name}</h3><p className="preserve-text">{w.description||tr("ยังไม่มีคำอธิบาย")}</p><small>{data.tasks.filter(t=>t.workstream===w.id).length}{tr(" งานทั้งหมด")}</small></div>
     <span className="count-pill">{tr(w.active===false?'ปิดใช้งาน':'เปิดใช้งาน')}</span>
     {canManageTeam(w.teamId)&&<div className="workstream-actions"><button className="button secondary small-button" aria-label={tr("แก้ไขกลุ่มงาน {0}",{"0":w.name})} disabled={busy} onClick={()=>setEditing(w)}><Pencil size={14}/>{tr("แก้ไข")}</button><button className="button secondary small-button" aria-label={`${tr(w.active===false?'เปิดใช้งานกลุ่มงาน':'ปิดใช้งานกลุ่มงาน')} ${w.name}`} disabled={busy} onClick={()=>void toggle(w)}>{tr(w.active===false?'เปิดใช้งานอีกครั้ง':'ปิดใช้งานกลุ่มงาน')}</button></div>}
    </div>):<p className="panel-footnote">{language==='th'?'ยังไม่มี Workstream ใน Team นี้':'No Workstreams in this Team yet.'}</p>}
   </div>;
  })}</div>
  <p className="panel-footnote">{canAdmin?(language==='th'?'เปลี่ยนชื่อ Workstream ได้ แต่ย้ายข้าม Team ไม่ได้':'A Workstream can be renamed but cannot be moved to another Team.'):(language==='th'?'คุณดูได้เฉพาะ Workstream ที่มีสิทธิ์':'You can view only the Workstreams in your permitted scope.')}</p>
  {editing&&<WorkstreamEditor key={editing==='new'?'new':editing.id} initial={editing==='new'?undefined:editing} latest={editing==='new'?undefined:data.workstreams.find(w=>w.id===editing.id)} teams={visibleTeams} busy={busy} mutate={mutate} onClose={()=>setEditing(null)}/>}
 </section>;
}
function WorkstreamEditor({initial,latest,teams,busy,mutate,onClose}:{initial?:WorkstreamDefinition;latest?:WorkstreamDefinition;teams:TeamDefinition[];busy:boolean;mutate:ViewProps['mutate'];onClose:()=>void}){
 const {tr,language}=useI18n();
 const activeTeams=teams.filter(t=>t.active||t.id===initial?.teamId);
 const [teamId,setTeamId]=useState(initial?.teamId??activeTeams[0]?.id??''),[name,setName]=useState(initial?.name??''),[description,setDescription]=useState(initial?.description??''),[version,setVersion]=useState(initial?.version??0),[error,setError]=useState('');
 const stale=!!initial&&latest?.version!==version;
 async function submit(e:FormEvent){
  e.preventDefault();setError('');
  if(stale){setError(tr("ข้อมูลเปลี่ยนแล้ว กรุณาโหลดข้อมูลล่าสุดก่อนบันทึก"));return;}
  try{const result=await mutate(initial?{type:'UPDATE_WORKSTREAM',id:initial.id,version,name,description}:{type:'CREATE_WORKSTREAM',teamId,name,description});if(result)onClose();}
  catch(e){setError(e instanceof Error?e.message:tr("บันทึกกลุ่มงานไม่สำเร็จ"));}
 }
 function reload(){if(latest){setTeamId(latest.teamId);setName(latest.name);setDescription(latest.description);setVersion(latest.version);setError('');}}
 return <Dialog title={initial?tr("แก้ไขกลุ่มงาน"):tr("สร้างกลุ่มงานใหม่")} onClose={onClose}><form className="dialog-body" onSubmit={submit}>
  {error&&<div className="error-banner" role="alert">{tr(error)}</div>}
  {stale&&<div className="warning-banner">{tr("กลุ่มงานนี้มีการแก้ไขแล้ว ")}<button type="button" className="button secondary small-button" disabled={busy} onClick={reload}>{tr("โหลดข้อมูลล่าสุด")}</button></div>}
  <fieldset className="form-grid" disabled={busy||stale}>
   <Field label={language==='th'?'ทีม *':'Team *'} hint={initial?(language==='th'?'Team ของ Workstream เปลี่ยนไม่ได้หลังสร้าง':'The parent Team is immutable after creation.'):undefined}><select required disabled={!!initial} value={teamId} onChange={e=>setTeamId(e.target.value)}>{activeTeams.map(team=><option key={team.id} value={team.id}>{team.name}{team.active?'':language==='th'?' (ปิดใช้งาน)':' (inactive)'}</option>)}</select></Field>
   <Field label={tr("ชื่อกลุ่มงาน *")}><input autoFocus={!initial} required maxLength={100} value={name} onChange={e=>setName(e.target.value)} placeholder={tr("เช่น Customer Service")}/></Field>
   <Field label={tr("คำอธิบาย")}><textarea rows={3} maxLength={1000} value={description} onChange={e=>setDescription(e.target.value)} placeholder={tr("ขอบเขตหรือความรับผิดชอบของกลุ่มงาน")}/></Field>
  </fieldset>
  <footer className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>{language==='th'?'ยกเลิก':tr('ยกเลิกการแก้ไข')}</button><button className="button primary" disabled={busy||stale||!teamId||!name.trim()}><Save size={16}/>{tr("บันทึกกลุ่มงาน")}</button></footer>
 </form></Dialog>;
}
