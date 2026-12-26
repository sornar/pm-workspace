import type {OverviewPage,OverviewTaskSummary} from './overview-view.ts';
import type {TeamDefinition} from './model.ts';
import {isOpen} from './selectors.ts';
export interface WorkMapProject {id:string;name:string|null;kind:'project'|'routine'|'unavailable';teamReview?:boolean;tasks:OverviewTaskSummary[];}
export interface WorkMapTeam {id:string;name:string;projects:WorkMapProject[];}
/** Presentation grouping only. Inputs must come from the current server-authorized read models. */
export function groupWorkMap(overview:Pick<OverviewPage,'workstreams'|'projects'>,tasks:readonly OverviewTaskSummary[],teams:readonly Pick<TeamDefinition,'id'|'name'>[]):WorkMapTeam[]{
 const streams=new Map(overview.workstreams.map(row=>[row.id,row])),projects=new Map(overview.projects.map(row=>[row.project.id,row]));
 const groups=new Map<string,WorkMapTeam>();
 for(const source of tasks){
  const stream=streams.get(source.workstream);if(!stream||!isOpen(source))continue;
  let team=groups.get(stream.teamId);if(!team){team={id:stream.teamId,name:teams.find(row=>row.id===stream.teamId)?.name??stream.name,projects:[]};groups.set(team.id,team);}
  const projectId=source.projectId||'__routine__';let project=team.projects.find(row=>row.id===projectId);
  if(!project){
   const fact=projects.get(source.projectId);
   project={id:projectId,name:fact?.project.title??null,kind:!source.projectId?'routine':fact?'project':'unavailable',
    teamReview:fact?.reviewTeamIds?.includes(team.id)??false,tasks:[]};
   team.projects.push(project);
  }
  const {id,title,status,priority,dueDate,ownerId,projectId:assignedProject,workstream,requiresReview}=source;
  project.tasks.push({id,title,status,priority,dueDate,ownerId,projectId:assignedProject,workstream,requiresReview});
 }
 return [...groups.values()];
}

export interface WorkplaceWorker {key:string;ownerId:string;name:string|null;teamId:string;teamName:string;status:OverviewTaskSummary['status'];projects:Pick<WorkMapProject,'id'|'name'|'kind'>[];tasks:OverviewTaskSummary[];}
/** Presentation from the authorized page only; this is never a presence or productivity signal. */
export function workplaceWorkers(groups:readonly WorkMapTeam[],members:readonly {id:string;name:string}[]):WorkplaceWorker[]{
 const names=new Map(members.map(member=>[member.id,member.name])),workers=new Map<string,WorkplaceWorker>();
 const rank={BLOCKED:0,IN_REVIEW:1,IN_PROGRESS:2,NOT_STARTED:3,DONE:4,CANCELLED:5};
 for(const team of groups)for(const project of team.projects)for(const task of project.tasks){
  const key=JSON.stringify([team.id,task.ownerId]);let worker=workers.get(key);
  if(!worker){worker={key,ownerId:task.ownerId,name:names.get(task.ownerId)??null,teamId:team.id,teamName:team.name,status:task.status,projects:[],tasks:[]};workers.set(key,worker);}
  if(!worker.projects.some(row=>row.id===project.id))worker.projects.push({id:project.id,name:project.name,kind:project.kind});
  worker.tasks.push(task);if(rank[task.status]<rank[worker.status])worker.status=task.status;
 }
 return [...workers.values()];
}
export function workplaceLayout(workers:readonly WorkplaceWorker[]){
 if(!workers.length)return {width:0,depth:0,zones:[]};
 const teams=[...new Set(workers.map(worker=>worker.teamId))].map(id=>{
  const members=workers.filter(worker=>worker.teamId===id),columns=members.length===1?1:members.length<=4?2:3,rows=Math.ceil(members.length/columns);
  return {id,workers:members,columns,rows,width:Math.max(5,columns*2.65+.8),depth:Math.max(5.1,rows*2.65+1.4)};
 });
 const columns=Math.min(3,Math.ceil(Math.sqrt(teams.length))),rows=Math.ceil(teams.length/columns),cellWidth=Math.max(...teams.map(team=>team.width))+.55,cellDepth=Math.max(...teams.map(team=>team.depth))+.55;
 return {width:columns*cellWidth+.05,depth:rows*cellDepth+.05,zones:teams.map((team,index)=>({...team,x:(index%columns-(columns-1)/2)*cellWidth,z:(Math.floor(index/columns)-(rows-1)/2)*cellDepth}))};
}
export function workplacePose(status:OverviewTaskSummary['status'],seconds:number,seed:number){
 const phase=(seconds+seed*2.7)%16,walking=status==='IN_PROGRESS'&&phase>=7&&phase<12,travel=walking?Math.sin((phase-7)/5*Math.PI):0;
 // An L-shaped aisle keeps the illustrative walk outside the desk.
 const x=Math.min(1,travel*2)*1.15,z=-Math.max(0,travel*2-1)*.8,outward=phase<9.5;
 return {walking,x,z,yaw:walking?(travel<.5?(outward?Math.PI/2:-Math.PI/2):(outward?Math.PI:0)):Math.PI,arm:status==='BLOCKED'?-2.1:status==='IN_REVIEW'?-.9:walking?Math.sin(seconds*7)*.5:-.7+Math.sin(seconds*9+seed)*.08,step:walking?Math.sin(seconds*7)*.55:0};
}
