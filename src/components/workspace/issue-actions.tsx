'use client';

import {useState,type FormEvent} from 'react';
import {PRIORITIES,type Priority} from '@/domain/model';
import {ISSUE_SEVERITIES,type FeatureStage,type Issue,type IssueSeverity,type IssueStatus} from '@/domain/issue-model';
import {Field} from './shared';
import {CheckList,Reason,asStrings,field,useIssueText,type IssueProps} from './issue-shared';

type Action=IssueStatus|'triage'|'edit'|'feature'|'transfer'|'redact';

function Severity({issue}:{issue:Issue}){
  const {t,label}=useIssueText();
  return <Field label={t('ความรุนแรง','Severity')}><select name="severity" defaultValue={issue.severity}>
    {ISSUE_SEVERITIES.map(code=><option key={code} value={code}>{label(code)}</option>)}
  </select></Field>;
}

function Prioritize({issue,required=false}:{issue:Issue;required?:boolean}){
  const {t,label}=useIssueText();
  return <div className="il-grid">
    <Field label={t('ความสำคัญ','Priority')}><select name="priority" defaultValue={issue.priority}>
      {PRIORITIES.map(code=><option key={code} value={code}>{label(code)}</option>)}
    </select></Field>
    <Field label={t('เวอร์ชันเป้าหมาย','Target version')+(required?' *':'')}>
      <input name="targetVersion" required={required} defaultValue={issue.targetVersion}
        maxLength={48} pattern="[0-9]+[.][0-9]+[.][0-9]+" placeholder="x.y.z"/>
    </Field>
  </div>;
}

function Triage({issue,ctx}:IssueProps){
  const {t}=useIssueText();
  const [custom,setCustom]=useState(false);
  const {assigneeIds}=issue.permissions;
  return <>
    <div className="il-grid">
      <Field label={t('ผู้รับผิดชอบ','Assignee')}><select name="assignee" defaultValue={issue.assigneeId}>
        <option value="">{t('ยังไม่มอบหมาย','Unassigned')}</option>
        {[...new Set([...assigneeIds,issue.assigneeId].filter(Boolean))].map(id=><option key={id} value={id}>{ctx.member(id)}</option>)}
      </select></Field>
      <Severity issue={issue}/>
    </div>
    <Prioritize issue={issue}/>
    {issue.confidential&&<CheckList name="participants" title={t('ผู้ได้รับสิทธิ์รายเรื่อง','Authorized participants')}
      selected={issue.participantIds} options={[...new Set([...ctx.view.members.map(member=>member.id),...issue.participantIds])].map(id=>({id,name:ctx.member(id)}))} empty={t('ไม่มีสมาชิก','No eligible members')}/>}
    <label className="check-field"><input type="checkbox" name="override" checked={custom} onChange={e=>setCustom(e.target.checked)}/>
      {t('ปรับ SLA เฉพาะเรื่องนี้','Override SLA for this issue')}
    </label>
    {custom&&<div className="il-grid">
      <Field label={t('รับเรื่อง (นาที)','Acknowledge (min)')}><input type="number" min={1} max={96000} defaultValue={issue.sla.ackMinutes} name="ack" required/></Field>
      <Field label={t('แก้ไข (นาที)','Resolve (min)')}><input type="number" min={1} max={96000} defaultValue={issue.sla.resolutionMinutes} name="fix" required/></Field>
    </div>}
    <Reason required={custom}/>
  </>;
}

function FeatureDecision({issue}:{issue:Issue}){
  const {t,label}=useIssueText();
  const stages=issue.permissions.featureStages.filter(stage=>stage!=='RELEASED');
  const [stage,setStage]=useState<FeatureStage>(stages[0]);
  const required=['APPROVED','BACKLOG','IN_DEVELOPMENT','TESTING'].includes(stage);
  return <>
    <Field label={t('ขั้นถัดไป','Next stage')}><select name="stage" value={stage} onChange={e=>setStage(e.target.value as FeatureStage)}>
      {stages.map(code=><option key={code} value={code}>{label(code)}</option>)}
    </select></Field>
    {([['value',t('คุณค่าทางธุรกิจ','Business value')],['impact',t('ผลกระทบ','Impact')],['effort',t('ทรัพยากรที่ต้องใช้','Effort')]] as const)
      .map(([key,name])=><Field label={name+(required?' *':'')} key={key}>
        <textarea rows={2} name={key} required={required} maxLength={1000} defaultValue={issue.feature?.[key]}/>
      </Field>)}
    <Prioritize issue={issue} required={stage==='IN_DEVELOPMENT'||stage==='TESTING'}/>
    <Reason required={stage==='DEFERRED'||stage==='REJECTED'}/>
  </>;
}

function Resolution({issue,closing}:{issue:Issue;closing:boolean}){
  const {t}=useIssueText();
  const critical=issue.severity==='CRITICAL';
  const required=closing&&(critical||issue.severity==='MAJOR');
  return <>
    <Field label={t('วิธีแก้ไข *','Resolution *')}>
      <textarea rows={3} name="resolution" disabled={closing} maxLength={2000} defaultValue={issue.resolution} required/>
    </Field>
    {['OPERATION','BUG'].includes(issue.type)&&<>
      <strong>{t('วิเคราะห์สาเหตุ','Root cause analysis')}</strong>
      {([['rootCause',t('สาเหตุ','Root cause')],['corrective',t('วิธีแก้สาเหตุ','Corrective action')],['preventive',t('การป้องกัน','Preventive action')]] as const)
        .map(([key,title])=>{
          const need=required&&(key!=='preventive'||critical);
          return <Field label={title+(need?' *':'')} key={key}>
            <textarea name={key} required={need} rows={2} maxLength={1000} defaultValue={issue.rca[key]}/>
          </Field>;
        })}
      <details open={closing&&critical} className="il-options"><summary>5 Whys{closing&&critical?' *':''}</summary>
        <div className="il-stack">{Array.from({length:5},(_,i)=>
          <Field key={i} label={t('ทำไม','Why')+' '+(i+1)}>
            <input name="why" required={closing&&critical} defaultValue={issue.rca.whys[i]??''} maxLength={1000}/>
          </Field>)}</div>
      </details>
    </>}
  </>;
}

export function Actions({ctx,issue}:IssueProps){
  const {t,action}=useIssueText();
  const [selected,setSelected]=useState<Action|null>(null);
  const {id,version,permissions,reporterId}=issue;
  const directClose=reporterId===ctx.session.actor.id&&!!issue.resolution&&
    (!['OPERATION','BUG'].includes(issue.type)||!['CRITICAL','MAJOR'].includes(issue.severity));
  const base={id,version};
  const tools:[Action,string][]=[];
  if(permissions.edit)tools.push(['edit',t('แก้ไขเรื่อง','Edit report')]);
  if(permissions.manage&&!['CLOSED','REJECTED','CANCELLED'].includes(issue.status)){
    tools.push(['triage',t('คัดแยกงาน','Triage')]);
    if(!issue.transferTeamId&&ctx.view.teams.some(team=>team.active&&team.id!==issue.teamId))tools.push(['transfer',t('โอนทีม','Transfer')]);
  }
  if(permissions.featureStages.length)tools.push(['feature',t('อัปเดตคำขอ','Update request')]);
  if(permissions.redact&&!issue.redacted)tools.push(['redact',t('ปกปิดข้อมูล','Redact report')]);
  function choose(key:Action){
    ctx.clearError();
    if(key==='ACKNOWLEDGED'||key==='IN_PROGRESS'||(key==='CLOSED'&&directClose)){
      void ctx.run({type:'issue.status',...base,status:key});
      return;
    }
    setSelected(key===selected?null:key);
  }
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!selected)return;
    const form=new FormData(e.currentTarget);
    const get=(key:string)=>field(form,key);
    const reason=get('reason'),severity=get('severity') as IssueSeverity;
    const priority=get('priority') as Priority,targetVersion=get('targetVersion');
    switch(selected){
      case 'edit':
        await ctx.run({type:'issue.edit',...base,title:get('title'),description:get('description'),severity});break;
      case 'transfer':
        await ctx.run({type:'issue.transfer',...base,teamId:get('team'),reason});break;
      case 'redact':
        await ctx.run({type:'issue.redact',...base,reason});break;
      case 'triage':
        await ctx.run({type:'issue.triage',...base,assigneeId:get('assignee'),priority,severity,targetVersion,reason,
          ...(issue.confidential?{participantIds:asStrings(form,'participants')}:{}),
          ...(form.has('override')?{limits:{ackMinutes:Number(get('ack')),resolutionMinutes:Number(get('fix'))}}:{})});
        break;
      case 'feature':
        await ctx.run({type:'issue.feature',...base,stage:get('stage') as Exclude<FeatureStage,'RELEASED'>,
          value:get('value'),impact:get('impact'),effort:get('effort'),targetVersion,priority,reason});break;
      default:
        await ctx.run({type:'issue.status',...base,status:selected,reason,
          ...(selected==='PENDING'?{pause:form.has('pause')}:{}),
          ...(form.has('resolution')?{resolution:get('resolution')}:{}),
          ...(form.has('rootCause')?{rca:{rootCause:get('rootCause'),corrective:get('corrective'),
            preventive:get('preventive'),whys:asStrings(form,'why').map(s=>s.trim())}}:{})});
    }
  }
  return <div className="il-stack">
    <div className="il-row">
      {permissions.transitions.map((key,index)=><button key={key} disabled={ctx.busy} onClick={()=>choose(key)}
        className={'button small-button '+(!index&&!['REJECTED','CANCELLED','REOPENED'].includes(key)?'primary':'secondary')}>{action(key)}</button>)}
      {tools.map(([key,title])=><button className="button secondary small-button" key={key} disabled={ctx.busy} onClick={()=>choose(key)}>{title}</button>)}
    </div>
    {selected&&<form onSubmit={submit} className="il-subpanel">
      <fieldset className="il-stack" disabled={ctx.busy}>
        <h3>{tools.find(([key])=>key===selected)?.[1]??action(selected)}</h3>
        {selected==='edit'?<>
          <Field label={t('หัวข้อ *','Title *')}><input name="title" required maxLength={180} defaultValue={issue.title}/></Field>
          <Field label={t('คำอธิบาย *','Description *')}><textarea name="description" rows={4} maxLength={4000} required defaultValue={issue.description}/></Field>
          <Severity issue={issue}/>
        </>:selected==='triage'?<Triage ctx={ctx} issue={issue}/>:selected==='feature'?<FeatureDecision issue={issue}/>:
          selected==='transfer'?<>
            <Field label={t('ทีมปลายทาง','Receiving team')}><select name="team" required>
              {ctx.view.teams.filter(team=>team.active&&team.id!==issue.teamId).map(team=><option key={team.id} value={team.id}>{team.name}</option>)}
            </select></Field>
            <small>{t('ทีมเดิมยังรับผิดชอบจนกว่า PM ปลายทางจะรับโอน','The original team stays responsible until the receiving PM accepts.')}</small>
            <Reason/>
          </>:selected==='RESOLVED'||selected==='CLOSED'?<>
            <Resolution closing={selected==='CLOSED'} issue={issue}/>
            {selected==='CLOSED'&&reporterId!==ctx.session.actor.id&&<Reason/>}
          </>:<>
            {selected==='PENDING'&&<label className="check-field"><input type="checkbox" name="pause"/>
              {t('หยุดนับ SLA ระหว่างรอข้อมูลภายนอก','Pause SLA while waiting for external input')}</label>}
            {selected==='redact'&&<p>{t('ข้อมูลที่ปกปิดแล้วจะกู้กลับจากประวัติไม่ได้','Redacted text cannot be recovered from history.')}</p>}
            <Reason/>
          </>}
        <div className="il-row">
          <button className="button primary">{t('ยืนยันการดำเนินการ','Confirm action')}</button>
          <button type="button" className="button secondary" onClick={()=>setSelected(null)}>{t('ยกเลิก','Cancel')}</button>
        </div>
      </fieldset>
    </form>}
  </div>;
}
