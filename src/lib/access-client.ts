import type {Project,SessionInfo,Task,WorkspaceData} from '@/domain/model';

export function clientAccessEnforced(data:WorkspaceData):boolean{return data.access?.mode==='ENFORCED';}
export function clientWorkspaceAdmin(data:WorkspaceData,session:SessionInfo):boolean{
 return data.access?data.access.workspaceAdmin:session.actor.role==='PM';
}
export function clientManageableTeams(data:WorkspaceData,session:SessionInfo):ReadonlySet<string>{
 if(!clientAccessEnforced(data))return session.actor.role==='PM'?new Set(data.teams.filter(team=>team.active).map(team=>team.id)):new Set();
 if(clientWorkspaceAdmin(data,session))return new Set(data.teams.filter(team=>team.active).map(team=>team.id));
 return new Set(data.access?.manageableTeamIds??[]);
}
export function clientCanManageTask(data:WorkspaceData,session:SessionInfo,task:Pick<Task,'workstream'>):boolean{
 if(!clientAccessEnforced(data))return session.actor.role==='PM';
 if(clientWorkspaceAdmin(data,session))return true;
 const teamId=data.workstreams.find(row=>row.id===task.workstream)?.teamId??'';
 return Boolean(teamId&&clientManageableTeams(data,session).has(teamId));
}
export function clientCanManageProject(data:WorkspaceData,session:SessionInfo,project:Pick<Project,'id'>):boolean{
 if(!clientAccessEnforced(data))return session.actor.role==='PM';
 if(clientWorkspaceAdmin(data,session))return true;
 const teams=(data.access?.projectTeams??[]).filter(row=>row.projectId===project.id).map(row=>row.teamId);
 return teams.length===1&&clientManageableTeams(data,session).has(teams[0]);
}
export function clientCanReviewMember(data:WorkspaceData,session:SessionInfo,memberId:string):boolean{
 if(!clientAccessEnforced(data))return session.actor.role==='PM'||session.actor.id===memberId;
 if(clientWorkspaceAdmin(data,session)||session.actor.id===memberId)return true;
 const manageable=clientManageableTeams(data,session);
 return Boolean(data.access?.memberships.some(row=>row.active&&row.memberId===memberId&&manageable.has(row.teamId)));
}
