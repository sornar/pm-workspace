'use client';
import {useMemo,useState} from 'react';
import {ShieldCheck,UsersRound,FolderKanban} from 'lucide-react';
import {useI18n} from '@/lib/i18n/provider';
import type {TeamRole} from '@/domain/access';
import type {ViewProps} from './shared';

const sorted=(values:string[])=>[...new Set(values)].sort();

export function AccessAdmin({data,busy,mutate}:ViewProps){
 const {language}=useI18n();
 const access=data.access,[error,setError]=useState('');
 const clean=!!access?.preflight&&!access.preflight.unresolvedMembers.length&&!access.preflight.unscopedProjects.length&&!access.preflight.invalidProjectTasks.length&&access.preflight.lastAdminSafe;
 const teams=useMemo(()=>data.teams.filter(team=>access?.manageableTeamIds.includes(team.id)),[data.teams,access?.manageableTeamIds]);
 if(!access||(!access.workspaceAdmin&&!access.manageableTeamIds.length))return null;
 const view=access;
 const hiddenWorkspaceAdmins=new Set(view.mode==='ENFORCED'?(view.workspaceAdminMemberIds??[]):[]);
 const editableMembers=data.members.filter(member=>member.active&&!hiddenWorkspaceAdmins.has(member.id));
 const label=language==='th'?'การควบคุมสิทธิ์':'Access control';
 async function setMembership(memberId:string,teamId:string,value:TeamRole|'INACTIVE'){
  const existing=view.memberships.find(row=>row.memberId===memberId&&row.teamId===teamId);
  const role:TeamRole=value==='INACTIVE'?(existing?.role??'TEAM_MEMBER'):value;
  try{await mutate({type:'SET_MEMBER_TEAM_ROLE',memberId,teamId,expectedVersion:existing?.version??null,role,active:value!=='INACTIVE'});setError('');}
  catch(e){setError(e instanceof Error?e.message:'Could not update Team access.');}
 }
 async function toggleProject(projectId:string,teamId:string,checked:boolean){
  const current=sorted(view.projectTeams.filter(row=>row.projectId===projectId).map(row=>row.teamId));
  const next=sorted(checked?[...current,teamId]:current.filter(id=>id!==teamId));
  try{await mutate({type:'SET_PROJECT_TEAMS',projectId,expectedTeamIds:current,teamIds:next});setError('');}
  catch(e){setError(e instanceof Error?e.message:'Could not update Project Team scope.');}
 }
 async function enforce(){
  try{await mutate({type:'SET_ACCESS_CUTOVER_MODE',version:view.version,mode:'ENFORCED'});setError('');}
  catch(e){setError(e instanceof Error?e.message:'Could not enforce scoped access.');}
 }
 return <section className="panel access-admin" data-testid="access-admin" aria-label={label}>
  <div className="panel-heading"><div><h2><ShieldCheck size={19}/>{language==='th'?' การควบคุมสิทธิ์':' Access control'}</h2><p>{language==='th'?'ตรวจ Team membership, Project scope และความพร้อมก่อนเปิดใช้สิทธิ์แบบ 2.0':'Review Team membership, Project scope, and cutover readiness before 2.0 enforcement.'}</p></div><span className={`count-pill access-mode ${access.mode==='ENFORCED'?'enforced':''}`} data-testid="access-mode">{access.mode}</span></div>
  {error&&<div className="error-banner" role="alert">{error}</div>}
  {access.workspaceAdmin&&access.preflight&&<div className={clean?'info-banner':'warning-banner'} data-testid="access-preflight-status"><strong>{clean?(language==='th'?'พร้อมเปิดใช้สิทธิ์ตามทีม':'Ready to enforce'):(language==='th'?'ยังมีรายการที่ต้องแก้ก่อนเปิดใช้':'Resolve scope gaps before enforcement')}</strong>{!clean&&<ul><li>{language==='th'?'สมาชิกที่ยังไม่มีขอบเขตทีม':'Members without Team scope'}: {access.preflight.unresolvedMembers.length}</li><li>{language==='th'?'โปรเจกต์ที่ยังไม่มี Team scope':'Projects without Team scope'}: {access.preflight.unscopedProjects.length}</li><li>{language==='th'?'งานที่ไม่ตรง Project Team':'Project Tasks outside Team scope'}: {access.preflight.invalidProjectTasks.length}</li></ul>}</div>}
  {access.workspaceAdmin&&access.mode==='COMPATIBILITY'&&<div className="access-cutover-actions"><button className="button primary" disabled={busy||!clean} onClick={()=>void enforce()}><ShieldCheck size={16}/>{language==='th'?'บังคับใช้สิทธิ์ตามทีม':'Enforce scoped access'}</button><small>{language==='th'?'การเปิดใช้จะทำให้ Team scope เป็นสิทธิ์จริงทันที และระบบจะปฏิเสธหาก preflight ยังไม่ผ่าน':'Enforcement makes Team scope authoritative immediately and is rejected until preflight is clean.'}</small></div>}
  <div className="access-team-grid">{teams.map(team=><section className="access-team-card" key={team.id} data-testid={`access-team-${team.id}`} aria-label={`${label}: ${team.name}`}><div className="access-card-heading"><h3><UsersRound size={17}/>{team.name}</h3><span className="count-pill">{access.memberships.filter(row=>row.teamId===team.id&&row.active&&!hiddenWorkspaceAdmins.has(row.memberId)).length}</span></div><div className="access-membership-list">{editableMembers.map(member=>{const row=access.memberships.find(item=>item.memberId===member.id&&item.teamId===team.id);const value=row?.active?row.role:'INACTIVE';return <label className="access-member-row" key={member.id}><span><strong>{member.name}</strong><small>{member.email}</small></span><select aria-label={`Access role ${member.name} ${team.name}`} title={row&&row.source!=='MANUAL'?`Managed by ${row.source}`:undefined} disabled={busy||Boolean(row&&row.source!=='MANUAL')} value={value} onChange={event=>void setMembership(member.id,team.id,event.target.value as TeamRole|'INACTIVE')}><option value="TEAM_MEMBER">Team Member</option><option value="TEAM_PM">Team PM</option><option value="INACTIVE">No access</option></select></label>;})}</div></section>)}</div>
  {access.workspaceAdmin&&<div className="access-project-scopes" data-testid="access-project-scopes"><div className="access-card-heading"><h3><FolderKanban size={17}/>{language==='th'?' Project Team scope':' Project Team scope'}</h3></div>{data.projects.filter(project=>!project.archived).map(project=>{const ids=new Set(access.projectTeams.filter(row=>row.projectId===project.id).map(row=>row.teamId));return <fieldset className="access-project-row" key={project.id} data-testid={`project-scope-${project.id}`} disabled={busy}><legend>{project.title}</legend><div>{data.teams.filter(team=>team.active).map(team=><label key={team.id}><input type="checkbox" checked={ids.has(team.id)} onChange={event=>void toggleProject(project.id,team.id,event.target.checked)}/><span>{team.name}</span></label>)}</div></fieldset>;})}</div>}
 </section>;
}
