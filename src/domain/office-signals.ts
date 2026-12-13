import type {OverviewPage} from './overview-view.ts';
import type {Task} from './model.ts';
import type {KpiPeriodDetail,KpiPeriodRow} from './kpi-period-view.ts';
import {scoreKpi} from './kpi-period-calculations.ts';

export function officeSignals(overview:OverviewPage,items:readonly Task[]){
 const active=overview.projects.filter(p=>!p.project.archived);
 const blocked=overview.workstreams.reduce((sum,w)=>sum+w.blocked,0);
 const riskProjects=active.filter(p=>p.tracking.overdue>0||p.tracking.blocked>0);
 const streams=new Set(overview.workstreams.map(w=>w.id));
 const bau=items.filter(task=>streams.has(task.workstream)&&task.workType==='BAU'&&task.status!=='DONE'&&task.status!=='CANCELLED');
 return {active,blocked,riskProjects,bau};
}

function publishedScore(row:KpiPeriodRow){
 return row.accepted&&!row.excluded?scoreKpi(row.aggregate,row.target,row.direction).score:null;
}

export function publishedPerformance(period:KpiPeriodDetail,previous?:KpiPeriodDetail){
 const publication=period.published;
 if(!publication||publication.revision!==period.publishedRevision)return [];
 const comparable=previous&&previous.period.month<period.period.month&&previous.teamId===period.teamId&&
  previous.periodSchemeId===period.periodSchemeId&&previous.published?.revision===previous.publishedRevision&&
  previous.published?.formulaVersion===publication.formulaVersion?previous.published.rows:[];
 return publication.rows.map(row=>{
  const prior=comparable.find(p=>p.kpiId===row.kpiId&&p.definitionVersion===row.definitionVersion&&
   p.aggregation===row.aggregation&&p.direction===row.direction&&p.unit===row.unit&&p.target===row.target);
  const score=publishedScore(row),before=prior?publishedScore(prior):null;
  return {row,score,before,below:score!==null&&score<100};
 }).sort((a,b)=>Number(b.below)-Number(a.below));
}
