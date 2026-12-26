import type {Capability,TeamRole,WorkspaceRole} from './access.ts';
import type {SessionInfo,TeamDefinition,WorkstreamDefinition} from './model.ts';

export interface PublicActorScope {
 memberId:string;
 workspaceRole:WorkspaceRole;
 teamRoles:Array<{teamId:string;role:TeamRole}>;
 visibleTeamIds:string[];
 capabilities:Capability[];
}

export interface WorkspaceFeatures {
 scopedReads:boolean;
 workspaceBootstrap:boolean;
 workflowAutomation:boolean;
 crossTeamPortfolio:boolean;
 kpiPeriods:boolean;
 recurringBau:boolean;
}

export interface WorkspaceBootstrap {
 session:SessionInfo;
 teams:TeamDefinition[];
 workstreams:WorkstreamDefinition[];
 actorScope:PublicActorScope;
 features:WorkspaceFeatures;
}

export interface WorkspaceReadScope {
 identity:string;
 workstreamTeams:ReadonlyMap<string,string>;
}

// A successful import can extend the catalog while its result is still open.
// Invalidate old reads if the actor's access changes or any previous binding is lost.
export function canRetainWorkspaceReads(previous:WorkspaceReadScope,next:WorkspaceReadScope):boolean {
 if(previous.identity!==next.identity)return false;
 for(const [id,teamId] of previous.workstreamTeams){
  if(next.workstreamTeams.get(id)!==teamId)return false;
 }
 return true;
}

export function workspaceFeatureEnabled(features:unknown,feature:keyof WorkspaceFeatures):boolean {
 return typeof features==='object'&&features!==null&&Object.hasOwn(features,feature)
  &&(features as Partial<WorkspaceFeatures>)[feature]===true;
}
