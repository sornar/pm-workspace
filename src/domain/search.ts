import type {KpiRow} from '../../server/kpi-store.ts';
import type {Member,State} from './model.ts';
import {getGovernance} from './governance.ts';
import {planningData} from './planning-selectors.ts';
import {signupStatus} from './registration.ts';
import {getWorkstreams} from './workstreams.ts';
import {actorScope as deriveActorScope,accessEnforced,can,canReadMember,canReadProject,canReadTask,workspaceAdmin,type ActorScope} from './access.ts';

export type SearchEntityKind='kpi'|'task'|'project'|'member'|'workstream'|'governance'|'planning';
export interface SearchResult {id:string;kind:SearchEntityKind;title:string;subtitle:string;href:string;}

const href={
 task:(id:string)=>'/tasks?task='+encodeURIComponent(id),
 project:(id:string)=>'/tasks?project='+encodeURIComponent(id),
 member:(id:string)=>'/fte?member='+encodeURIComponent(id),
 workstream:(id:string)=>'/tasks?workstream='+encodeURIComponent(id),
 governance:(id:string)=>'/governance?record='+encodeURIComponent(id),
 template:(id:string)=>'/projects?section=templates&template='+encodeURIComponent(id),
 plan:(id:string)=>'/projects?section=plans&plan='+encodeURIComponent(id),
};

type Ranked=SearchResult&{rank:number};
const normalized=(value:unknown)=>String(value??'').trim().toLocaleLowerCase();
function candidate(row:SearchResult,q:string,secondary:string[]):Ranked|null {
 const title=normalized(row.title),id=normalized(row.id);
 const rank=id===q||title===q?0:title.startsWith(q)?1:title.includes(q)?2:[id,...secondary.map(normalized)].some(value=>value.includes(q))?3:-1;
 return rank<0?null:{...row,rank};
}

export function searchWorkspace(state:State,actor:Member,q:string,limit:number,kpis:readonly KpiRow[]=[],actorScope?:ActorScope):SearchResult[] {
 const query=normalized(q);if(!query||limit<1)return [];
 const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state),admin=workspaceAdmin(scope);
 const rows:Ranked[]=[],add=(row:SearchResult,secondary:string[])=>{const value=candidate(row,query,secondary);if(value)rows.push(value);};
 for(const task of state.tasks)if(!enforced||canReadTask(state,scope,task))add({id:task.id,kind:'task',title:task.title,subtitle:[task.status,task.workstream].filter(Boolean).join(' · '),href:href.task(task.id)},[task.description,task.workstream,task.ownerId,task.projectId]);
 for(const project of state.projects)if(!project.archived&&(!enforced||canReadProject(state,scope,project)))add({id:project.id,kind:'project',title:project.title,subtitle:project.ownerId,href:href.project(project.id)},[project.description,project.ownerId]);
 for(const member of state.members){
  if(!member.active)continue;
  if(enforced&&!canReadMember(state,scope,member.id))continue;
  const signup=signupStatus(state,member.id);
  if((enforced?!admin:actor.role!=='PM')&&(signup==='pending'||signup==='rejected'))continue;
  add({id:member.id,kind:'member',title:member.name,subtitle:member.email,href:href.member(member.id)},[member.email,member.role]);
 }
 for(const workstream of getWorkstreams(state))if(workstream.active!==false&&(!enforced||scope.workspaceRole==='WORKSPACE_ADMIN'||scope.visibleTeamIds.has(workstream.teamId)))add({id:workstream.id,kind:'workstream',title:workstream.name,subtitle:workstream.description,href:href.workstream(workstream.id)},[workstream.description,workstream.teamId]);
 for(const row of getGovernance(state))if(!enforced||canReadProject(state,scope,row.projectId))add({id:row.id,kind:'governance',title:row.title,subtitle:row.kind==='DECISION'?'Decision':'Risk',href:href.governance(row.id)},[row.description,row.mitigation,row.ownerId,row.projectId,row.status]);
 const planning=planningData(state,actor.id,enforced?admin:actor.role==='PM',scope);
 for(const doc of [...planning.templates,...planning.plans])add({id:doc.id,kind:'planning',title:doc.title,subtitle:doc.kind==='template'?'Project template':'Project plan',href:doc.kind==='template'?href.template(doc.id):href.plan(doc.id)},[doc.workstream,doc.teamId,doc.status,doc.createdBy]);
 for(const kpi of kpis)if(!enforced||can(scope,'portfolio.read',kpi.team_id))add({id:String(kpi.id),kind:'kpi',title:String(kpi.name),subtitle:kpi.team,href:'/outcomes?kpi='+kpi.id},[kpi.team,kpi.team_id,kpi.workstream_id??'',String(kpi.unit??'')]);
 return rows.sort((a,b)=>a.rank-b.rank||a.title.localeCompare(b.title)||a.id.localeCompare(b.id)).slice(0,limit).map(row=>({id:row.id,kind:row.kind,title:row.title,subtitle:row.subtitle,href:row.href}));
}
