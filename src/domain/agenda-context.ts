import type {WorkplaceWorker} from './work-map.ts';
import type {FteSummaryFilters} from './fte-view.ts';
import type {CapacityStatus} from './fte-model.ts';
import type {OutcomePortfolioItem} from './outcome-view.ts';
import {capacityStatus} from './fte-calculations.ts';

// This view contains no task descriptions, delivery history, private member IDs
// or related records outside the current authorized map selection.
export interface AgendaContext {
 taskId:string;
 team:string;
 teamFilter:string;
 projectId:string|null;
 owner:{id:string;name:string}|null;
}

export function agendaContext(workers:readonly WorkplaceWorker[],taskId:string,teamFilter:string):AgendaContext|null{
 let context:AgendaContext|null=null;
 for(const worker of workers){
  if(teamFilter&&worker.teamId!==teamFilter)continue;
  for(const task of worker.tasks){
   if(task.id!==taskId)continue;
   if(context||task.ownerId!==worker.ownerId)return null;
   const project=worker.projects.find(p=>p.id===task.projectId);
   context={taskId,team:worker.teamName,teamFilter,
    owner:worker.name&&worker.ownerId?{id:worker.ownerId,name:worker.name}:null,
    projectId:project?.kind==='project'&&project.name?project.id:null};
  }
 }
 return context;
}

interface Week {
 weekStart:string;
 filters?:FteSummaryFilters;
 filteredUtilization:boolean;
 rows:ReadonlyArray<{
  memberId:string;
  plan:{total:number};
  actual:{total:number};
  capacityHours:number|null;
  utilizationBasis:'PLAN'|'ACTUAL'|null;
  utilization:number|null;
  status:CapacityStatus|null;
 }>;
}

// The denominator remains full-week capacity even when hours are limited to one team.
// Do not synthesize a zero, a status, or an available-hours recommendation for missing data.
export function ownerWeek(summary:Week|null,{owner,teamFilter}:AgendaContext,weekStart:string){
 if(!owner||!summary||summary.weekStart!==weekStart||!summary.filters
  ||summary.filteredUtilization!==Boolean(teamFilter)||(summary.filters.teamId??'')!==teamFilter
  ||Object.keys(summary.filters).some(k=>k!=='teamId'))return null;
 const rows=summary.rows.filter(row=>row.memberId===owner.id);
 if(rows.length!==1)return null;
 const row=rows[0];
 const {capacityHours:capacity,utilizationBasis:basis,utilization,status}=row;
 const planned=row.plan.total,actual=row.actual.total;
 if(![planned,actual,capacity??0].every(n=>Number.isFinite(n)&&n>=0))return null;
 if(capacity===null||capacity===0){
  if(basis!==null||utilization!==null||status!==null)return null;
 }else if(basis!==(actual>0?'ACTUAL':'PLAN')||utilization===null||!Number.isFinite(utilization)
  ||Math.abs(utilization-(actual>0?actual:planned)/capacity)>1e-8||status!==capacityStatus(utilization))return null;
 const params=new URLSearchParams({week:weekStart,member:owner.id});
 if(teamFilter)params.set('team',teamFilter);
 return {planned,actual,capacity,basis,utilization,status,href:'/fte?'+params};
}

type Link=OutcomePortfolioItem['links'][number];
type Indicator=Pick<OutcomePortfolioItem,'kpiId'|'availability'>&{
 kpi:Pick<NonNullable<OutcomePortfolioItem['kpi']>,'id'|'name'|'teamId'>|null;
 links:ReadonlyArray<{link:Pick<Link['link'],'targetKind'|'targetId'>;target:Pick<NonNullable<Link['target']>,'kind'|'id'>|null}>;
};

// The outcomes endpoint also returns other links to the same KPI. Only an explicit
// edge to this task or its visible project is relevant. Never copy the whole response.
export function linkedIndicators(items:readonly Indicator[],context:AgendaContext){
 const result=new Map<number,{id:number;name:string;via:'task'|'project'}>();
 for(const {kpiId,kpi,links,availability} of items){
  if(!kpi||availability!=='AVAILABLE'||kpi.id!==kpiId||!Number.isSafeInteger(kpiId)||kpiId<1
   ||(context.teamFilter&&kpi.teamId!==context.teamFilter))continue;
  for(const {link,target} of links){
   if(!target||link.targetKind!==target.kind||link.targetId!==target.id)continue;
   if(target.kind==='task'?target.id!==context.taskId:target.id!==context.projectId)continue;
   if(result.get(kpi.id)?.via!=='task')result.set(kpi.id,{id:kpi.id,name:kpi.name,via:target.kind});
  }
 }
 return [...result.values()].sort((a,b)=>Number(b.via==='task')-Number(a.via==='task'));
}
