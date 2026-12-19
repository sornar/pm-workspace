'use client';

import {useMemo} from 'react';
import {AlarmClock,ChartNoAxesCombined,CheckCheck,Clock3,FolderOpen,History,Lock,MessageSquare,TriangleAlert} from 'lucide-react';
import {FEATURE_STAGES,ISSUE_STATUSES,type Issue} from '@/domain/issue-model';
import {Badge,type IssueContext,type IssueProps,useIssueText} from './issue-shared';
import {issueMetrics,unresolved} from './issue-metrics';

type BoardProps={items:Issue[];ctx:IssueContext};
export type Drill={title:string;ids:Set<string>};
type DrillAction=(title:string,items:Issue[])=>void;

function Breakdown({title,entries,drill}:{title:string;entries:[string,Issue[]][];drill:DrillAction}){
  const {t}=useIssueText();
  const max=entries.reduce((n,[,items])=>Math.max(n,items.length),1);
  return <section className="panel il-breakdown"><h3>{title}</h3>
    {!entries.length&&<p>{t('ยังไม่มีข้อมูล','No data yet')}</p>}
    {entries.map(([name,items],index)=><button key={index} type="button" onClick={()=>drill(title+' · '+name,items)}>
      <span>{name}</span><span className="il-bar"><i style={{width:items.length/max*100+'%'}}/></span><strong>{items.length}</strong>
    </button>)}
  </section>;
}

const byCount=(values:Map<string,Issue[]>)=>[...values].sort((a,b)=>b[1].length-a[1].length);
export function IssueDashboard({items,ctx,drill}:{drill:DrillAction}&BoardProps) {
  const {t,label,duration}=useIssueText();
  const d=useMemo(()=>issueMetrics(items,ctx.view.now),[items,ctx.view.now]);
  const pct=(n:number|null)=>n===null?'—':n+'%';
  const stats=[
    {title:t('ทั้งหมด','Total issues'),value:d.total.length,items:d.total,Icon:ChartNoAxesCombined},
    {title:t('ยังไม่แก้ไข','Open issues'),value:d.open.length,items:d.open,Icon:FolderOpen},
    {title:t('วิกฤตที่ยังไม่แก้ไข','Critical'),value:d.critical.length,items:d.critical,Icon:TriangleAlert,danger:true},
    {title:t('เกินกำหนด','Overdue'),value:d.overdue.length,items:d.overdue,Icon:AlarmClock,danger:true},
    {title:t('ผ่าน SLA','SLA compliance'),value:pct(d.compliance),items:d.compliant,Icon:CheckCheck},
    {title:t('เวลาเฉลี่ยในการแก้ไข','Avg. resolution time'),value:d.average===null?'—':duration(d.average),items:d.resolved,Icon:Clock3},
    {title:t('อัตราการเปิดอีกครั้ง','Reopen rate'),value:pct(d.reopenRate),items:d.reopened,Icon:History},
  ];
  return <>
    <div className="il-stats">{stats.map(({Icon,title,value,items,danger})=>
      <button className="panel" key={title} data-attention={!!danger&&items.length>0} onClick={()=>drill(title,items)}>
        <Icon size={17}/><span>{title}</span><strong>{value}</strong>
      </button>)}</div>
    <div className="il-grid">
      <Breakdown title={t('อายุงานค้าง (วัน)','Open issue age (days)')} drill={drill}
        entries={[...d.ages].sort(([a],[b])=>parseInt(a)-parseInt(b))}/>
      <Breakdown title={t('รายการใหม่รายเดือน','Reports by month')} drill={drill}
        entries={[...d.months].sort(([a],[b])=>a.localeCompare(b)).slice(-12)}/>
      <Breakdown title={t('ประเภทที่พบบ่อย','Top categories')} drill={drill}
        entries={byCount(d.categories).map(([key,items])=>[label(key),items])}/>
      <Breakdown title={t('งานค้างแยกตามผู้รับผิดชอบ','Open workload by assignee')} drill={drill}
        entries={byCount(d.workload).map(([key,items])=>[ctx.member(key),items])}/>
    </div>
    <small>{t('ไม่รวมรายการซ้ำ คิดเวลาแก้ไขและการผ่าน SLA จากเรื่องที่แก้ไขหรือปิดแล้วเท่านั้น อัตราการเปิดอีกครั้งคิดจากรายการทั้งหมด',
      'Duplicates excluded. Resolution and SLA metrics use resolved or closed issues. Reopen rate uses all issues.')}</small>
  </>;
}

export function IssueDeadline({issue}:{issue:Issue}){
  const {t,formatTime}=useIssueText();
  const {sla}=issue;
  if(issue.status==='RESOLVED')return <span>{t('รอตรวจรับ','Awaiting validation')} · {sla.reminderDays} {t('วันทำการ','workdays')}</span>;
  if(!unresolved(issue))return <span>—</span>;
  if(sla.paused)return <span>{t('พักเวลา SLA','SLA paused')}</span>;
  const ack=!issue.acknowledgedAt;
  const due=ack?sla.ackDueAt:sla.resolutionDueAt;
  return <div className={sla.overdue?'il-danger':''}>
    {sla.overdue&&<strong>{t('เกินกำหนด','Overdue')} · </strong>}
    {ack?t('รับเรื่อง','Ack'):issue.feature?t('พิจารณา','Decision'):t('แก้ไข','Resolve')}
    {due&&<time dateTime={due}>{formatTime(due)}</time>}
  </div>;
}

function Summary({issue,ctx}:{issue:Issue;ctx:IssueContext}){
  const {t,label}=useIssueText();
  return <div className="il-summary">
    <div className="il-row"><span>{issue.id}</span><span>{label(issue.type)}</span>
      {issue.confidential&&<span><Lock size={12}/>{t('ลับ','Confidential')}</span>}
      {!!issue.comments.length&&<span><MessageSquare size={12}/>{issue.comments.length}</span>}
    </div>
    <button type="button" onClick={()=>ctx.open(issue.id)}>{issue.title}</button>
    {issue.relations.duplicateOf&&<small>{t('ซ้ำกับ','Duplicate of')} {issue.relations.duplicateOf}</small>}
    {issue.rolledBack&&<Badge code="ROLLED_BACK"/>}
  </div>;
}

function Card({issue,ctx}:IssueProps){
  return <article className="il-card"><Summary issue={issue} ctx={ctx}/>
    <div className="il-row"><Badge code={issue.severity}/><Badge code={issue.feature?.stage??issue.status}/></div>
    <div className="il-between"><span>{ctx.team(issue.teamId)}</span><span>{ctx.member(issue.assigneeId)}</span></div>
    <IssueDeadline issue={issue}/>
  </article>;
}

export function IssueList({items,ctx,features}:{features:boolean}&BoardProps){
  const {t,label}=useIssueText();
  return <div className="panel il-table">
    <div className="table-scroll"><table className="task-table">
      <thead><tr><th>{t('เรื่อง','Issue')}</th><th>{t('ความรุนแรง','Severity')}</th><th>{t('สถานะ','Status')}</th>
        <th>{t('ผู้รับผิดชอบ','Assignee')}</th>
        {features&&<th>{t('เป้าหมาย','Target version')}</th>}<th>SLA</th></tr></thead>
      <tbody>{items.map(issue=><tr key={issue.id}>
        <td><Summary issue={issue} ctx={ctx}/></td>
        <td><Badge code={issue.severity}/><small>{label(issue.priority)}</small></td>
        <td><Badge code={issue.status}/>{issue.feature&&<Badge code={issue.feature.stage}/>}</td>
        <td>{ctx.member(issue.assigneeId)}<small>{ctx.team(issue.teamId)}</small></td>
        {features&&<td>{issue.targetVersion||'—'}</td>}<td><IssueDeadline issue={issue}/></td>
      </tr>)}</tbody>
    </table></div>
    <div className="il-mobile">{items.map(issue=><Card key={issue.id} issue={issue} ctx={ctx}/>)}</div>
  </div>;
}

export function IssueBoard({items,ctx}:BoardProps){
  const {t}=useIssueText();
  const features=items.every(item=>item.feature);
  const keys=features?FEATURE_STAGES:ISSUE_STATUSES;
  return <div className="il-board" tabIndex={0} role="region" aria-label={t('กระดานสถานะ','Status board')}>
    {keys.map(status=>{
      const rows=items.filter(item=>(features?item.feature?.stage:item.status)===status);
      return rows.length?<section key={status}>
        <h3><Badge code={status}/><span>{rows.length}</span></h3>
        {rows.map(issue=><Card key={issue.id} issue={issue} ctx={ctx}/>)}
      </section>:null;
    })}
  </div>;
}
