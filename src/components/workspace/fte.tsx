'use client';
import {useEffect,useMemo,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {ChevronLeft,ChevronRight,ChevronDown,RefreshCw} from 'lucide-react';
import type {ViewProps} from './shared';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import {WORK_TYPES,type WorkType} from '@/domain/model';
import {FteCapacityBoard,type FteSummaryView} from './fte-capacity-board';
import {FteMemberDetail} from './fte-member-detail';
import {FteRequests,FteReviews} from './fte-reviews';
import {ExportControl} from './data-transfer';
import {SavedViews} from './saved-views';
import {clientCanReviewMember,clientWorkspaceAdmin} from '@/lib/access-client';

const shiftWeek=(week:string,days:number)=>{const date=new Date(week+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);};
type Section='overview'|'plan'|'actual'|'requests'|'reviews';
type ActualDetailRow={date:string;member:string;workType:WorkType;taskId:string;task:string;project:string;taskPlannedStart:string;taskDue:string;taskWorkStarted:string;taskWorkFinished:string;taskClosedAt:string;role:string;entryMode:string;start:string;end:string;elapsed:number|null;creditedHours:number;note:string;approvalStatus:string;};
// Export field names stay stable for downstream integrations. UI labels are localized.
const weeklyHeaders=['Week','Member','Team','Capacity','BAU Actual','BAU Plan','Project Actual','Project Plan','ADHOC Actual','ADHOC Plan','Total Actual','Total Plan','Plan FTE','Actual FTE','Utilization','Utilization Basis'];
const actualHeaders=['Date','Member','Work Type','Task ID','Task','Project','Task Planned Start','Task Due','Task Work Started','Task Work Finished','Task Closed At','Role','Entry Mode','Start','End','Elapsed','Credited Hours','Note','Approval Status'];

export function FteWorkspace({data,session,mutate,busy}:ViewProps){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en,params=useSearchParams(),workspaceAdmin=clientWorkspaceAdmin(data,session),canReviewOthers=workspaceAdmin||(data.access?.manageableTeamIds?.length??0)>0;
 const currentWeek=useMemo(()=>bangkokWeekStart(new Date()),[]);
 const requestedSection=params?.get('section'),section:Section=requestedSection&&['plan','actual','requests','reviews'].includes(requestedSection)?requestedSection as Section:'overview';
 const requestedWeek=params?.get('week')??'';
 const validWeek=/^\d{4}-\d{2}-\d{2}$/.test(requestedWeek)&&Number.isFinite(Date.parse(requestedWeek+'T00:00:00Z'))&&new Date(requestedWeek+'T00:00:00Z').toISOString().slice(0,10)===requestedWeek;
 const week=validWeek?bangkokWeekStart(requestedWeek):currentWeek,team=params?.get('team')??'',workstream=params?.get('workstream')??'',member=params?.get('member')??'',workType=params?.get('workType')??'';
 const fteSavedParams=Object.fromEntries(Object.entries({...((section!=='overview')?{section}:{}),...((week!==currentWeek)?{week}:{}),team,workstream,member,workType}).filter(([,value])=>Boolean(value))) as Record<string,string>;
 const applySavedFte=(saved:Record<string,string>)=>{const url=new URL(window.location.href);for(const key of ['section','week','team','workstream','member','workType'])url.searchParams.delete(key);for(const [key,value] of Object.entries(saved))if(value)url.searchParams.set(key,value);window.history.replaceState(null,'',url.pathname+url.search+url.hash);};
 const [summary,setSummary]=useState<FteSummaryView|null>(null),[loadedKey,setLoadedKey]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState('');
 const [selectedMember,setSelectedMember]=useState<string|null>(null),[memberTab,setMemberTab]=useState<'plan'|'actual'>('plan'),[revision,setRevision]=useState(0),[advancedOpen,setAdvancedOpen]=useState(Boolean(workstream||workType));
 const setParams=(values:Record<string,string>,push=false)=>{const url=new URL(window.location.href);for(const [key,value] of Object.entries(values)){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}window.history[push?'pushState':'replaceState'](null,'',url.pathname+url.search+url.hash);};
 const setWeek=(value:string)=>setParams({week:value||currentWeek});
 const setTeam=(value:string)=>setParams({team:value,...(workstream&&value&&!data.workstreams.some(row=>row.id===workstream&&row.teamId===value)?{workstream:''}:{})});
 const query=new URLSearchParams({weekStart:week});if(team)query.set('team',team);if(workstream)query.set('workstream',workstream);if(member)query.set('member',member);if(workType)query.set('workType',workType);
 const queryKey=query.toString();
 useEffect(()=>{if(workstream||workType)setAdvancedOpen(true);},[workstream,workType]);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setError('');
  api<FteSummaryView>('/api/fte/summary?'+queryKey,{signal:controller.signal}).then(result=>{if(!controller.signal.aborted){setSummary(result);setLoadedKey(queryKey);}}).catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not load FTE summary');}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[queryKey,revision,data]);
 const currentSummary=!loading&&!error&&loadedKey===queryKey?summary:null;
 const workstreams=data.workstreams.filter(row=>!team||row.teamId===team);
 const chooseSection=(value:Section)=>setParams({section:value==='overview'?'':value},true);
 useEffect(()=>{if(section==='plan'||section==='actual'){setMemberTab(section);setSelectedMember(session.actor.id);}else setSelectedMember(null);},[section,session.actor.id]);
 const changed=()=>setRevision(value=>value+1);
 const weeklyRows=()=>currentSummary?.rows.map(row=>({
  Week:currentSummary.weekStart,Member:row.memberName,Team:row.teamIds.map(id=>data.teams.find(item=>item.id===id)?.name??id).join(' / '),Capacity:row.capacityHours,
  'BAU Actual':row.actual.BAU,'BAU Plan':row.plan.BAU,'Project Actual':row.actual.PROJECT,'Project Plan':row.plan.PROJECT,'ADHOC Actual':row.actual.ADHOC,'ADHOC Plan':row.plan.ADHOC,'Total Actual':row.actual.total,'Total Plan':row.plan.total,'Plan FTE':row.planFte,'Actual FTE':row.actualFte,Utilization:row.utilization,'Utilization Basis':row.utilizationBasis
 }))??[];
 const actualRows=async()=>{const value=new URLSearchParams(queryKey);if(!canReviewOthers)value.set('member',session.actor.id);const rows=await api<ActualDetailRow[]>('/api/fte/actual-detail?'+value.toString());return rows.map(row=>({'Date':row.date,'Member':row.member,'Work Type':row.workType,'Task ID':row.taskId,'Task':row.task,'Project':row.project,'Task Planned Start':row.taskPlannedStart,'Task Due':row.taskDue,'Task Work Started':row.taskWorkStarted,'Task Work Finished':row.taskWorkFinished,'Task Closed At':row.taskClosedAt,'Role':row.role,'Entry Mode':row.entryMode,'Start':row.start,'End':row.end,'Elapsed':row.elapsed,'Credited Hours':row.creditedHours,'Note':row.note,'Approval Status':row.approvalStatus}));};
 const advancedCount=Number(Boolean(workstream))+Number(Boolean(workType));
 const clearFilters=()=>setParams({team:'',member:'',workstream:'',workType:''});
 return <div className="fte-workspace">
  <section className="panel fte-controls">
   <div className="fte-tabs" aria-label={t('ส่วน FTE','FTE sections')}>{(['overview','plan','actual','requests','reviews'] as Section[]).map(value=><button key={value} aria-pressed={section===value} onClick={()=>chooseSection(value)}>{({overview:t('ภาพรวม','Overview'),plan:t('แผนของฉัน','My Plan'),actual:t('ใช้จริง','Actual'),requests:t('คำขอ','Requests'),reviews:t('การตรวจ','Reviews')})[value]}</button>)}<SavedViews surface="fte" currentParams={fteSavedParams} applyParams={applySavedFte} mutate={mutate} busy={busy}/></div>
   <div className="fte-filter-grid fte-filter-primary">
    <div className="fte-week-control"><button className="icon-button" aria-label={t('สัปดาห์ก่อนหน้า','Previous week')} onClick={()=>setWeek(shiftWeek(week,-7))}><ChevronLeft size={17}/></button><label>{t('สัปดาห์','Week')}<input aria-label={t('สัปดาห์','Week')} type="date" value={week} onChange={event=>setWeek(event.target.value?bangkokWeekStart(event.target.value):currentWeek)}/></label><button className="icon-button" aria-label={t('สัปดาห์ถัดไป','Next week')} onClick={()=>setWeek(shiftWeek(week,7))}><ChevronRight size={17}/></button><button className="button secondary small-button" onClick={()=>setWeek(currentWeek)}>{t('สัปดาห์ปัจจุบัน','Current week')}</button></div>
    <label>{t('ทีม','Team')}<select value={team} onChange={event=>setTeam(event.target.value)}><option value="">{t('ทุกทีม','All teams')}</option>{data.teams.filter(row=>row.active||row.id===team).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
    <label>{t('สมาชิก','Member')}<select value={member} onChange={event=>setParams({member:event.target.value})}><option value="">{t('สมาชิกทั้งหมด','All members')}</option>{(summary?.memberOptions??[]).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}{member&&!summary?.memberOptions.some(row=>row.id===member)&&<option value={member}>{data.members.find(row=>row.id===member)?.name??member}</option>}</select></label>
   </div>
   <details className="fte-advanced-filters" open={advancedOpen} onToggle={event=>setAdvancedOpen(event.currentTarget.open)}><summary>{t('ตัวกรองเพิ่มเติม','More filters')}{advancedCount>0&&<span className="count-pill">{advancedCount}</span>}<ChevronDown className="disclosure-chevron" size={16} aria-hidden="true"/></summary><div className="fte-advanced-filter-grid"><label>{t('กลุ่มงาน','Workstream')}<select value={workstream} onChange={event=>setParams({workstream:event.target.value})}><option value="">{t('ทุกกลุ่มงาน','All workstreams')}</option>{workstreams.filter(row=>row.active!==false||row.id===workstream).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label>{t('ประเภทงาน','Work Type')}<select value={workType} onChange={event=>setParams({workType:event.target.value})}><option value="">{t('ทุกประเภทงาน','All work types')}</option>{WORK_TYPES.map(value=><option key={value} value={value}>{value}</option>)}</select></label>{(team||member||workstream||workType)&&<button type="button" className="button secondary small-button" onClick={clearFilters}>{t('ล้างตัวกรอง','Clear filters')}</button>}</div></details>
  </section>
  {requestedWeek&&!validWeek&&<p className="warning-banner" role="status">{t('วันที่ในลิงก์ไม่ถูกต้อง แสดงสัปดาห์ปัจจุบันแทน','The link contains an invalid date. Showing the current week instead.')}</p>}
  {error&&<div className="error-banner" role="alert"><span>{error}</span><button className="button secondary" onClick={changed} aria-label={t('ลองโหลดสรุป FTE อีกครั้ง','Retry FTE summary')}><RefreshCw size={16}/>{t('ลองอีกครั้ง','Retry')}</button>{(team||member||workstream||workType)&&<button className="button secondary" onClick={clearFilters}>{t('ล้างตัวกรอง','Clear filters')}</button>}</div>}
  {section==='requests'&&<FteRequests key={`${session.actor.id}:${week}`} data={data} session={session} mutate={mutate} busy={busy} weekStart={week} memberOptions={currentSummary?.memberOptions??[]} onChanged={changed}/>}
  {section==='reviews'&&<FteReviews key={`${session.actor.id}:${week}`} data={data} session={session} mutate={mutate} busy={busy} weekStart={week} onChanged={changed}/>}
  {section!=='requests'&&section!=='reviews'&&<>{loading&&<div className="panel fte-loading" role="status">{t('กำลังโหลด FTE…','Loading FTE…')}</div>}{currentSummary&&<FteCapacityBoard summary={currentSummary} onMember={id=>{setMemberTab('plan');setSelectedMember(id);}} canOpenMember={id=>clientCanReviewMember(data,session,id)}/>}</>}
  <details className="panel fte-reporting-disclosure"><summary>{t('ส่งออกรายงาน','Export reports')}<ChevronDown className="disclosure-chevron" size={16} aria-hidden="true"/></summary><section className="fte-reporting" aria-label={t('ส่งออกรายงาน FTE','FTE reporting exports')}><div><strong>{t('สรุปสมาชิกรายสัปดาห์','Weekly Member Summary')}</strong><span>{t('ใช้ตัวกรองปัจจุบัน · ความจุและชั่วโมงรายสมาชิก','Current filters · aggregate member capacity and effort')}</span><ExportControl name="fte-weekly-member-summary" rows={weeklyRows()} headers={weeklyHeaders} disabled={!currentSummary}/></div><div><strong>{t('รายละเอียดใช้จริง','Actual Detail')}</strong><span>{canReviewOthers?t('ใช้ตัวกรองปัจจุบัน · รายละเอียดชั่วโมงที่นับตามขอบเขตสิทธิ์','Current filters · credited ledger detail within your access scope'):t('ใช้ตัวกรองปัจจุบัน · รายการใช้จริงของคุณ','Current filters · your credited Actual entries only')}</span><ExportControl name="fte-actual-detail" loadRows={actualRows} headers={actualHeaders} disabled={loading||!!error}/></div></section></details>
  {selectedMember&&<FteMemberDetail key={`${selectedMember}:${week}`} data={data} session={session} mutate={mutate} busy={busy} memberId={selectedMember} weekStart={week} initialTab={memberTab} onClose={()=>{if(busy)return;setSelectedMember(null);if(section==='plan'||section==='actual')chooseSection('overview');}} onChanged={changed}/>}
 </div>;
}
