import type {Envelope,WorkspaceData,SessionInfo,CommandResult,TeamDefinition,WorkstreamDefinition,PublicMember,Project,WorkspaceAccessView} from '@/domain/model';
import type {Capability,TeamRole,WorkspaceRole} from '@/domain/access';
import type {OverviewPage,OverviewQuery} from '@/domain/overview-view';
import type {TaskDetailPage as ScopedTaskDetailPage} from '@/domain/task-detail-view';
export interface WorkspaceBootstrap {session:SessionInfo;teams:TeamDefinition[];workstreams:WorkstreamDefinition[];actorScope:{memberId:string;workspaceRole:WorkspaceRole;teamRoles:Array<{teamId:string;role:TeamRole}>;visibleTeamIds:string[];capabilities:Capability[]};features:Record<string,boolean>;}
export interface TaskContext {members:PublicMember[];projects:Project[];access?:WorkspaceAccessView;}
export class ApiError extends Error {status:number;code:string;outcome?:string;constructor(status:number,code:string,message:string,outcome?:string){super(message);this.name='ApiError';this.status=status;this.code=code;this.outcome=outcome;}}
export async function api<T>(path:string,options:RequestInit={}):Promise<T>{
 const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json',...options.headers}});
 let payload:unknown;try{payload=await response.json();}catch{throw new ApiError(response.status,'INVALID_RESPONSE','ไม่ได้รับผลตอบกลับที่ถูกต้อง หากเป็นการบันทึกให้ลองคำขอเดิม');}
 if(!response.ok){const error=(payload as {error?:{code?:string;message?:string;outcome?:string}})?.error;throw new ApiError(response.status,error?.code??'REQUEST_FAILED',error?.message??'คำขอไม่สำเร็จ',error?.outcome);}
 return payload as T;
}
export function getBootstrap(signal?:AbortSignal){return api<WorkspaceBootstrap>('/api/bootstrap',{signal});}
export function getTaskContext(signal?:AbortSignal){return api<TaskContext>('/api/task-context',{signal});}
export function getOverview(query:OverviewQuery,signal?:AbortSignal){const params=new URLSearchParams({weekStart:query.weekStart});if(query.teamId)params.set('team',query.teamId);if(query.projectId)params.set('project',query.projectId);return api<OverviewPage>('/api/overview?'+params.toString(),{signal});}
export function getTaskDetail(taskId:string,signal?:AbortSignal){return api<ScopedTaskDetailPage>('/api/task-detail?'+new URLSearchParams({taskId}).toString(),{signal});}
export function getWorkspace(signal?:AbortSignal){return api<{data:WorkspaceData;session:SessionInfo}>('/api/data',{signal});}
export function sendCommand(envelope:Envelope,csrf:string,secrets:{integrationSecret?:string;scimToken?:string}={}){return api<{result:CommandResult}>('/api/commands',{method:'POST',headers:{'X-CSRF-Token':csrf,...(secrets.integrationSecret?{'X-Integration-Secret':secrets.integrationSecret}:{}),...(secrets.scimToken?{'X-SCIM-Token-Secret':secrets.scimToken}:{})},body:JSON.stringify(envelope)});}
