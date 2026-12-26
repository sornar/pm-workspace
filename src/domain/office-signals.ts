import type {OverviewPage} from './overview-view.ts';
import type {Task} from './model.ts';
import type {KpiPeriodCard,KpiPeriodDetail,KpiPeriodRow} from './kpi-period-view.ts';
import {formatKpiNumber,sameKpiQuantity,scoreKpi} from './kpi-period-calculations.ts';
import type {KpiExact} from './kpi-period-model.ts';

export function officeSignals(overview:OverviewPage,items:readonly Task[]){
 const active=overview.projects.filter(p=>!p.project.archived);
 const blocked=overview.workstreams.reduce((sum,w)=>sum+w.blocked,0);
 const riskProjects=active.filter(p=>p.tracking.overdue>0||p.tracking.blocked>0);
 const streams=new Set(overview.workstreams.map(w=>w.id));
 const bau=items.filter(task=>streams.has(task.workstream)&&task.workType==='BAU'&&task.status!=='DONE'&&task.status!=='CANCELLED');
 return {active,blocked,riskProjects,bau};
}

function publishedScore(row:KpiPeriodRow){
 const result=row.accepted&&!row.excluded?scoreKpi(row.aggregate,row.target,row.direction):null;
 const exact=result?.exact??null;
 if(!exact)return {score:null,exact,band:'UNSCORED' as const,label:'—'};
 // Never round a just-below-target result up into the met group.
 const below=BigInt(exact.numerator)<100n*BigInt(exact.denominator);
 const label=formatKpiNumber(exact);
 const displayed=below&&label==='100.00'?'<100.00':label==='0.00'&&exact.numerator!=='0'?'<0.01':label;
 return {score:result!.score,exact,band:below?'BELOW' as const:'MET' as const,label:displayed+'%'};
}

// The list and its detail can straddle a new publication. Never attach
// old counts to a newer revision, or compare an unrelated response.
export function publicationFor(card:KpiPeriodCard|undefined,detail:KpiPeriodDetail|null){
 return card&&detail&&detail.id===card.id&&detail.teamId===card.teamId&&
  detail.periodSchemeId===card.periodSchemeId&&detail.period.month===card.period.month&&
  detail.publishedRevision===card.publishedRevision&&detail.published?.revision===card.publishedRevision
  ?detail:null;
}
export const performanceBands=['BELOW','MET','UNSCORED'] as const;
export type PerformanceBand=typeof performanceBands[number];
export type PerformanceFilter=PerformanceBand|'ALL';
export function publishedPerformance(period:KpiPeriodDetail,previous?:KpiPeriodDetail){
 const publication=period.published;
 if(!publication||publication.revision!==period.publishedRevision)return [];
 const comparable=previous&&previous.period.month<period.period.month&&previous.teamId===period.teamId&&
  previous.periodSchemeId===period.periodSchemeId&&previous.published?.revision===previous.publishedRevision&&
  previous.published?.formulaVersion===publication.formulaVersion?previous.published.rows:[];
 return publication.rows.map(row=>{
  const prior=comparable.find(p=>p.kpiId===row.kpiId&&p.definitionVersion===row.definitionVersion&&
   p.aggregation===row.aggregation&&p.direction===row.direction&&p.unit===row.unit&&sameKpiQuantity(p.target,row.target));
  const current=publishedScore(row),past=prior?publishedScore(prior):null;
  return {row,score:current.score,before:past?.score??null,band:current.band,below:current.band==='BELOW',
   scoreLabel:current.label,beforeLabel:past?.label??'—',delta:pointChange(current.exact,past?.exact??null)};
 }).sort((a,b)=>Number(b.below)-Number(a.below));
}

type Performance=ReturnType<typeof publishedPerformance>[number];
export function performanceBreakdown(rows:readonly Performance[]){
 const counts:Record<PerformanceBand,number>={BELOW:0,MET:0,UNSCORED:0};
 for(const row of rows)counts[row.band]++;
 return counts;
}
// The score already accounts for direction. Differences are percentage
// points and exist only for two comparable, scored publications.
function pointChange(now:KpiExact|null,prior:KpiExact|null){
 if(!now||!prior)return null;
 const a=BigInt(now.denominator),b=BigInt(prior.denominator);
 const difference=BigInt(now.numerator)*b-BigInt(prior.numerator)*a;
 if(difference===0n)return '0.00';
 const amount=formatKpiNumber({numerator:String(difference<0n?-difference:difference),denominator:String(a*b)});
 return (difference<0n?'-':'+')+(amount==='0.00'?'<0.01':amount);
}
