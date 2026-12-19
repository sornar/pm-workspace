'use client';

import {useMemo,useState,type FormEvent} from 'react';
import {Lock,Paperclip,Plus} from 'lucide-react';
import {Dialog} from '@/components/ui/dialog';
import {ISSUE_SEVERITIES,ISSUE_TYPES,type Issue,type IssueSeverity,type IssueType} from '@/domain/issue-model';
import {releaseMetadata} from '@/lib/release';
import {Field} from './shared';
import {TaskEditor} from './task-editor';
import {IssueFilePicker} from './issue-files';
import {similarIssues} from './issue-metrics';
import {CheckList,IssueAlert,field,asStrings,useIssueText,type IssueContext,type IssueProps} from './issue-shared';

export function AttachmentInput({ctx,files,change,existing=0,onBusy}:{onBusy:(value:boolean)=>void;ctx:IssueContext;files:File[];change:(files:File[])=>void;existing?:number}){
  const {t}=useIssueText();
  const [links,setLinks]=useState(0);
  const remaining=Math.max(0,5-existing-files.length);
  return <section className="il-stack il-attachments">
    <div className="il-row"><Paperclip size={14}/>{t('ไฟล์และลิงก์','Files and links')} · {existing+files.length+links}/5</div>
    {ctx.view.fileStorage?.enabled?
      <IssueFilePicker onBusy={onBusy} files={files} onChange={change} existing={existing+links}/>:
      <small>{t('พื้นที่จัดเก็บไฟล์ยังไม่พร้อม บันทึกข้อความและลิงก์ HTTPS ได้','File storage unavailable. You can still submit text and HTTPS links.')}</small>}
    {Array.from({length:links},(_,i)=><Field key={i} label={t('ลิงก์','Link')+' '+(i+1)}>
      <input name="links" type="url" pattern="https://.+" maxLength={2048} placeholder="https://"/>
    </Field>)}
    <div className="il-row">
      {links<remaining&&<button type="button" className="text-link" onClick={()=>setLinks(n=>n+1)}>{t('เพิ่มลิงก์ HTTPS','Add HTTPS link')}</button>}
      {links>0&&<button type="button" className="text-link" onClick={()=>setLinks(n=>n-1)}>{t('นำลิงก์สุดท้ายออก','Remove last link')}</button>}
    </div>
  </section>;
}

function RelationFields({ctx,issue}:{ctx:IssueContext;issue?:Issue}){
  const {t}=useIssueText();
  const relation=issue?.relations;
  return <>
    <Field label={t('โปรเจกต์','Project')}>
      <select name="projectId" defaultValue={relation?.projectId??''}>
        <option value="">{t('ไม่ผูกโปรเจกต์','No project')}</option>
        {ctx.data.projects.filter(p=>!p.archived||p.id===relation?.projectId).map(p=><option value={p.id} key={p.id}>{p.title}</option>)}
      </select>
    </Field>
    <CheckList title={t('งาน','Tasks')} name="taskIds" selected={relation?.taskIds}
      options={ctx.data.tasks.map(task=>({id:task.id,name:task.title}))} empty={t('ยังไม่มีงาน','No tasks')}/>
    <CheckList title="KPI" name="kpiIds" selected={relation?.kpiIds.map(String)} empty={t('ยังไม่มี KPI','No KPIs')}
      options={ctx.view.kpiIds.map(id=>({id:String(id),name:'KPI #'+id}))}/>
  </>;
}

function relations(data:FormData){
  return {projectId:field(data,'projectId'),taskIds:asStrings(data,'taskIds'),kpiIds:asStrings(data,'kpiIds').map(Number)};
}

export function IssueReport({ctx,feature,close,show}:{ctx:IssueContext;feature:boolean;close:()=>void;show:(id:string)=>void}){
  const {t,label,duration}=useIssueText();
  const [title,setTitle]=useState(''),[issueType,setType]=useState<IssueType>(feature?'FEATURE_REQUEST':'OPERATION');
  const [preparing,setPreparing]=useState(false);
  const [severity,setSeverity]=useState<IssueSeverity>('MODERATE'),[files,setFiles]=useState<File[]>([]);
  const similar=useMemo(()=>similarIssues(ctx.view.issues,title),[ctx.view.issues,title]);
  const {reportTeamIds,config}=ctx.view;
  const defaultTeam=reportTeamIds.includes(config.defaultTeamId)?config.defaultTeamId:reportTeamIds[0];
  const limit=config.limits[severity];
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(preparing)return;
    const data=new FormData(e.currentTarget);
    const result=await ctx.run({type:'issue.create',title:title.trim(),description:field(data,'description'),
      severity,issueType,teamId:field(data,'teamId'),confidential:data.has('confidential'),
      ...relations(data),links:asStrings(data,'links').filter(Boolean)},files);
    if(result)show(result.id);
  }
  return <Dialog title={t('แจ้งปัญหา','Report issue')} onClose={close} closeDisabled={ctx.busy} wide>
    <form className="dialog-body il-stack" onSubmit={submit}>
      <fieldset className="il-stack" disabled={ctx.busy}>
        <Field label={t('หัวข้อ *','Title *')}>
          <input required autoComplete="off" value={title} maxLength={180} onChange={e=>setTitle(e.target.value)}/>
        </Field>
        {similar.length>0&&<section className="il-subpanel il-stack">
          <strong>{t('พบเรื่องคล้ายกัน ติดตามเรื่องเดิมแทนได้','Similar reports · Follow an existing issue')}</strong>
          {similar.map(issue=><div className="il-between" key={issue.id}>
            <button type="button" className="text-link" onClick={()=>show(issue.id)}>{issue.id} · {issue.title}</button>
            <button type="button" className="button secondary small-button" disabled={issue.watching}
              onClick={async()=>{if(await ctx.run({type:'issue.watch',id:issue.id,version:issue.version,watching:true}))show(issue.id);}}>
              {issue.watching?t('ติดตามแล้ว','Following'):t('ติดตาม','Follow')}
            </button>
          </div>)}
        </section>}
        <div className="il-grid">
          <Field label={t('ประเภท *','Type *')}>
            <select value={issueType} onChange={e=>setType(e.target.value as IssueType)}>
              {ISSUE_TYPES.map(code=><option key={code} value={code}>{label(code)}</option>)}
            </select>
          </Field>
          <Field label={t('ความรุนแรง *','Severity *')}>
            <select value={severity} onChange={e=>setSeverity(e.target.value as IssueSeverity)}>
              {ISSUE_SEVERITIES.map(code=><option key={code} value={code}>{label(code)}</option>)}
            </select>
          </Field>
        </div>
        {issueType==='BUG'&&<small>{t('เวอร์ชันที่พบ','Affected version')} · {releaseMetadata.version}</small>}
        <Field label={t('คำอธิบาย *','Description *')}>
          <textarea name="description" rows={4} required maxLength={4000}
            placeholder={issueType==='BUG'?t('ขั้นตอนที่พบ ผลที่คาดหวัง และผลที่เกิดขึ้น','Steps, expected result and actual result'):
              issueType==='FEATURE_REQUEST'?t('ความต้องการ ผู้ใช้งาน และประโยชน์ที่คาดหวัง','Need, users and expected value'):
              t('อธิบายสิ่งที่พบและผลกระทบ','Describe what happened and its impact')}/>
        </Field>
        <div className="il-grid">
          <Field label={t('ทีมที่รับผิดชอบ','Responsible team')}>
            <select name="teamId" defaultValue={defaultTeam}>
              {reportTeamIds.map(id=><option key={id} value={id}>{ctx.team(id)}</option>)}
            </select>
          </Field>
          <label className="check-field"><input type="checkbox" name="confidential"/><Lock size={15}/>{t('ลับ','Confidential')}</label>
        </div>
        <small>{t('เรื่องลับเห็นได้เฉพาะผู้แจ้ง ผู้รับผิดชอบ PM ของทีม และผู้ที่ได้รับสิทธิ์รายเรื่อง',
          'Confidential issues are visible only to the reporter, assignee, responsible PM and named participants.')}</small>
        <details className="il-options"><summary>{t('เชื่อมโยงโปรเจกต์ งาน หรือ KPI','Link project, tasks or KPIs')}</summary>
          <div className="il-stack"><RelationFields ctx={ctx}/></div>
        </details>
        <AttachmentInput onBusy={setPreparing} ctx={ctx} files={files} change={setFiles}/>
        <div className="il-subpanel">{ctx.session.actor.name} · {t('รับเรื่องใน','Acknowledge in')} {duration(limit.ackMinutes)}
          {' · '}{issueType==='FEATURE_REQUEST'?t('พิจารณาใน','Decide in'):t('แก้ไขใน','Resolve in')} {duration(limit.resolutionMinutes)}
        </div>
      </fieldset>
      <IssueAlert message={ctx.error}/>
      <div className="il-row il-end">
        <button type="button" className="button secondary" onClick={close} disabled={ctx.busy}>{t('ยกเลิก','Cancel')}</button>
        <button className="button primary" disabled={ctx.busy||preparing}>{t('ส่งเรื่อง','Submit report')}</button>
      </div>
    </form>
  </Dialog>;
}

export function IssueRelations({ctx,issue}:IssueProps){
  const {t,label}=useIssueText();
  const [create,setCreate]=useState(false),[unlinked,setUnlinked]=useState('');
  const {id,version,permissions,relations:related}=issue;
  const canRelate=(permissions.work||permissions.edit)&&!['CLOSED','REJECTED','CANCELLED'].includes(issue.status);
  const project=ctx.data.projects.find(item=>item.id===related.projectId);
  const tasks=ctx.data.tasks.filter(item=>related.taskIds.includes(item.id));
  async function linkTask(taskId:string){
    setCreate(false);setUnlinked(taskId);
    if(await ctx.run({type:'issue.relate',id,version,taskIds:Array.from(new Set([...related.taskIds,taskId]))}))setUnlinked('');
  }
  return <div className="il-stack">
    <div className="il-between">
      <h3>{t('งานที่เกี่ยวข้อง','Linked tasks')} · {tasks.length}</h3>
      {canRelate&&<button type="button" className="button secondary" disabled={ctx.busy} onClick={()=>setCreate(true)}>
        <Plus size={15}/>{t('สร้างงาน','Create task')}
      </button>}
    </div>
    {project&&<div>{t('โปรเจกต์','Project')} · {project.title}</div>}
    {tasks.map(task=><div className="il-between" key={task.id}>
      <button className="text-link" type="button" onClick={()=>ctx.onOpenTask(task.id)}>{task.title}</button>
      <span>{label(task.status)}</span>
    </div>)}
    {related.kpiIds.length>0&&<p>{related.kpiIds.map(kpi=>'KPI #'+kpi).join(' · ')}</p>}
    {unlinked&&<div className="warning-banner">{t('สร้างงานแล้ว แต่ยังไม่ได้เชื่อมโยง','Task created, link pending')}{' '}
      <button className="text-link" disabled={ctx.busy} onClick={()=>void linkTask(unlinked)}>{t('ลองเชื่อมโยงใหม่','Retry link')}</button>
    </div>}
    <small>{t('การปิดงานไม่ปิดปัญหาและไม่เปลี่ยนสิทธิ์เข้าถึง','Finishing a task does not close the issue or change access.')}</small>
    {canRelate&&<form onSubmit={async e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      await ctx.run({type:'issue.relate',id,version,...relations(data),...(data.has('duplicate')?{duplicateOf:field(data,'duplicate')}:{})});
    }}>
      <fieldset className="il-stack" disabled={ctx.busy} key={version}>
        <RelationFields ctx={ctx} issue={issue}/>
        {permissions.manage&&(!issue.duplicate||related.duplicateOf)&&<Field label={t('รายการหลักหากซ้ำ','Duplicate of')}>
          <select name="duplicate" defaultValue={related.duplicateOf}>
            <option value="">{t('ไม่ซ้ำ','Not a duplicate')}</option>
            {ctx.view.issues.filter(item=>item.id!==id&&!item.duplicate).map(item=>
              <option key={item.id} value={item.id}>{item.id} · {item.title}</option>)}
          </select>
        </Field>}
        <button className="button primary">{t('บันทึกความเชื่อมโยง','Save links')}</button>
      </fieldset>
    </form>}
    {create&&<TaskEditor {...ctx} onClose={()=>setCreate(false)} onSaved={id=>void linkTask(id)}/>}
  </div>;
}
