export const DUE_CHANGE_REASONS=['SCOPE_CHANGE','EXTERNAL_DEPENDENCY','CUSTOMER_REQUEST','RESOURCE_CONSTRAINT','PLANNING_CORRECTION','OTHER'] as const;
export type DueChangeReason=typeof DUE_CHANGE_REASONS[number];
export type DueChangeStatus='REQUESTED'|'APPROVED'|'REJECTED';
export type WorkStartedSource='FTE_ACTUAL'|'STATUS_TRANSITION';
export type DeliveryAttemptStatus='SUBMITTED'|'RETURNED'|'CLOSED';

export interface DueChangeRequest {
 id:string;
 fromDueDate:string;
 toDueDate:string;
 reasonCategory:DueChangeReason;
 reasonDetail:string;
 status:DueChangeStatus;
 requestedBy:string;
 requestedAt:string;
 decidedBy:string;
 decidedAt:string;
 decisionNote:string;
 version:number;
}

export interface TaskDeliveryAttempt {
 id:string;
 sequence:number;
 plannedStartDate:string;
 dueDate:string;
 workStartedDate:string;
 workStartedSource:WorkStartedSource;
 workFinishedDate:string;
 submittedAt:string;
 submittedBy:string;
 reviewRequired:boolean;
 status:DeliveryAttemptStatus;
 returnedAt:string;
 closedAt:string;
 closedBy:string;
}

export interface TaskScheduleDocument {
 kind:'task_schedule';
 taskId:string;
 version:number;
 firstInProgressDate:string;
 dueChanges:DueChangeRequest[];
 deliveries:TaskDeliveryAttempt[];
}

export interface TaskDeliveryView extends TaskDeliveryAttempt {
 deliveryVarianceWorkingDays:number|null;
 onTime:boolean|null;
 approvalLeadWorkingDays:number|null;
}

export interface TaskScheduleView {
 taskId:string;
 plannedStartDate:string;
 dueDate:string;
 workStartedDate:string;
 workStartedSource:WorkStartedSource|'';
 startVarianceWorkingDays:number|null;
 latestDelivery:TaskDeliveryView|null;
 finalClosedAt:string;
 pendingDueChange:DueChangeRequest|null;
 dueChanges:DueChangeRequest[];
}

export type TaskScheduleCommand=
 | {type:'REQUEST_TASK_DUE_CHANGE';taskId:string;taskVersion:number;toDueDate:string;reasonCategory:DueChangeReason;reasonDetail:string}
 | {type:'DECIDE_TASK_DUE_CHANGE';taskId:string;taskVersion:number;requestId:string;requestVersion:number;approved:boolean;decisionNote:string}
 | {type:'CHANGE_TASK_DUE';taskId:string;taskVersion:number;toDueDate:string;reasonCategory:DueChangeReason;reasonDetail:string};
