import type {PublicMember,Task} from './model.ts';

type MemberShape=Pick<PublicMember,'id'|'name'|'active'|'defaultWeeklyCapacityHours'>;
type TaskShape=Pick<Task,'ownerId'>;

export function operationalMemberGroups(data:{members:MemberShape[];tasks:TaskShape[]}){
 const owners=new Set(data.tasks.map(task=>task.ownerId));
 const active=data.members.filter(member=>member.active&&(member.defaultWeeklyCapacityHours!==null||owners.has(member.id)));
 const activeIds=new Set(active.map(member=>member.id));
 const historical=data.members.filter(member=>!member.active&&owners.has(member.id));
 const historicalIds=new Set(historical.map(member=>member.id));
 const other=data.members.filter(member=>!activeIds.has(member.id)&&!historicalIds.has(member.id));
 return {active,historical,other};
}
