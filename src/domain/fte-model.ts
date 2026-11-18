export const WORK_TYPES=['BAU','PROJECT','ADHOC'] as const;
export type WorkType=typeof WORK_TYPES[number];
export const CAPACITY_REASONS=['LEAVE','TRAINING','HOLIDAY','PART_TIME','OTHER'] as const;
export type CapacityReason=typeof CAPACITY_REASONS[number];
export const BACKFILL_REASONS=['SYSTEM_OUTAGE','CONNECTIVITY','EMERGENCY','ACCESS_INTERRUPTION','OTHER'] as const;
export type BackfillReason=typeof BACKFILL_REASONS[number];
export const FTE_WEEK_STATUSES=['OPEN','SUBMITTED','OWNER_REVIEW','RETURNED','READY_FOR_PM','CLOSED','REOPENED'] as const;
export type FteWeekStatus=typeof FTE_WEEK_STATUSES[number];
export type CapacityStatus='AVAILABLE'|'BALANCED'|'NEAR_CAPACITY'|'OVER_CAPACITY';

export interface TaskSupporter {taskId:string;memberId:string;active:boolean;version:number;createdBy:string;createdAt:string;updatedAt:string;}
export interface FteCapacityOverride {id:string;memberId:string;weekStart:string;capacityHours:number;reasonCategory:CapacityReason;note:string;version:number;createdBy:string;createdAt:string;updatedAt:string;}
export interface FteCapacityRequest {id:string;memberId:string;weekStart:string;currentCapacityHours:number|null;requestedCapacityHours:number;reasonCategory:CapacityReason;reasonDetail:string;status:'REQUESTED'|'APPROVED'|'REJECTED'|'CANCELLED';requestedBy:string;requestedAt:string;decidedBy:string;decidedAt:string;decisionNote:string;version:number;}
export interface FtePlanAllocation {id:string;memberId:string;weekStart:string;workType:WorkType;taskId:string;plannedHours:number;version:number;createdBy:string;createdAt:string;updatedAt:string;}
export interface FtePlanRequest {id:string;allocationId:string;memberId:string;taskId:string;weekStart:string;currentHours:number;requestedHours:number;reason:string;status:'REQUESTED'|'APPROVED'|'REJECTED'|'CANCELLED';requestedBy:string;requestedAt:string;decidedBy:string;decidedAt:string;decisionNote:string;version:number;}
export interface FteActualEntry {id:string;memberId:string;workDate:string;workType:WorkType;taskId:string;entryMode:'DURATION'|'CLOCK';startTime:string;endTime:string;elapsedHours:number|null;actualHours:number;note:string;version:number;createdBy:string;createdAt:string;updatedAt:string;}
export interface FteWeekSheet {memberId:string;weekStart:string;status:FteWeekStatus;version:number;submittedAt:string;closedAt:string;closedBy:string;}
export interface FteOwnerReview {id:string;memberId:string;weekStart:string;taskId:string;ownerId:string;status:'PENDING'|'APPROVED'|'RETURNED'|'OVERRIDDEN';reviewedSubmissionVersion:number;reviewedActualHash:string;comment:string;decidedAt:string;version:number;}
export interface FteReopenWindow {id:string;memberId:string;weekStart:string;reasonCategory:BackfillReason;reasonDetail:string;openedBy:string;openedAt:string;expiresAt:string;closedAt:string;version:number;}
export interface FteState {supporters:TaskSupporter[];capacityOverrides:FteCapacityOverride[];capacityRequests:FteCapacityRequest[];planAllocations:FtePlanAllocation[];planRequests:FtePlanRequest[];actualEntries:FteActualEntry[];weekSheets:FteWeekSheet[];ownerReviews:FteOwnerReview[];reopenWindows:FteReopenWindow[];}
export const emptyFteState=():FteState=>({supporters:[],capacityOverrides:[],capacityRequests:[],planAllocations:[],planRequests:[],actualEntries:[],weekSheets:[],ownerReviews:[],reopenWindows:[]});

export type FteCommand=
 | {type:'SET_MEMBER_CAPACITY';memberId:string;memberVersion:number;hours:number}
 | {type:'SET_TASK_SUPPORTERS';taskId:string;expectedMemberIds:string[];memberIds:string[]}
 | {type:'SET_CAPACITY_OVERRIDE';memberId:string;weekStart:string;hours:number;reasonCategory:CapacityReason;note:string}
 | {type:'REQUEST_CAPACITY_ADJUSTMENT';weekStart:string;requestedHours:number;reasonCategory:CapacityReason;reasonDetail:string}
 | {type:'DECIDE_CAPACITY_ADJUSTMENT';id:string;version:number;approved:boolean;decisionNote:string}
 | {type:'CANCEL_CAPACITY_ADJUSTMENT';id:string;version:number}
 | {type:'SAVE_FTE_PLAN';id?:string;expectedVersion:number|null;memberId:string;weekStart:string;workType:WorkType;taskId:string;plannedHours:number}
 | {type:'DELETE_FTE_PLAN';id:string;version:number}
 | {type:'REQUEST_FTE_PLAN_ADJUSTMENT';allocationId:string;allocationVersion:number;requestedHours:number;reason:string}
 | {type:'DECIDE_FTE_PLAN_ADJUSTMENT';id:string;version:number;approved:boolean;decisionNote:string}
 | {type:'CANCEL_FTE_PLAN_ADJUSTMENT';id:string;version:number}
 | {type:'SAVE_FTE_ACTUAL';id?:string;expectedVersion:number|null;memberId:string;workDate:string;workType:WorkType;taskId:string;entryMode:'DURATION'|'CLOCK';startTime:string;endTime:string;actualHours:number;note:string}
 | {type:'DELETE_FTE_ACTUAL';id:string;version:number}
 | {type:'OPEN_FTE_BACKFILL';memberId:string;weekStart:string;reasonCategory:BackfillReason;reasonDetail:string;expiresAt:string}
 | {type:'SUBMIT_FTE_WEEK';weekStart:string}
 | {type:'REVIEW_FTE_TASK';id:string;version:number;approved:boolean;comment:string}
 | {type:'OVERRIDE_FTE_OWNER_REVIEW';id:string;version:number;reason:string}
 | {type:'FINALIZE_FTE_WEEK';memberId:string;weekStart:string;version:number;approved:boolean;comment:string};
