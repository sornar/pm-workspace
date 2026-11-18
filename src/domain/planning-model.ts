import type {Priority} from './model.ts';
export interface TemplateTask {id:string;parentId:string;title:string;description:string;role:string;estimatedHours:number;offsetDays:number;durationDays:number;priority:Priority;requiresReview:boolean;workstream:string;}
export interface PlanTask extends TemplateTask {startDate:string;dueDate:string;existingTaskId?:string;existingTaskVersion?:number;pastPlannedHours?:number;}
export interface PlanAllocation {taskId:string;memberId:string;weekStart:string;hours:number;existingAllocationId?:string;existingAllocationVersion?:number;}
export interface TemplateFields {title:string;description:string;teamId:string;workstream:string;roles:string[];tasks:TemplateTask[];}
export interface ProjectTemplate extends TemplateFields {kind:'template';id:string;familyId:string;version:number;revision:number;status:'DRAFT'|'SUBMITTED'|'PUBLISHED'|'RETURNED'|'ARCHIVED';createdBy:string;createdAt:string;updatedAt:string;decisionNote:string;}
export interface PlanFields {title:string;startDate:string;dueDate:string;ownerId:string;roleMembers:Record<string,string>;tasks:PlanTask[];allocations:PlanAllocation[];overloadReason?:string;}
export interface ProjectPlan extends PlanFields {kind:'plan';id:string;version:number;status:'DRAFT'|'SUBMITTED'|'APPROVED'|'RETURNED';templateId:string;templateRevision:number;calendarVersion:number;projectId:string;baselineAllocations?:PlanAllocation[];generatedTaskIds?:Record<string,string>;projectVersion?:number;projectTaskSnapshot?:{id:string;parentId:string}[];sourceSnapshot?:ProjectTemplate;teamId:string;workstream:string;createdBy:string;createdAt:string;updatedAt:string;decisionNote:string;}
export type PlanningDocument=ProjectTemplate|ProjectPlan;
export interface PlanningData {templates:ProjectTemplate[];plans:ProjectPlan[];}
export type PlanningCommand=
 | {type:'SAVE_PROJECT_TEMPLATE';id?:string;version?:number;fields:TemplateFields}
 | {type:'SUBMIT_PROJECT_TEMPLATE';id:string;version:number}
 | {type:'ARCHIVE_PROJECT_TEMPLATE';id:string;version:number}
 | {type:'DECIDE_PROJECT_TEMPLATE';id:string;version:number;approved:boolean;reason:string}
 | {type:'PROPOSE_DEFAULT_TEMPLATES'}
 | {type:'TEMPLATE_FROM_PROJECT';projectId:string;title:string}
 | {type:'CREATE_PROJECT_PLAN';templateId?:string;projectId?:string;title:string;startDate:string;ownerId:string;teamId?:string;workstream?:string;reviewedProjectVersion?:number}
 | {type:'SAVE_PROJECT_PLAN';id:string;version:number;fields:PlanFields}
 | {type:'SUBMIT_PROJECT_PLAN';id:string;version:number}
 | {type:'DECIDE_PROJECT_PLAN';id:string;version:number;approved:boolean;reason:string};
