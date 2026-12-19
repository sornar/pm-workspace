'use client';

import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {useSearchParams} from 'next/navigation';
import {Columns3,LayoutDashboard,Lightbulb,List,Plus,RotateCw,Bookmark,Trash2,X} from 'lucide-react';
import {
  ISSUE_SEVERITIES,ISSUE_STATUSES,ISSUE_TYPES,type Issue,type IssueConfig,type IssueFilter,type IssueView,
} from '@/domain/issue-model';
import {api,ApiError} from '@/lib/client';
import {Empty,Field,type ViewProps} from './shared';
import {IssueAlert,Reason,field,useIssueText,type IssueContext} from './issue-shared';
import {emptyFilter,matchIssue} from './issue-metrics';
import {IssueBoard,IssueDashboard,IssueList,type Drill} from './issue-board';
import {IssueReport} from './issue-report';
import {IssueDetail} from './issue-detail';
import {uploadIssueFiles} from './issue-files';

function navigate(param:'issue'|'view',value:string){
  const url=new URL(window.location.href);
  if(value)url.searchParams.set(param,value);
  else url.searchParams.delete(param);
  window.history.pushState(null,'',url.pathname+url.search);
}

export function IssueLog(props:ViewProps){
  return <IssueScope key={[props.session.workspaceId,props.session.actor.id].join('/')} {...props}/>;
}

export function IssueSettings(props:ViewProps){
  return <IssueScope key={[props.session.workspaceId,props.session.actor.id].join('/')} {...props} settings/>;
}

function IssueScope({settings,...props}:ViewProps&{settings?:boolean}){
  const {t}=useIssueText();
  const [view,setView]=useState<IssueView|null>(null);
  const [loadError,setLoadError]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const request=useRef<AbortController|null>(null);
  const {data,session}=props;
  const reload=useCallback(async()=>{
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    try{
      const next=await api<IssueView>('/api/issues',{signal:controller.signal});
      if(!controller.signal.aborted){setView(next);setLoadError('');}
    }catch(cause){
      if(!controller.signal.aborted){
        setView(null);
        setLoadError(cause instanceof Error?cause.message:'Issue Log');
      }
    }
  },[]);
  useEffect(()=>{void reload();return()=>request.current?.abort();},[reload,data]);
  const members=useMemo(()=>new Map(view?.members.map(row=>[row.id,row.name])),[view]);
  const teams=useMemo(()=>new Map(view?.teams.map(row=>[row.id,row.name])),[view]);
  if(!view)return loadError?<div role="alert" className="error-banner">{loadError} <button className="button secondary" onClick={()=>void reload()}>{t('ลองอีกครั้ง','Retry')}</button></div>:
    <p role="status">{t('กำลังเปิดข้อมูลปัญหา…','Loading issues…')}</p>;

  const ctx:IssueContext={...props,view,error,clearError:()=>setError(''),reload,
    busy:props.busy||saving,
    team:id=>teams.get(id)??'—',
    member:id=>id?(members.get(id)??'—'):t('ไม่ระบุ','Not shown'),
    open:id=>{setError('');navigate('issue',id);},
    async run(cmd,files=[]){
      if(saving||props.busy)return null;
      setSaving(true);setError('');
      try{
        const result=await props.mutate(cmd,undefined,{deferRefresh:true});
        if(!result)return null;
        if(files.length&&(cmd.type==='issue.create'||cmd.type==='issue.comment')){
          try{
            if(cmd.type==='issue.create')await uploadIssueFiles(props.mutate,session,result.id,files);
            else await uploadIssueFiles(props.mutate,session,cmd.id,files,result.id);
          }catch{
            setError(t('บันทึกข้อความแล้ว แต่แนบไฟล์ไม่ครบ โปรดตรวจและแนบไฟล์ที่ขาดในรายละเอียด',
              'Saved, but some files failed to upload. Check the issue and attach missing files there.'));
          }
        }
        await reload();
        window.dispatchEvent(new Event('issues-changed'));
        return result;
      }catch(cause){
        if(cause instanceof ApiError&&[401,403,404,409].includes(cause.status))await reload();
        setError(cause instanceof Error?cause.message:t('บันทึกไม่สำเร็จ','Could not save'));
        return null;
      }finally{setSaving(false);}
    },
  };
  return settings?<Config ctx={ctx} key={view.config.version}/>:<Log ctx={ctx}/>;
}

function Log({ctx}:{ctx:IssueContext}){
  const {view,busy}=ctx;
  const {t}=useIssueText();
  const params=useSearchParams();
  const issueId=params?.get('issue')??'';
  const selected=view.issues.find(item=>item.id===issueId);
  const choices=[
    {id:'list',title:t('รายการ','List'),Icon:List},
    {id:'dashboard',title:t('ภาพรวม','Dashboard'),Icon:LayoutDashboard},
    {id:'kanban',title:t('กระดาน','Kanban'),Icon:Columns3},
    {id:'features',title:t('คำขอฟีเจอร์','Feature requests'),Icon:Lightbulb},
  ];
  const mode=choices.find(option=>option.id===params?.get('view'))?.id??'list';
  const [report,setReport]=useState(false),[filter,setFilter]=useState(emptyFilter),[drill,setDrill]=useState<Drill|null>(null);
  const visible=useMemo(()=>view.issues.filter(item=>matchIssue(item,mode==='features'?{...filter,type:''}:filter,ctx.session.actor.id)&&
    (mode!=='features'||item.feature)&&(!drill||mode!=='list'||drill.ids.has(item.id)))
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),[filter,view.issues,mode,drill,ctx.session.actor.id]);
  const inspect=(title:string,items:Issue[])=>{setDrill({title,ids:new Set(items.map(item=>item.id))});navigate('view','list');};
  return <div className="il-stack">
    <div className="il-between">
      <div className="il-segments" role="group" aria-label={t('มุมมองปัญหา','Issue views')}>
        {choices.map(({id,title,Icon})=><button type="button" key={id} aria-pressed={mode===id}
          onClick={()=>{setDrill(null);navigate('view',id);}}>
          <Icon size={15}/>{title}
        </button>)}
      </div>
      <div className="il-row">
        <button className="icon-button" aria-label={t('โหลดรายการใหม่','Refresh issues')} disabled={busy} onClick={ctx.reload}><RotateCw size={16}/></button>
        <button className="button primary" disabled={busy} onClick={()=>{ctx.clearError();setReport(true);}}>
          <Plus size={16}/>{t('แจ้งปัญหา','Report issue')}
        </button>
      </div>
    </div>
    {!report&&!selected&&<IssueAlert message={ctx.error}/>}
    {issueId&&!selected&&<p className="warning-banner">{t('ไม่พบรายการที่เข้าถึงได้','This issue is unavailable.')}{' '}
      <button className="text-link" onClick={()=>ctx.open('')}>{t('ปิด','Dismiss')}</button></p>}
    {view.transfers.map(row=><div className="panel il-box il-between" key={row.id}>
      <span>{t('คำขอโอน','Transfer request')} · {row.id} · {ctx.team(row.fromTeamId)} → {ctx.team(row.toTeamId)}</span>
      <div className="il-row">{[true,false].map(accept=><button key={String(accept)} className="button secondary small-button" disabled={busy}
        onClick={()=>void ctx.run({type:'issue.accept',id:row.id,version:row.version,accept})}>
        {accept?t('รับโอน','Accept'):t('ไม่รับโอน','Decline')}
      </button>)}</div>
    </div>)}
    <Filters ctx={ctx} filter={filter} features={mode==='features'} change={next=>{setDrill(null);setFilter(next);}}/>
    {drill&&mode==='list'&&<div className="il-row">
      <button className="button secondary small-button" onClick={()=>{setDrill(null);navigate('view','dashboard');}}>
        {drill.title} · {visible.length}<X size={13}/>
      </button>
    </div>}
    {mode==='dashboard'?<IssueDashboard items={visible} ctx={ctx} drill={inspect}/>:
      visible.length===0?<section className="panel"><Empty title={t('ยังไม่มีรายการในมุมมองนี้','No issues in this view')}
        description={t('ลองล้างตัวกรองหรือแจ้งปัญหาใหม่','Clear filters or submit a report.')}/></section>:
      mode==='kanban'?<IssueBoard items={visible} ctx={ctx}/>:<IssueList items={visible} ctx={ctx} features={mode==='features'}/>}
    {report&&<IssueReport ctx={ctx} feature={mode==='features'} close={()=>setReport(false)}
      show={id=>{setReport(false);navigate('issue',id);}}/>}
    {selected&&!report&&<IssueDetail ctx={ctx} key={selected.id} issue={selected}/>}
  </div>;
}

function Filters({ctx,filter,features,change}:{ctx:IssueContext;filter:IssueFilter;features:boolean;change:(f:IssueFilter)=>void}){
  const {t,label}=useIssueText();
  const {teams,filters}=ctx.view;
  const [saving,setSaving]=useState(false);
  const set=(key:keyof IssueFilter,value:string)=>change({...filter,[key]:value,name:''});
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const name=field(new FormData(e.currentTarget),'name');
    if(!name)return;
    const next={...filter,name};
    const result=await ctx.run({type:'issue.filters',version:ctx.view.filtersVersion,filters:[...filters.filter(row=>row.name!==name),next]});
    if(result){change(next);setSaving(false);}
  }
  return <section className="panel il-filters" aria-label={t('ตัวกรอง','Filters')}>
    <div className="il-between">
      <div className="il-scopes">
        {[
          ['',t('ทั้งหมด','All')],['mine',t('ฉันแจ้ง','My issues')],['assigned',t('มอบหมายให้ฉัน','Assigned to me')],
          ['awaiting',t('รอฉันดำเนินการ','Awaiting me')],['watching',t('ติดตามอยู่','Watching')],
        ].map(([key,name])=><button key={key} aria-pressed={filter.scope===key} onClick={()=>set('scope',key)}>{name}</button>)}
      </div>
      <div className="il-row">
        {filters.length>0&&<select aria-label={t('ตัวกรองที่บันทึก','Saved filters')} value={filter.name}
          onChange={e=>change(filters.find(row=>row.name===e.target.value)??emptyFilter)}>
          <option value="">{t('ตัวกรองที่บันทึก','Saved filters')}</option>
          {filters.map(row=><option key={row.name}>{row.name}</option>)}
        </select>}
        {filter.name&&<button className="icon-button" aria-label={t('ลบตัวกรองนี้','Delete saved filter')} disabled={ctx.busy} onClick={async()=>{
          const result=await ctx.run({type:'issue.filters',version:ctx.view.filtersVersion,filters:filters.filter(row=>row.name!==filter.name)});
          if(result)change(emptyFilter);
        }}><Trash2 size={15}/></button>}
        <button className="text-link" aria-expanded={saving} onClick={()=>setSaving(!saving)}><Bookmark size={15}/>{t('บันทึกตัวกรอง','Save filter')}</button>
      </div>
    </div>
    {saving&&<form className="il-row" onSubmit={save}>
      <input name="name" aria-label={t('ชื่อตัวกรอง','Filter name')} placeholder={t('ชื่อตัวกรอง','Filter name')} maxLength={60} defaultValue={filter.name} required/>
      <button className="button secondary small-button" disabled={ctx.busy}>{t('บันทึก','Save')}</button>
      <small>{t('ชื่อซ้ำจะแทนที่ตัวกรองเดิม','Matching names replace existing filters.')}</small>
    </form>}
    <div className="il-filter-grid">
      <input type="search" aria-label={t('ค้นหาปัญหา','Search issues')} placeholder={t('ค้นหาเลขที่ ชื่อ หรือเวอร์ชัน','Search ID, title or version')}
        value={filter.query} maxLength={180} onChange={e=>set('query',e.target.value)}/>
      <select aria-label={t('ทีม','Team')} value={filter.teamId} onChange={e=>set('teamId',e.target.value)}>
        <option value="">{t('ทุกทีม','All teams')}</option>{teams.map(team=><option key={team.id} value={team.id}>{team.name}</option>)}
      </select>
      <select aria-label={t('ประเภท','Type')} disabled={features} value={features?'FEATURE_REQUEST':filter.type} onChange={e=>set('type',e.target.value)}>
        <option value="">{t('ทุกประเภท','All types')}</option>{ISSUE_TYPES.map(code=><option key={code} value={code}>{label(code)}</option>)}
      </select>
      <select aria-label={t('ความรุนแรง','Severity')} value={filter.severity} onChange={e=>set('severity',e.target.value)}>
        <option value="">{t('ทุกระดับ','All severities')}</option>{ISSUE_SEVERITIES.map(code=><option key={code} value={code}>{label(code)}</option>)}
      </select>
      <select aria-label={t('สถานะ','Status')} value={filter.status} onChange={e=>set('status',e.target.value)}>
        <option value="">{t('ทุกสถานะ','All statuses')}</option>{ISSUE_STATUSES.map(code=><option key={code} value={code}>{label(code)}</option>)}
      </select>
      <button className="text-link" onClick={()=>change(emptyFilter)}>{t('ล้าง','Clear')}</button>
    </div>
  </section>;
}

function Config({ctx}:{ctx:IssueContext}){
  const {t,label,duration}=useIssueText();
  const {config,teams,canConfigure,fileStorage}=ctx.view;
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const data=new FormData(e.currentTarget);
    const limits=Object.fromEntries(ISSUE_SEVERITIES.map(code=>[code,{
      ackMinutes:Number(data.get(code+'Ack')),resolutionMinutes:Number(data.get(code+'Fix')),
    }])) as IssueConfig['limits'];
    await ctx.run({type:'issue.config',version:config.version,limits,defaultTeamId:field(data,'team'),reason:field(data,'reason')});
  }
  return <form className="panel il-box il-stack" onSubmit={submit}>
    <h2>{t('ตั้งค่าปัญหา','Issue configuration')}</h2>
    <p>{t('ทีม PM รับเรื่องปฏิบัติการ ผู้ดูแลพื้นที่ทำงานรับข้อผิดพลาดและคำขอฟีเจอร์เพื่อจัดสรรงาน',
      'Team PMs triage operations. Workspace admins route bugs and feature requests.')}</p>
    <fieldset disabled={ctx.busy||!canConfigure} className="il-stack">
      <Field label={t('ทีมเริ่มต้น','Default team')}><select name="team" defaultValue={config.defaultTeamId}>
        <option value="">{t('ตามทีมของผู้แจ้ง','Use reporter’s team')}</option>
        {teams.filter(team=>team.active).map(team=><option value={team.id} key={team.id}>{team.name}</option>)}
      </select></Field>
      <h3>{t('ตั้งค่า SLA','SLA configuration')}</h3>
      <p>{t('นับนาทีทำงานตามปฏิทิน SmartKPI เวลาไทย 08:00–12:00 และ 13:00–17:00 สำหรับคำขอฟีเจอร์จะนับถึงการตัดสินใจ',
        'Working minutes follow the SmartKPI calendar, 08:00–12:00 and 13:00–17:00 Bangkok time. Feature requests are timed to decision.')}</p>
      {ISSUE_SEVERITIES.map(code=><div className="il-limit" key={code}><strong>{label(code)}</strong>
        <Field label={t('รับเรื่อง (นาที)','Acknowledge (min)')} hint={duration(config.limits[code].ackMinutes)}>
          <input type="number" name={code+'Ack'} min={1} max={96000} required defaultValue={config.limits[code].ackMinutes}/>
        </Field>
        <Field label={t('แก้ไข (นาที)','Resolve (min)')} hint={duration(config.limits[code].resolutionMinutes)}>
          <input type="number" name={code+'Fix'} min={1} max={96000} required defaultValue={config.limits[code].resolutionMinutes}/>
        </Field>
      </div>)}
      {canConfigure&&<>
        <p>{t('พื้นที่ไฟล์แนบ','File storage')} · {fileStorage?.enabled?t('ใช้งานได้','Available'):t('ใช้ลิงก์แทน','Links only')}
          {fileStorage?.remainingBytes!==undefined&&' · '+(fileStorage.remainingBytes/1048576).toFixed(1)+' MB'}</p>
        <Reason/><IssueAlert message={ctx.error}/>
        <div><button className="button primary">{t('บันทึกการตั้งค่า','Save issue settings')}</button></div>
      </>}
    </fieldset>
  </form>;
}
