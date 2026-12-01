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

export function workspaceFeatureEnabled(features:unknown,feature:keyof WorkspaceFeatures):boolean {
 return typeof features==='object'&&features!==null&&Object.hasOwn(features,feature)
  &&(features as Partial<WorkspaceFeatures>)[feature]===true;
}
