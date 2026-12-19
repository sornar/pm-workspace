import type {Priority, TeamDefinition} from './model.ts';

export const ISSUE_TYPES=['OPERATION','BUG','SUGGESTION','FEATURE_REQUEST'] as const;
export const ISSUE_SEVERITIES=['CRITICAL','MAJOR','MODERATE','MINOR'] as const;
export const ISSUE_STATUSES=['OPEN','ACKNOWLEDGED','IN_PROGRESS','PENDING','RESOLVED','CLOSED','REOPENED','REJECTED','CANCELLED'] as const;
export const FEATURE_STAGES=['SUBMITTED','UNDER_REVIEW','REJECTED','DEFERRED','APPROVED','BACKLOG','IN_DEVELOPMENT','TESTING','RELEASED'] as const;
export type IssueType=typeof ISSUE_TYPES[number];
export type IssueSeverity=typeof ISSUE_SEVERITIES[number];
export type IssueStatus=typeof ISSUE_STATUSES[number];
export type FeatureStage=typeof FEATURE_STAGES[number];
export interface IssueRca {rootCause:string;corrective:string;preventive:string;whys:string[]}
export interface IssueRelations {projectId:string;taskIds:string[];kpiIds:number[];duplicateOf:string}
export interface IssueFeature {stage:FeatureStage;value:string;impact:string;effort:string}
export interface IssueLimits {ackMinutes:number;resolutionMinutes:number}
export interface IssueSla extends IssueLimits {
 ackElapsed:number;resolutionElapsed:number;ackDueAt:string;resolutionDueAt:string;
 paused:boolean;overdue:boolean;compliant:boolean;reminderDays:number;
}
export interface IssueConfig {version:number;limits:Record<IssueSeverity,IssueLimits>;defaultTeamId:string}
export interface IssueAttachment {id:string;name:string;url?:string;bytes:number;mime:string;commentId?:string;authorId:string;createdAt:string}
export interface IssueComment {
 id:string;authorId:string;createdAt:string;text:string;internal:boolean;replyTo:string;
 mentions:string[];revisions:{at:string;text:string}[];redacted:boolean;
}
export interface IssueHistory {
 id:string;actorId:string;action:string;at:string;reason:string;internal:boolean;
 mentions:string[];recipients:string[];version:number;
}
export interface IssuePermissions {
 attach:boolean;
 internalMentionIds:string[];
 manage:boolean;edit:boolean;work:boolean;comment:boolean;internal:boolean;redact:boolean;
 transitions:IssueStatus[];featureStages:FeatureStage[];assigneeIds:string[];mentionIds:string[];
}
export interface Issue {
 duplicate:boolean;
 id:string;version:number;title:string;description:string;type:IssueType;severity:IssueSeverity;priority:Priority;
 status:IssueStatus;reporterId:string;teamId:string;assigneeId:string;confidential:boolean;participantIds:string[];
 createdAt:string;updatedAt:string;acknowledgedAt:string;resolvedAt:string;closedAt:string;reopenCount:number;
 affectedVersion:string;targetVersion:string;fixedVersion:string;rolledBack:boolean;resolution:string;
 transferTeamId:string;redacted:boolean;watching:boolean;awaitingMe:boolean;
 relations:IssueRelations;feature:IssueFeature|null;rca:IssueRca;sla:IssueSla;
 permissions:IssuePermissions;comments:IssueComment[];history:IssueHistory[];attachments:IssueAttachment[];
}
export interface IssueNotification {id:string;issueId:string;action:string;at:string;read:boolean}
export interface IssueFilter {name:string;query:string;teamId:string;type:string;severity:string;status:string;scope:string}
export interface IssueView {
 filtersVersion:number;
 fileStorage?:{enabled:boolean;remainingBytes?:number};
 issues:Issue[];notifications:IssueNotification[];teams:TeamDefinition[];members:{id:string;name:string}[];
 reportTeamIds:string[];kpiIds:number[];config:IssueConfig;canConfigure:boolean;
 transfers:{id:string;version:number;fromTeamId:string;toTeamId:string}[];
 filters:IssueFilter[];now:string;
}
interface IssueRef {id:string;version:number}
export type IssueCommand=
 | {type:'issue.create';title:string;description:string;issueType:IssueType;severity:IssueSeverity;teamId?:string;confidential?:boolean;projectId?:string;taskIds?:string[];kpiIds?:number[];links?:string[]}
 | {type:'issue.config';version:number;limits:IssueConfig['limits'];defaultTeamId:string;reason:string}
 | {type:'issue.read';notificationIds:string[]}
 | {type:'issue.filters';version:number;filters:IssueFilter[]}
 | (IssueRef & (
   | {type:'issue.edit';title:string;description:string;severity:IssueSeverity}
   | {type:'issue.triage';priority:Priority;severity:IssueSeverity;assigneeId:string;targetVersion?:string;participantIds?:string[];limits?:IssueLimits;reason?:string}
   | {type:'issue.status';status:IssueStatus;reason?:string;resolution?:string;rca?:IssueRca;pause?:boolean}
   | {type:'issue.comment';text:string;internal?:boolean;replyTo?:string;mentions?:string[];links?:string[]}
   | {type:'issue.revise';commentId:string;text:string}
   | {type:'issue.watch';watching:boolean}
   | {type:'issue.feature';stage:Exclude<FeatureStage,'RELEASED'>;value:string;impact:string;effort:string;priority:Priority;targetVersion:string;reason?:string}
   | {type:'issue.relate';projectId?:string;taskIds?:string[];kpiIds?:number[];duplicateOf?:string}
   | {type:'issue.transfer';teamId:string;reason:string}
   | {type:'issue.accept';accept:boolean;reason?:string}
   | {type:'issue.redact';reason:string;commentId?:string;attachmentId?:string}
   | {type:'issue.link';url:string}
 ));
