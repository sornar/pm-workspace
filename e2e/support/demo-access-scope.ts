import {randomUUID} from 'node:crypto';
import {expect,type Page} from '@playwright/test';
import type {Command,SessionInfo,WorkspaceAccessView,WorkspaceData} from '../../src/domain/model';

type Mode = WorkspaceAccessView['mode'];
type Membership = WorkspaceAccessView['memberships'][number];
export type PreparedDemoScope = {
 members:Array<{memberId:string;teamId:string;original?:Membership}>;
 projects:Array<{id:string;teamId:string}>;
};

export async function readDemoAccess(page:Page) {
 const origin=new URL(page.url());
 if(origin.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)||origin.username||origin.password) {
  throw Error('An isolated loopback demo is required');
 }
 const response=await page.request.get('/api/data');
 expect(response.status()).toBe(200);
 const {data,session}=await response.json() as {data:WorkspaceData;session:SessionInfo};
 if(session.mode!=='demo'||!data.access?.workspaceAdmin)throw Error('An active demo Workspace Admin is required');
 return {origin:origin.origin,data,access:data.access,session};
}

async function send(page:Page,workspace:Awaited<ReturnType<typeof readDemoAccess>>,command:Command){
 const response=await page.request.post('/api/commands',{
  headers:{Origin:workspace.origin,'X-CSRF-Token':workspace.session.csrf},
  data:{requestId:randomUUID(),command},
 });
 expect(response.status(),command.type).toBe(200);
}

export async function prepareDemoScope(page:Page,prepared:PreparedDemoScope){
 const {access,data}=await readDemoAccess(page);
 const report=access.preflight;
 if(!report)throw Error('Demo access preflight is unavailable');
 expect(report.lastAdminSafe).toBe(true);
 expect(report.invalidProjectTasks,'Existing Project Tasks must have a valid Team').toEqual([]);
 for(const memberId of report.unresolvedMembers){
  const fresh=await readDemoAccess(page),rows=fresh.access.memberships;
  const team=data.teams.find(item=>item.active&&!rows.some(row=>row.memberId===memberId&&row.teamId===item.id&&row.source&&row.source!=='MANUAL'));
  if(!team)throw Error('An active demo Team is required');
  const original=rows.find(row=>row.memberId===memberId&&row.teamId===team.id);
  await send(page,fresh,{type:'SET_MEMBER_TEAM_ROLE',memberId,teamId:team.id,role:original?.role??'TEAM_MEMBER',active:true,expectedVersion:original?.version??null});
  prepared.members.push({memberId,teamId:team.id,original});
 }
 for(const id of report.unscopedProjects){
  const team=data.teams.find(item=>item.active);
  if(!team)throw Error('An active demo Team is required');
  await send(page,await readDemoAccess(page),{type:'SET_PROJECT_TEAMS',projectId:id,expectedTeamIds:[],teamIds:[team.id]});
  prepared.projects.push({id,teamId:team.id});
 }
}

export async function restoreDemoScope(page:Page,prepared:PreparedDemoScope){
 const errors:unknown[]=[];
 for(const project of [...prepared.projects].reverse()){
  try{
   await send(page,await readDemoAccess(page),{type:'SET_PROJECT_TEAMS',projectId:project.id,expectedTeamIds:[project.teamId],teamIds:[]});
  }catch(error){errors.push(error);}
 }
 for(const item of [...prepared.members].reverse()){
  try{
   const fresh=await readDemoAccess(page),row=fresh.access.memberships.find(entry=>entry.memberId===item.memberId&&entry.teamId===item.teamId);
   if(!row)throw Error('Temporary demo membership disappeared');
   await send(page,fresh,{type:'SET_MEMBER_TEAM_ROLE',memberId:item.memberId,teamId:item.teamId,
    role:item.original?.role??'TEAM_MEMBER',active:item.original?.active??false,expectedVersion:row.version});
  }catch(error){errors.push(error);}
 }
 if(errors.length)throw new AggregateError(errors,'Failed to restore synthetic demo scope');
}

export async function withPreparedDemoScope(page:Page,exercise:(enableEnforced:()=>Promise<void>)=>Promise<void>){
 const originalMode=(await readDemoAccess(page)).access.mode;
 const prepared:PreparedDemoScope={members:[],projects:[]};
 const errors:unknown[]=[];
 let failed=false,failure:unknown;

 async function setMode(mode:Mode){
  const fresh=await readDemoAccess(page);
  if(fresh.access.mode!==mode)await send(page,fresh,{type:'SET_ACCESS_CUTOVER_MODE',version:fresh.access.version,mode});
 }

 try{
  await setMode('COMPATIBILITY');
  await prepareDemoScope(page,prepared);
  await exercise(()=>setMode('ENFORCED'));
 }catch(error){failed=true;failure=error;}

 for(const cleanup of [()=>setMode('COMPATIBILITY'),()=>restoreDemoScope(page,prepared),()=>setMode(originalMode)]){
  try{await cleanup();}catch(error){errors.push(error);}
 }
 if(failed&&errors.length)throw new AggregateError([failure,...errors],'Browser test and synthetic cleanup failed',{cause:failure});
 if(failed)throw failure;
 if(errors.length)throw new AggregateError(errors,'Failed to restore the synthetic demo workspace');
}
