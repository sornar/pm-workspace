import {DomainError} from '../src/domain/validation.ts';
export type LogSink=(entry:Record<string,unknown>)=>void;
export const jsonLog:LogSink=entry=>console.log(JSON.stringify(entry));
const routes=new Set([
 '/api/project-review/brief',
 '/api/health','/api/ready','/api/bootstrap','/api/task-context','/api/overview','/api/task-detail','/api/project-review','/api/data','/api/activity','/api/actions','/api/outcomes','/api/portfolio','/api/search','/api/tasks','/api/preferences',
 '/api/notifications','/api/automation/rules','/api/automation/endpoints','/api/internal/automation/tick','/api/internal/automation/deliver',
 '/api/provisioning','/api/internal/provisioning/google-groups/sync','/api/commands',
 '/api/fte/summary','/api/fte/actual-detail','/api/fte/member','/api/fte/task','/api/fte/reviews','/api/fte/requests',
 '/api/auth/status','/api/auth/config','/api/auth/demo','/api/auth/google','/api/auth/logout',
 '/api/kpi/session','/api/kpi/commands','/api/kpi/outcome','/api/kpi/audit','/api/kpi/archives','/api/kpi/imports','/api/kpi/teams','/api/kpi/records','/api/kpi/delete'
]);
export const requestRoute=(path:string)=>routes.has(path)?path:path.startsWith('/api/kpi-app/')?'/api/kpi-app/*':path.startsWith('/api/scim/v2/')?'/api/scim/v2/*':'unknown';
export function safeErrorCode(error:unknown):string {
 if(error instanceof DomainError)return error.code;
 const code=(error as {code?:unknown}|null)?.code;
 return typeof code==='string'&&(/^[0-9A-Z]{5}$/.test(code)||['ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(code))?code:'INTERNAL';
}
