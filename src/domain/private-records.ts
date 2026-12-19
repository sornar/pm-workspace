import type {Command,CommandResult} from './model.ts';
import type {IssueCommand} from './issue-model.ts';
import type {ReleaseCenterCommand} from './release-center.ts';
export const PRIVATE_DOCUMENTS = {
 'issue':'issue_records',
 'issue-comment':'issue_comment',
 'issue-attachment':'issue_attachment',
 'issue-history':'issue_history',
 'issue-relation':'issue_relation',
 'issue-watch':'issue_watch',
 'issue-rca':'issue_rca',
 'issue-sla':'issue_sla',
 'issue-config':'issue_config',
 'issue-read':'issue_read',
 'release':'issue_release',
 'issue-reservation':'issue_reservation',
} as const;
export type PrivateKind = keyof typeof PRIVATE_DOCUMENTS;
export const isPrivateKind=(kind:string):kind is PrivateKind=>Object.hasOwn(PRIVATE_DOCUMENTS,kind);
export const isIssue=(c:Command):c is IssueCommand=>c.type.startsWith('issue.');
export const isRelease=(c:Command):c is ReleaseCenterCommand=>c.type.startsWith('release.');
export const isPrivateAction=(action:string)=>action.startsWith('file.')||action.startsWith('issue.')||action.startsWith('release.');

// Legacy readers validate the activity reference against known entities.
// Only the authenticated owner can retrieve the private command receipt.
export function privateReceipt(actorId:string,result:CommandResult){
 return {id:actorId,version:1,privateResult:{id:result.id,version:result.version}};
}
export function receiptResult(result:CommandResult):CommandResult {
 return (result as CommandResult & {privateResult?:CommandResult}).privateResult??result;
}
