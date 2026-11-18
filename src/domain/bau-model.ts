import type {Priority} from './model.ts';
import type {BauRecurrenceRule,BauDueRule} from './bau-recurrence.ts';

export type BauStatus='DRAFT'|'ACTIVE'|'PAUSED'|'ARCHIVED';
export interface BauTaskTemplate {
 title:string;description:string;workstream:string;projectId:string;
 ownerId:string;priority:Priority;estimatedHours:number;requiresReview:boolean;
}
export interface BauScheduleDefinition {
 id:string;teamId:string;ownerId:string;task:BauTaskTemplate;
 rule:BauRecurrenceRule;dueRule:BauDueRule;
}
export interface BauScheduleSegment {
 effectiveFrom:string;rule:BauRecurrenceRule;dueRule:BauDueRule;task:BauTaskTemplate;version:number;
 retainedDates?:string[];
}
export interface BauSchedule extends BauScheduleDefinition {
 status:BauStatus;version:number;calendarVersion:number;segments:BauScheduleSegment[];
 createdBy:string;createdAt:string;updatedAt:string;
}
export interface BauGeneratedOccurrence {
 scheduleId:string;originalRecurrenceId:string;taskId:string;dueDate:string;
 createdBy:string;createdAt:string;calendarVersion:number;
}
export interface BauOverride {startDate?:string;dueDate?:string;title?:string;ownerId?:string;reason:string;skipped?:boolean;}
export type BauOverrideDecisions=Record<string,'RETAIN'|'CANCEL'>;
export interface BauFutureChanges {rule?:BauRecurrenceRule;dueRule?:BauDueRule;task?:BauTaskTemplate;overrideDecisions?:BauOverrideDecisions;}
