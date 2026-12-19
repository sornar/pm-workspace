import type {UploadCommand} from './upload-command.ts';
import type {PrivateKind} from './private-records.ts';
import type {IssueCommand} from './issue-model.ts';
import type {ReleaseCenterCommand} from './release-center.ts';
import type {AccessCutoverMode,AccessState,TeamRole} from './access.ts';
import type {AutomationState,AutomationCommand} from './automation-model.ts';
import type {OutcomeLink,OutcomeCommand} from './outcomes.ts';
import type {GovernanceRecord,GovernanceCommand} from './governance.ts';
import type {PlanningCommand,PlanningData} from './planning-model.ts';
import type {CalendarData} from './work-calendar.ts';
import type {SaveWorkCalendarCommand} from './work-calendar-command.ts';
import type {FteCommand,FteState,WorkType} from './fte-model.ts';
import type {TaskScheduleCommand,TaskScheduleView} from './task-schedule-model.ts';
import type {ProvisioningState,ProvisioningCommand} from './provisioning.ts';
export {WORK_TYPES,CAPACITY_REASONS,BACKFILL_REASONS,FTE_WEEK_STATUSES,emptyFteState} from './fte-model.ts';
export type {WorkType,CapacityStatus,TaskSupporter,FteCapacityOverride,FteCapacityRequest,FtePlanAllocation,FtePlanRequest,FteActualEntry,FteWeekSheet,FteOwnerReview,FteReopenWindow,FteState,FteCommand} from './fte-model.ts';
export {DUE_CHANGE_REASONS} from './task-schedule-model.ts';
export type {DueChangeReason,DueChangeRequest,TaskDeliveryAttempt,TaskScheduleDocument,TaskScheduleCommand,TaskScheduleView} from './task-schedule-model.ts';
export const WORKSTREAMS = ['MASTER_DATA', 'ORDERING', 'ALLOCATION'] as const;
export const STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'BLOCKED', 'IN_REVIEW', 'DONE', 'CANCELLED'] as const;
export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export type Workstream = string;
export interface TeamDefinition {id:string;name:string;sortOrder:number;active:boolean;}
export const DEFAULT_TEAMS:TeamDefinition[] = [
 {id:'DATA_REPORT',name:'DATA&REPORT',sortOrder:10,active:true},
 {id:'DEMAND_SUPPLY',name:'DEMAND&SUPPLY',sortOrder:20,active:true},
 {id:'MASTER_ORDER_ALLOCATION',name:'MASTER&ORDER ALLOCATION',sortOrder:30,active:true}
];
export const DEFAULT_WORKSTREAM_TEAM_ID='MASTER_ORDER_ALLOCATION';
export interface WorkstreamDefinition {id:string;teamId:string;name:string;description:string;version:number;active?:boolean;}
export type Status = typeof STATUSES[number];
export type Priority = typeof PRIORITIES[number];
export type Role = 'PM' | 'MEMBER';
export interface Member { id: string; name: string; email: string; googleSub: string; role: Role; active: boolean; version: number; createdAt: string; defaultWeeklyCapacityHours:number|null; }
export type PublicMember = Omit<Member, 'googleSub'> & {lastLoginAt?:string;signupStatus?: 'pending' | 'rejected' | 'approved'};
export interface Project { id: string; title: string; description: string; ownerId: string; startDate: string; dueDate: string; archived: boolean; version: number; createdAt: string; updatedAt: string; }
export interface Task { parentTaskId?:string; id: string; title: string; description: string; workstream: Workstream; projectId: string; ownerId: string; priority: Priority; plannedStartDate:string; dueDate: string; status: Status; requiresReview: boolean; workType:WorkType; estimatedHours:number|null; version: number; createdBy: string; createdAt: string; updatedAt: string; }
export interface TaskLink { id: string; sourceId: string; targetId: string; active: boolean; createdAt: string; }
export type UpdateKind = 'PROGRESS' | 'BLOCKER' | 'FOLLOW_UP' | 'REVIEW';
export interface TaskUpdate { id: string; taskId: string; authorId: string; kind: UpdateKind; message: string; createdAt: string; }
export interface CommandResult { id: string; version: number; }
export interface Activity { id: string; actorId: string; action: string; entityId: string; detail: string; createdAt: string; requestId: string; requestHash: string; result: CommandResult; changes: Record<string, unknown>; }
export type PublicActivity = Pick<Activity, 'id' | 'actorId' | 'action' | 'entityId' | 'detail' | 'createdAt'>;
export interface CurrentRecord {id:string;kind:PrivateKind|'workstream'|'hierarchy'|'governance'|'registration'|'login'|'planning'|'schedule'|'preferences';entityId:string;body:Record<string,unknown>;}
export interface State { access?:AccessState; automation?:AutomationState; provisioning?:ProvisioningState; outcomeLinks?:OutcomeLink[]; current?:CurrentRecord[]; members: Member[]; projects: Project[]; tasks: Task[]; links: TaskLink[]; updates: TaskUpdate[]; activity: Activity[]; fte:FteState; }
export interface WorkspaceAccessMembership {id:string;memberId:string;teamId:string;role:TeamRole;active:boolean;version:number;source:'MANUAL'|'SCIM'|'GOOGLE_GROUP';}
export interface WorkspaceProjectTeamScope {id:string;projectId:string;teamId:string;version:number;}
export interface WorkspaceAccessView {
 mode:AccessCutoverMode;version:number;workspaceAdmin:boolean;manageableTeamIds:string[];workspaceAdminMemberIds?:string[];
 memberships:WorkspaceAccessMembership[];projectTeams:WorkspaceProjectTeamScope[];
 preflight?:{unresolvedMembers:string[];unscopedProjects:string[];invalidProjectTasks:string[];lastAdminSafe:boolean};
}
export interface WorkspaceData { access?:WorkspaceAccessView; planning?:PlanningData; taskSchedules?:Record<string,TaskScheduleView>; calendar?:CalendarData; calendarOverrideCount?:number; capacity?:{warnings:string[];materialized:boolean;auditWindow:number}; governance:GovernanceRecord[]; teams:TeamDefinition[]; workstreams:WorkstreamDefinition[]; members: PublicMember[]; projects: Project[]; tasks: Task[]; links: TaskLink[]; updates: TaskUpdate[]; activity: PublicActivity[]; }
export interface TaskFields { title: string; description?: string; workstream: Workstream; projectId?: string; ownerId?: string; priority?: Priority; plannedStartDate?:string; dueDate?: string; requiresReview?: boolean; workType:WorkType; estimatedHours:number|null; }
export interface ProjectFields { title: string; description?: string; ownerId: string; startDate?: string; dueDate?: string; }
export type Command = UploadCommand | IssueCommand | ReleaseCenterCommand | AutomationCommand | OutcomeCommand | GovernanceCommand | FteCommand | PlanningCommand | TaskScheduleCommand | SaveWorkCalendarCommand | ProvisioningCommand
  | { type: 'CREATE_TASK'; fields: TaskFields }
  | { type: 'CREATE_SUBTASK'; parentId:string; parentVersion:number; fields:TaskFields }
  | { type: 'UPDATE_TASK'; id: string; version: number; patch: Partial<TaskFields> }
  | { type: 'TRANSITION_TASK'; id: string; version: number; status: Status }
  | { type: 'APPROVE_TASK'; id: string; version: number; feedback?: string }
  | { type: 'RETURN_TASK'; id: string; version: number; feedback: string }
  | { type: 'ADD_UPDATE'; id: string; kind: Exclude<UpdateKind, 'REVIEW'>; message: string }
  | { type: 'SET_LINKS'; id: string; version: number; taskIds: string[]; expectedTaskIds?:string[] }
  | { type: 'CREATE_PROJECT'; fields: ProjectFields; teamId?:string }
  | { type: 'UPDATE_PROJECT'; id: string; version: number; patch: Partial<ProjectFields> }
  | { type: 'ARCHIVE_PROJECT'; id: string; version: number; archived: boolean }
  | { type: 'INVITE_MEMBER'; name: string; email: string; role: Role }
  | { type: 'REVIEW_SIGNUP'; id: string; version: number; approved: boolean }
  | { type: 'CREATE_WORKSTREAM'; teamId:string; name:string; description?:string }
  | { type: 'SET_WORKSTREAM_ACTIVE'; id:string; version:number; active:boolean }
  | { type: 'UPDATE_WORKSTREAM'; id:string; version:number; name:string; description?:string }
  | { type: 'UPDATE_MEMBER'; id: string; version: number; name?: string; role?: Role; active?: boolean }
  | {type:'SET_MEMBER_TEAM_ROLE';memberId:string;teamId:string;expectedVersion:number|null;role:TeamRole;active:boolean}
  | {type:'SET_PROJECT_TEAMS';projectId:string;expectedTeamIds:string[];teamIds:string[]}
  | {type:'SET_ACCESS_CUTOVER_MODE';version:number;mode:AccessCutoverMode}
  | {type:'SAVE_VIEW';documentVersion:number;id?:string;name:string;surface:'tasks'|'fte';params:Record<string,string>}
  | {type:'DELETE_VIEW';documentVersion:number;id:string};
export interface Envelope { requestId: string; command: Command; }
export interface SessionInfo { storage?:'supabase'|'demo'; workspaceId?:string;actor: PublicMember; csrf: string; mode: 'demo' | 'google'; }
export const WORKSTREAM_LABEL: Record<Workstream,string> = { MASTER_DATA: 'Master Data', ORDERING: 'Ordering', ALLOCATION: 'Allocation Management' };
export const STATUS_LABEL: Record<Status,string> = { NOT_STARTED:'ยังไม่เริ่ม', IN_PROGRESS:'กำลังทำ', BLOCKED:'ติดปัญหา', IN_REVIEW:'รอตรวจ', DONE:'เสร็จแล้ว', CANCELLED:'ยกเลิก' };
export const PRIORITY_LABEL: Record<Priority,string> = { LOW:'ต่ำ', NORMAL:'ปกติ', HIGH:'สูง', URGENT:'เร่งด่วน' };

