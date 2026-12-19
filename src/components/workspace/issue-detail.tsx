'use client';

import {useState,type FormEvent} from 'react';
import {Eye,EyeOff,Lock,Maximize2,Minimize2} from 'lucide-react';
import {Dialog} from '@/components/ui/dialog';
import type {IssueComment} from '@/domain/issue-model';
import {Field} from './shared';
import {Actions} from './issue-actions';
import {IssueFiles} from './issue-files';
import {AttachmentInput,IssueRelations} from './issue-report';
import {Badge,CheckList,IssueAlert,Reason,asStrings,field,useIssueText,type IssueProps} from './issue-shared';

function Redact({ctx,issue,attachmentId,commentId}:{attachmentId?:string;commentId?:string}&IssueProps){
  const {t}=useIssueText();
  const [show,setShow]=useState(false);
  if(!issue.permissions.redact)return null;
  return show?<form className="il-subpanel il-stack" onSubmit={async e=>{
    e.preventDefault();
    const reason=field(new FormData(e.currentTarget),'reason');
    if(await ctx.run({type:'issue.redact',id:issue.id,version:issue.version,reason,attachmentId,commentId}))setShow(false);
  }}>
    <Reason/>
    <small>{t('อย่าใส่ข้อมูลลับในเหตุผล','Keep sensitive details out of the reason.')}</small>
    <div className="il-row">
      <button className="button secondary small-button" disabled={ctx.busy}>{t('ยืนยันการปกปิด','Confirm redaction')}</button>
      <button type="button" className="text-link" onClick={()=>setShow(false)}>{t('ยกเลิก','Cancel')}</button>
    </div>
  </form>:<button type="button" className="text-link" disabled={ctx.busy} onClick={()=>setShow(true)}>{t('ปกปิดข้อมูล','Redact')}</button>;
}

function Attachments({issue,ctx,comment}:{comment?:IssueComment}&IssueProps){
  const {t}=useIssueText();
  const rows=issue.attachments.filter(file=>file.commentId===comment?.id);
  const links=rows.filter(file=>file.url?.startsWith('https://'));
  const canUpload=!!ctx.view.fileStorage?.enabled&&!ctx.busy&&issue.attachments.length<5&&
    (comment?issue.permissions.comment&&comment.authorId===ctx.session.actor.id:issue.permissions.attach);
  return <div className="il-stack">
    {links.map(file=><div key={file.id} className="il-between">
      <a className="text-link" href={file.url} target="_blank" rel="noreferrer noopener">{file.name}</a>
      <Redact ctx={ctx} issue={issue} attachmentId={file.id}/>
    </div>)}
    {(canUpload||rows.some(file=>!file.url))&&<IssueFiles existing={issue.attachments.length} mutate={ctx.mutate} session={ctx.session} issueId={issue.id} files={rows.filter(file=>!file.url)}
      commentId={comment?.id} onChange={ctx.reload} canUpload={canUpload}/>}
    {issue.permissions.redact&&rows.filter(file=>!file.url).map(file=>
      <div className="il-between" key={file.id}><span>{file.name}</span><Redact ctx={ctx} issue={issue} attachmentId={file.id}/></div>)}
    {!comment&&issue.permissions.attach&&issue.attachments.length<5&&<form className="il-row" onSubmit={async e=>{
      e.preventDefault();
      const form=e.currentTarget;
      if(await ctx.run({type:'issue.link',id:issue.id,version:issue.version,url:field(new FormData(form),'url')}))form.reset();
    }}>
      <input className="il-grow" aria-label={t('ลิงก์ HTTPS','HTTPS link')} name="url" type="url" placeholder="https://" maxLength={2048} pattern="https://.+" required/>
      <button className="button secondary small-button" disabled={ctx.busy}>{t('เพิ่มลิงก์','Add link')}</button>
    </form>}
  </div>;
}

function Discussion({issue,ctx}:IssueProps){
  const {t,formatTime}=useIssueText();
  const [replyId,setReply]=useState(''),[internal,setInternal]=useState(false);
  const [preparing,setPreparing]=useState(false);
  const [editing,setEditing]=useState(''),[files,setFiles]=useState<File[]>([]);
  const comments=new Map(issue.comments.map(row=>[row.id,row]));
  const reply=comments.get(replyId);
  const {permissions,id,version}=issue;
  const restricted=reply?.internal??internal;
  const eligible=restricted?permissions.internalMentionIds:permissions.mentionIds;
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(preparing)return;
    const form=e.currentTarget,data=new FormData(form);
    const result=await ctx.run({type:'issue.comment',id,version,text:field(data,'text'),internal:restricted,
      replyTo:reply?.id,mentions:asStrings(data,'mentions'),links:asStrings(data,'links').filter(Boolean)},files);
    if(result){form.reset();setFiles([]);setReply('');setInternal(false);}
  }
  return <div className="il-stack">
    {issue.comments.map(comment=>{
      const own=comment.authorId===ctx.session.actor.id,parent=comments.get(comment.replyTo);
      return <article key={comment.id} className="il-comment il-stack" data-internal={comment.internal}>
        <div className="il-between">
          <strong>{ctx.member(comment.authorId)} {comment.internal&&<span>· {t('บันทึกภายใน','Internal note')}</span>}</strong>
          <time dateTime={comment.createdAt}>{formatTime(comment.createdAt)}</time>
        </div>
        {parent&&<blockquote>{ctx.member(parent.authorId)} · {parent.text.slice(0,160)}</blockquote>}
        {editing===comment.id&&!comment.redacted?<form className="il-stack" onSubmit={async e=>{
          e.preventDefault();
          if(await ctx.run({type:'issue.revise',id,version,commentId:comment.id,text:field(new FormData(e.currentTarget),'text')}))setEditing('');
        }}>
          <Field label={t('แก้ไขความคิดเห็น','Edit comment')}><textarea name="text" defaultValue={comment.text} required maxLength={4000}/></Field>
          <div className="il-row">
            <button className="button secondary small-button" disabled={ctx.busy}>{t('บันทึก','Save')}</button>
            <button className="text-link" type="button" onClick={()=>setEditing('')}>{t('ยกเลิก','Cancel')}</button>
          </div>
        </form>:<p className="il-prose">{comment.text}</p>}
        {comment.mentions.length>0&&<small>{comment.mentions.map(id=>'@'+ctx.member(id)).join(' · ')}</small>}
        {comment.revisions.length>0&&<details className="il-options"><summary>{t('ฉบับก่อนหน้า','Revision history')}</summary>
          <div>{comment.revisions.map((record,i)=><p className="il-prose" key={i}>{formatTime(record.at)} · {record.text}</p>)}</div>
        </details>}
        {!comment.redacted&&<>
          <Attachments issue={issue} ctx={ctx} comment={comment}/>
          <div className="il-row">
            {permissions.comment&&<button className="text-link" onClick={()=>{
              setReply(comment.id);setInternal(comment.internal);document.getElementById('issue-comment')?.focus();
            }}>{t('ตอบกลับ','Reply')}</button>}
            {own&&permissions.comment&&<button className="text-link" onClick={()=>setEditing(comment.id)}>{t('แก้ไข','Edit')}</button>}
            <Redact issue={issue} ctx={ctx} commentId={comment.id}/>
          </div>
        </>}
      </article>;
    })}
    {permissions.comment&&<form onSubmit={submit}>
      <fieldset className="il-stack" disabled={ctx.busy}>
        {reply&&<div className="il-between">
          <strong>{t('ตอบกลับ','Reply to')} · {ctx.member(reply.authorId)}</strong>
          <button type="button" className="text-link" onClick={()=>setReply('')}>{t('ยกเลิกการตอบ','Cancel reply')}</button>
        </div>}
        <Field label={t('ความคิดเห็น *','Comment *')}><textarea id="issue-comment" name="text" maxLength={4000} required rows={3}/></Field>
        {permissions.internal&&<label className="check-field"><input type="checkbox" disabled={!!reply} checked={restricted}
          onChange={e=>setInternal(e.target.checked)}/>{t('บันทึกภายใน','Internal note')}</label>}
        <CheckList key={String(restricted)} title={t('@กล่าวถึง','@Mention')} name="mentions"
          options={ctx.view.members.filter(member=>eligible.includes(member.id)&&member.id!==ctx.session.actor.id)}
          empty={t('ไม่มีผู้รับที่เข้าถึงรายการนี้ได้','No eligible recipients')}/>
        <AttachmentInput onBusy={setPreparing} ctx={ctx} files={files} change={setFiles} existing={issue.attachments.length}/>
        <button disabled={preparing} className="button primary">{restricted?t('บันทึกภายใน','Post internal note'):t('ส่งความคิดเห็น','Post comment')}</button>
      </fieldset>
    </form>}
  </div>;
}

function Overview({ctx,issue}:IssueProps){
  const {t,label,duration,formatTime}=useIssueText();
  const {sla,feature,rca}=issue;
  const rows=[
    [t('ผู้แจ้ง','Reporter'),ctx.member(issue.reporterId)],[t('รับผิดชอบโดย','Assigned to'),ctx.member(issue.assigneeId)],
    [t('ทีม','Team'),ctx.team(issue.teamId)],[t('ความสำคัญ','Priority'),label(issue.priority)],
    [t('แจ้งเมื่อ','Reported'),formatTime(issue.createdAt)],[t('แก้ไขล่าสุด','Updated'),formatTime(issue.updatedAt)],
    [t('เวอร์ชันที่พบ','Affected version'),issue.affectedVersion],[t('เวอร์ชันเป้าหมาย','Target version'),issue.targetVersion],
    [t('แก้ในเวอร์ชัน','Fixed version'),issue.fixedVersion],
  ];
  const summary=[
    [t('คุณค่าทางธุรกิจ','Business value'),feature?.value],[t('ผลกระทบ','Impact'),feature?.impact],[t('ทรัพยากรที่ต้องใช้','Effort'),feature?.effort],
    [t('วิธีแก้ไข','Resolution'),issue.resolution],[t('สาเหตุ','Root cause'),rca.rootCause],[t('วิธีแก้สาเหตุ','Corrective action'),rca.corrective],
    [t('การป้องกัน','Preventive action'),rca.preventive],['5 Whys',rca.whys.filter(Boolean).join('\n')],
  ];
  return <div className="il-stack">
    <p className="il-prose">{issue.description}</p>
    {issue.transferTeamId&&<p className="warning-banner">{t('รอรับโอนโดย','Transfer pending')} · {ctx.team(issue.transferTeamId)}</p>}
    {issue.duplicate&&<div className="il-row">{t('รายการซ้ำ','Duplicate')}
      {issue.relations.duplicateOf&&<button type="button" className="text-link" onClick={()=>ctx.open(issue.relations.duplicateOf)}>{issue.relations.duplicateOf}</button>}
    </div>}
    <Actions key={issue.version} ctx={ctx} issue={issue}/>
    <dl className="il-metadata">{rows.filter(([,value])=>value).map(([title,value])=>
      <div key={title}><dt>{title}</dt><dd>{value}</dd></div>)}</dl>
    <section className="il-subpanel il-stack">
      <h3>SLA {sla.overdue&&<span className="il-danger"> · {t('เกินกำหนด','Overdue')}</span>}
        {sla.paused&&<span> · {t('หยุดนับชั่วคราว','Paused')}</span>}
      </h3>
      {[
        {title:t('รับเรื่อง','Acknowledgment'),used:sla.ackElapsed,max:sla.ackMinutes,at:sla.ackDueAt},
        {title:feature?t('พิจารณา','Decision'):t('แก้ไข','Resolution'),used:sla.resolutionElapsed,max:sla.resolutionMinutes,at:sla.resolutionDueAt},
      ].map(({title,used,max,at})=><div key={title} className="il-sla">
        <div className="il-between"><strong>{title}</strong><span>{duration(used)} / {duration(max)}</span></div>
        <progress aria-label={title} value={Math.min(used,max)} max={max}/>
        {at&&<small>{t('กำหนด','Due')} · {formatTime(at)}</small>}
      </div>)}
      {issue.status==='RESOLVED'&&<small>{t('รอตรวจรับ','Awaiting validation')} · {sla.reminderDays} {t('วันทำการ','workdays')}</small>}
    </section>
    {summary.filter(([,value])=>value).map(([title,value])=><section key={title}>
      <h3>{title}</h3><p className="il-prose">{value}</p>
    </section>)}
    <h3>{t('ไฟล์และลิงก์','Files and links')}</h3>
    <Attachments ctx={ctx} issue={issue}/>
  </div>;
}

export function IssueDetail({ctx,issue}:IssueProps){
  const {t,label,formatTime}=useIssueText();
  const [tab,setTab]=useState('overview'),[full,setFull]=useState(false);
  const Watch=issue.watching?EyeOff:Eye;
  const Expand=full?Minimize2:Maximize2;
  return <Dialog drawer title={issue.id} onClose={()=>ctx.open('')} closeDisabled={ctx.busy}>
    <div className="dialog-body il-stack il-detail" data-expanded={full}>
      <div className="il-between">
        <div className="il-row">
          <Badge code={issue.severity}/><Badge code={issue.status}/>{issue.feature&&<Badge code={issue.feature.stage}/>}
          {issue.rolledBack&&<Badge code="ROLLED_BACK"/>}
          {issue.confidential&&<span className="il-row"><Lock size={13}/>{t('ลับ','Confidential')}</span>}
        </div>
        <div className="il-row">
          <button type="button" className="text-link" aria-pressed={issue.watching} disabled={ctx.busy}
            onClick={()=>void ctx.run({type:'issue.watch',id:issue.id,version:issue.version,watching:!issue.watching})}>
            <Watch size={14}/>{issue.watching?t('เลิกติดตาม','Unfollow'):t('ติดตาม','Follow')}
          </button>
          <button type="button" className="icon-button" aria-label={full?t('ย่อ','Restore'):t('เต็มจอ','Expand')} onClick={()=>setFull(!full)}><Expand size={16}/></button>
        </div>
      </div>
      <h3 className="il-title">{issue.title}</h3>
      <div role="group" aria-label={t('รายละเอียด','Issue details')} className="il-segments">
        {[['overview',t('ภาพรวม','Overview')],['discussion',t('พูดคุย','Discussion')],['tasks',t('งาน','Tasks')],['history',t('ประวัติ','History')]]
          .map(([key,name])=><button type="button" key={key} aria-pressed={tab===key} onClick={()=>{ctx.clearError();setTab(key);}}>{name}</button>)}
      </div>
      <IssueAlert message={ctx.error}/>
      {tab==='overview'?<Overview ctx={ctx} issue={issue}/>:tab==='tasks'?<IssueRelations ctx={ctx} issue={issue}/>:
        tab==='discussion'?<Discussion ctx={ctx} issue={issue}/>:<ol className="il-history">
          {issue.history.slice().reverse().map(entry=><li key={entry.id}>
            <strong>{label(entry.action)}</strong> · {ctx.member(entry.actorId)} · {formatTime(entry.at)}
            {entry.internal&&<span> · {t('ภายใน','Internal')}</span>}
            {entry.reason&&<p className="il-prose">{entry.reason}</p>}
          </li>)}
        </ol>}
    </div>
  </Dialog>;
}
