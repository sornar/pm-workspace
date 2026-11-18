import {actorScope} from '../src/domain/access.ts';
import type {State,TeamDefinition} from '../src/domain/model.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import type {TrustedBauAutoCatalog} from '../src/domain/bau-auto-approval.ts';

/**
 * Trusted server-only projection for B09 dry-run. Call with a fresh authoritative
 * State AND explicit Team definitions from the current store (never browser input).
 * This is not a Config approval receipt or permission to dispatch a Task write.
 */
export function buildTrustedBauAutoCatalog(
 state:Readonly<State>,
 teams:readonly TeamDefinition[],
):TrustedBauAutoCatalog {
 const empty=():TrustedBauAutoCatalog=>({
  activeMemberIds:[],activeTeamIds:[],activeWorkstreams:[],authorizedPmIds:[],
  activeTeamMemberships:[],workspaceAdminMemberIds:[],
 });
 // COMPATIBILITY may implicitly grant legacy PM admin; automatic generation
 // cannot infer actor trust from that mode. Do not manufacture Team definitions.
 if(state.access?.cutover?.mode!=='ENFORCED'||!Array.isArray(teams)||!teams.length)return empty();
 const teamIds=teams.map(team=>team.id);
 if(teamIds.some(id=>typeof id!=='string'||!id)||new Set(teamIds).size!==teamIds.length)return empty();
 const activeTeamIds=teams.filter(team=>team.active).map(team=>team.id).sort();
 const activeTeams=new Set(activeTeamIds);
 const activeMembers=state.members.filter(member=>member.active);
 const activeMemberIds=activeMembers.map(member=>member.id).sort();
 const activeTeamMemberships:TrustedBauAutoCatalog['activeTeamMemberships'][number][]=[];
 const workspaceAdminMemberIds:string[]=[];
 const authorizedPmIds:string[]=[];
 for(const member of activeMembers){
  const scope=actorScope(state.access,member);
  if(scope.workspaceRole==='WORKSPACE_ADMIN'){
   workspaceAdminMemberIds.push(member.id);
   authorizedPmIds.push(member.id);
  }
  let hasTeamPm=false;
  for(const [teamId,role] of scope.teamRoles){
   if(!activeTeams.has(teamId))continue;
   activeTeamMemberships.push({memberId:member.id,teamId,role,active:true});
   if(role==='TEAM_PM')hasTeamPm=true;
  }
  if(hasTeamPm&&scope.workspaceRole!=='WORKSPACE_ADMIN')authorizedPmIds.push(member.id);
 }
 const activeWorkstreams=getWorkstreams(state)
  .filter(stream=>stream.active!==false&&activeTeams.has(stream.teamId))
  .map(stream=>({id:stream.id,teamId:stream.teamId}))
  .sort((a,b)=>a.teamId.localeCompare(b.teamId)||a.id.localeCompare(b.id));
 activeTeamMemberships.sort((a,b)=>a.teamId.localeCompare(b.teamId)||a.memberId.localeCompare(b.memberId));
 return {activeMemberIds,activeTeamIds,activeWorkstreams,authorizedPmIds:authorizedPmIds.sort(),
  activeTeamMemberships,workspaceAdminMemberIds:workspaceAdminMemberIds.sort()};
}

/** Q06: Resolve the named pilot only from current trusted State. Never auto-approve a schedule. */
export function resolveBauPilotIdentity(state:Readonly<State>,teams:readonly TeamDefinition[]){
 const blocked=(reason:string)=>({status:'BLOCKED' as const,reason});
 const catalog=buildTrustedBauAutoCatalog(state,teams);
 const matches=state.members.filter(member=>member.active&&member.name.trim().normalize('NFKC').split(/\s+/u)[0]?.toLocaleLowerCase('en')==='bayram');
 if(matches.length!==1||!matches[0].id.trim())return blocked('BAYRAM must uniquely resolve to one active Member.');
 const memberId=matches[0].id;
 const teamIds=[...new Set(catalog.activeTeamMemberships.filter(row=>row.active&&row.memberId===memberId
  &&catalog.activeWorkstreams.some(stream=>stream.id==='MASTER_DATA'&&stream.teamId===row.teamId))
  .map(row=>row.teamId))];
 if(teamIds.length!==1||!catalog.activeTeamIds.includes(teamIds[0]))
  return blocked('BAYRAM must have one active Team with an active MASTER_DATA Workstream in ENFORCED mode.');
 return {status:'RESOLVED' as const,memberId,teamId:teamIds[0],workstreamId:'MASTER_DATA' as const};
}

