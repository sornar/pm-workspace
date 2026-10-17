import type {ActionKind} from './action-center.ts';
import type {ActorScope} from './access.ts';

export type AutomationCondition=
 | {type:'ACTION_OPEN_FOR';kinds:ActionKind[];hours:number}
 | {type:'TASK_DUE_IN';days:number}
 | {type:'TASK_OVERDUE_FOR';days:number};
export type AutomationAudience='OWNER'|'PM'|'BOTH';
export type AutomationEffect=
 | {type:'IN_APP';audience:AutomationAudience}
 | {type:'WEBHOOK';endpointId:string};
export interface AutomationRule {
 id:string;teamId:string|null;name:string;enabled:boolean;condition:AutomationCondition;effects:AutomationEffect[];
 version:number;createdBy:string;createdAt:string;updatedAt:string;deletedAt:string|null;
}
export interface AutomationNotification {
 id:string;recipientId:string;ruleId:string;occurrenceId:string;subjectKey:string;
 title:string;summary:string;href:string;severity:'REMINDER'|'ESCALATION';
 createdAt:string;readAt:string|null;version:number;
}
export interface IntegrationEndpoint {
 id:string;name:string;url:string;encryptedSecret:string;active:boolean;version:number;
 createdBy:string;createdAt:string;updatedAt:string;deletedAt:string|null;
}
export type PublicIntegrationEndpoint=Omit<IntegrationEndpoint,'encryptedSecret'>;
export interface IntegrationSecretIntent {
 id:string;actorId:string;encryptedSecret:string;createdAt:string;expiresAt:string;consumedBy:string|null;
}
export interface AutomationObservation {
 id:string;sourceKey:string;subjectKey:string;firstSeenAt:string;lastSeenAt:string;resolvedAt:string|null;generation:number;
}
export interface AutomationOccurrence {
 id:string;ruleId:string;ruleVersion:number;subjectKey:string;sourceKey:string;conditionKey:string;
 matchedAt:string;lastMatchedAt:string;resolvedAt:string|null;notificationIds:string[];outboxIds:string[];
}
export interface WebhookOutboxItem {
 id:string;endpointId:string;occurrenceId:string;effectIndex:number;eventType:string;payload:Record<string,unknown>;
 status:'PENDING'|'DELIVERED'|'DEAD';attempts:number;nextAttemptAt:string;
 leaseToken:string|null;leaseExpiresAt:string|null;lastStatus:number|null;lastErrorCode:string|null;
 createdAt:string;deliveredAt:string|null;
}
export interface AutomationRun {
 id:string;startedAt:string;finishedAt:string;rulesEvaluated:number;subjectsMatched:number;
 occurrencesCreated:number;notificationsCreated:number;outboxCreated:number;resolved:number;
 status:'COMPLETED'|'FAILED';errorCode:string|null;
}
export interface AutomationState {
 rules:AutomationRule[];occurrences:AutomationOccurrence[];notifications:AutomationNotification[];
 endpoints:IntegrationEndpoint[];outbox:WebhookOutboxItem[];runs:AutomationRun[];
 observations:AutomationObservation[];secretIntents:IntegrationSecretIntent[];
}
export const emptyAutomationState=():AutomationState=>({rules:[],occurrences:[],notifications:[],endpoints:[],outbox:[],runs:[],observations:[],secretIntents:[]});

export type AutomationCommand=
 | {type:'CREATE_AUTOMATION_RULE';teamId?:string|null;name:string;condition:AutomationCondition;effects:AutomationEffect[]}
 | {type:'UPDATE_AUTOMATION_RULE';id:string;version:number;patch:Partial<Pick<AutomationRule,'name'|'enabled'|'condition'|'effects'>>}
 | {type:'DELETE_AUTOMATION_RULE';id:string;version:number}
 | {type:'MARK_NOTIFICATION_READ';id:string;version:number}
 | {type:'CREATE_INTEGRATION_ENDPOINT';name:string;url:string;secretIntentId:string}
 | {type:'UPDATE_INTEGRATION_ENDPOINT';id:string;version:number;patch:Partial<Pick<IntegrationEndpoint,'name'|'url'|'active'>>}
 | {type:'DELETE_INTEGRATION_ENDPOINT';id:string;version:number}
 | {type:'ROTATE_INTEGRATION_SECRET';id:string;version:number;secretIntentId:string};
export interface AutomationCommandContext {validatedWebhookUrls?:ReadonlySet<string>;preparedSecrets?:ReadonlyMap<string,string>;actorScope?:ActorScope;}
