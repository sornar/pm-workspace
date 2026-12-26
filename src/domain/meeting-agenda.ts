import {bangkokDate,reviewTaskReasons,type ReviewReason} from './selectors.ts';
import type {WorkMapProject,WorkMapTeam} from './work-map.ts';

export type AgendaFilter='ALL'|ReviewReason;
export const agendaFilters=['ALL','BLOCKED','OVERDUE','IN_REVIEW'] as const;
interface AgendaItem {
 id:string;
 title:string;
 dueDate:string;
 reasons:ReviewReason[];
}
interface AgendaGroup {
 key:string;
 kind:WorkMapProject['kind'];
 name:string|null;
 href:string|null;
 items:AgendaItem[];
}
export interface MeetingAgenda {
 counts:Record<ReviewReason,number>;
 total:number;
 groups:AgendaGroup[];
}

function byPriority(a:AgendaItem,b:AgendaItem){
 const rank=agendaFilters.indexOf(a.reasons[0])-agendaFilters.indexOf(b.reasons[0]);
 return rank||(a.dueDate||'~').localeCompare(b.dueDate||'~')||a.id.localeCompare(b.id);
}

// Use only the map's authorized open page. Never fetch or infer hidden project names.
// A cross-team project appears once. Team is forwarded only when explicitly selected.
export function meetingAgenda(teams:readonly WorkMapTeam[],checkedAt:string,weekStart:string,teamId:string):MeetingAgenda{
 const agenda:MeetingAgenda={counts:{BLOCKED:0,OVERDUE:0,IN_REVIEW:0},total:0,groups:[]};
 const at=new Date(checkedAt);
 if(!Number.isFinite(at.getTime()))return agenda;
 const today=bangkokDate(at);
 const byProject=new Map<string,AgendaGroup>();
 const seen=new Set<string>();
 for(const team of teams){
  if(teamId&&team.id!==teamId)continue;
  for(const project of team.projects){
   const visible=project.kind==='project'&&!!project.name;
   const key=visible?'project:'+project.id:project.kind;
   for(const task of project.tasks){
    if(seen.has(task.id))continue;
    const reasons=reviewTaskReasons(task,today);
    if(!reasons.length)continue;
    seen.add(task.id);
    let group=byProject.get(key);
    if(!group){
     const params=visible&&weekStart&&(!teamId||project.teamReview)?new URLSearchParams({project:project.id,weekStart}):null;
     if(teamId)params?.set('team',teamId);
     group={key,kind:project.kind,name:visible?project.name:null,href:params?'/project-review?'+params:null,items:[]};
     byProject.set(key,group);
    }
    group.items.push({id:task.id,title:task.title,dueDate:task.dueDate,reasons});
    for(const reason of reasons)agenda.counts[reason]++;
   }
  }
 }
 agenda.total=seen.size;
 agenda.groups=[...byProject.values()];
 for(const group of agenda.groups)group.items.sort(byPriority);
 agenda.groups.sort((a,b)=>Number(!a.href)-Number(!b.href)||byPriority(a.items[0],b.items[0]));
 return agenda;
}

export function agendaForReason(agenda:MeetingAgenda,reason:AgendaFilter):AgendaGroup[]{
 if(reason==='ALL')return agenda.groups;
 return agenda.groups.flatMap(group=>{
  const items=group.items.filter(task=>task.reasons.includes(reason));
  return items.length?[{...group,items}]:[];
 });
}
