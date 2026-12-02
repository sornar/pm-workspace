import {memoryActivityPage,type ActivityQuery,type ActivityPage} from './activity-query.ts';
import {MemoryTaskReadRepository} from './read-models/memory-task-read.ts';
import {MemoryOverviewReadRepository} from './read-models/memory-overview.ts';
import type {OverviewPage,OverviewQuery} from '../src/domain/overview-view.ts';
import {MemoryTaskDetailReadRepository} from './read-models/memory-task-detail.ts';
import type {TaskDetailPage} from '../src/domain/task-detail-view.ts';
import {MemoryActionReadRepository} from './read-models/memory-actions.ts';
import {MemorySearchReadRepository} from './read-models/memory-search.ts';
import {MemoryOutcomeReadRepository} from './read-models/memory-outcomes.ts';
import {MemoryPortfolioReadRepository} from './read-models/memory-portfolio.ts';
import {MemoryProjectReviewReadRepository} from './read-models/memory-project-review.ts';
import type {ProjectReviewPage,ProjectReviewQuery} from '../src/domain/project-review.ts';
import type {ProjectReviewSourceReaders} from './read-models/types.ts';
import type {BootstrapReadState} from './bootstrap.ts';
import type {TaskContext} from './task-context.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {actorScope,emptyAccessState,workspaceAdmin} from '../src/domain/access.ts';
import type {ActorScope} from '../src/domain/access.ts';
import type {TaskQuery,TaskQueryPage} from '../src/domain/task-query.ts';
import type {OutcomePortfolioPage,OutcomePortfolioQuery} from '../src/domain/outcome-view.ts';
import type {PortfolioPage,PortfolioQuery} from '../src/domain/portfolio.ts';
import type {KpiRow} from './kpi-store.ts';
import type {ActionReadQuery,SearchReadQuery,SearchPage} from './read-models/types.ts';
import type {ActionPage} from '../src/domain/action-center.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {upgradeLegacyState} from '../src/domain/state-upgrade.ts';
import {mkdir,readFile,rename,writeFile,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';import {randomUUID} from 'node:crypto';
import {DEFAULT_TEAMS,type Member,type State} from '../src/domain/model.ts';
import {publicData} from '../src/domain/engine.ts';
import type {RequestReceipt} from './control-store.ts';
import {fail} from '../src/domain/validation.ts';
import {holdCutover,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';
export interface StateStore {
 readonly cutover?:WriteCutover;
 activityPage?(q:ActivityQuery):Promise<ActivityPage>;
 bootstrapPage?(memberId:string):Promise<BootstrapReadState>;
 taskContext?(memberId:string):Promise<{actor:Member;context:TaskContext}>;
 taskPage?(scope:ActorScope,q:TaskQuery,now:Date):Promise<TaskQueryPage>;
 overviewPage?(scope:ActorScope,q:OverviewQuery,now:Date):Promise<OverviewPage>;
 taskDetailPage?(scope:ActorScope,taskId:string,now:Date):Promise<TaskDetailPage>;
 actionPage?(scope:ActorScope,q:ActionReadQuery,now:Date):Promise<ActionPage>;
 searchPage?(scope:ActorScope,q:SearchReadQuery,kpis:readonly KpiRow[]):Promise<SearchPage>;
 outcomePage?(scope:ActorScope,q:OutcomePortfolioQuery,kpis:KpiRow[],now:Date):Promise<OutcomePortfolioPage>;
 portfolioPage?(scope:ActorScope,q:PortfolioQuery,kpis:readonly KpiRow[],now:Date):Promise<PortfolioPage>;
 projectReviewPage?(scope:ActorScope,q:ProjectReviewQuery,now:Date,readers:ProjectReviewSourceReaders):Promise<ProjectReviewPage>;
 load():Promise<State>;save(before:State,after:State,cutoverIntent?:KpiWriteIntent):Promise<void>;withWriter?<T>(work:()=>Promise<T>,cutoverIntent?:KpiWriteIntent):Promise<T>;receipt?(actor:string,request:string):Promise<RequestReceipt|null>;
}
/** Serializes the complete read/check/write operation. One repository, one Node process. */
export class Repository {
 private store:StateStore;private tail:Promise<void>=Promise.resolve();private reading:Promise<State>|null=null;
 constructor(store:StateStore){this.store=store;}
 get cutover(){return this.store.cutover;}
 private async locked<T>(fn:()=>Promise<T>):Promise<T>{
  const previous=this.tail;let release!:()=>void;this.tail=new Promise<void>(resolve=>{release=resolve;});
  await previous;try{return await fn();}finally{release();}
 }
 async read():Promise<State>{
  if(!this.reading){const reading=this.locked(()=>this.store.load());this.reading=reading;void reading.finally(()=>{if(this.reading===reading)this.reading=null;}).catch(()=>{});}
  return structuredClone(await this.reading);
 }
 async activityPage(q:ActivityQuery):Promise<ActivityPage>{return this.store.activityPage?this.store.activityPage(q):memoryActivityPage(await this.read(),q);}
 async bootstrapPage(memberId:string):Promise<BootstrapReadState>{
  if(this.store.bootstrapPage)return this.store.bootstrapPage(memberId);
  const state=await this.read(),actor=state.members.find(member=>member.id===memberId);if(!actor)fail('FORBIDDEN','บัญชีนี้ไม่มีสิทธิ์ใช้งานพื้นที่ทำงาน',403);
  return {actor:structuredClone(actor),access:structuredClone(state.access??emptyAccessState()),workstreams:getWorkstreams(state)};
 }
 async taskContext(memberId:string):Promise<{actor:Member;context:TaskContext}>{
  if(this.store.taskContext)return this.store.taskContext(memberId);
  const state=await this.read(),actor=state.members.find(member=>member.id===memberId&&member.active);if(!actor)fail('FORBIDDEN','บัญชีนี้ไม่มีสิทธิ์ใช้งานพื้นที่ทำงาน',403);
  const scope=actorScope(state.access,actor),data=publicData(state,workspaceAdmin(scope),DEFAULT_TEAMS,actor.id);
  return {actor:structuredClone(actor),context:{members:data.members,projects:data.projects,...(data.access?{access:data.access}:{})}};
 }
 async taskPage(scope:ActorScope,q:TaskQuery,now=new Date()):Promise<TaskQueryPage>{
  if(this.store.taskPage)return this.store.taskPage(scope,q,now);
  const state=await this.read();return new MemoryTaskReadRepository(state,undefined,now).queryTasks(scope,q);
 }
 async overviewPage(scope:ActorScope,q:OverviewQuery,now=new Date()):Promise<OverviewPage>{
  if(this.store.overviewPage)return this.store.overviewPage(scope,q,now);
  return new MemoryOverviewReadRepository(await this.read(),now).queryOverview(scope,q);
 }
 async taskDetailPage(scope:ActorScope,taskId:string,now=new Date()):Promise<TaskDetailPage>{
  if(this.store.taskDetailPage)return this.store.taskDetailPage(scope,taskId,now);
  return new MemoryTaskDetailReadRepository(await this.read(),now).queryTaskDetail(scope,taskId);
 }
 async actionPage(scope:ActorScope,q:ActionReadQuery,now=new Date()):Promise<ActionPage>{
  if(this.store.actionPage)return this.store.actionPage(scope,q,now);
  return new MemoryActionReadRepository(await this.read(),now).queryActions(scope,q);
 }
 async searchPage(scope:ActorScope,q:SearchReadQuery,kpis:readonly KpiRow[]=[]):Promise<SearchPage>{
  if(this.store.searchPage)return this.store.searchPage(scope,q,kpis);
  return new MemorySearchReadRepository(await this.read(),kpis).search(scope,q);
 }
 async outcomePage(scope:ActorScope,q:OutcomePortfolioQuery,kpis:KpiRow[],now=new Date()):Promise<OutcomePortfolioPage>{
  if(this.store.outcomePage)return this.store.outcomePage(scope,q,kpis,now);
  return new MemoryOutcomeReadRepository(await this.read(),kpis,now).queryOutcomes(scope,q);
 }
 async portfolioPage(scope:ActorScope,q:PortfolioQuery,kpis:readonly KpiRow[]=[],now=new Date()):Promise<PortfolioPage>{
  if(this.store.portfolioPage)return this.store.portfolioPage(scope,q,kpis,now);
  return new MemoryPortfolioReadRepository(await this.read(),kpis,now).queryPortfolio(scope,q);
 }
 async receipt(actor:string,request:string):Promise<RequestReceipt|null>{return this.store.receipt?this.store.receipt(actor,request):null;}
 async projectReviewPage(scope:ActorScope,q:ProjectReviewQuery,now=new Date(),readers:ProjectReviewSourceReaders={}):Promise<ProjectReviewPage>{
  if(this.store.projectReviewPage)return this.store.projectReviewPage(scope,q,now,readers);
  // No production aggregate fallback while the scoped SQL adapter/integration gate is pending.
  fail('DEPENDENCY_UNAVAILABLE','Scoped project review is unavailable in this runtime.',503);
 }
 async transact<T>(change:(s:State)=>{state:State;result:T}|Promise<{state:State;result:T}>,cutoverIntent?:KpiWriteIntent):Promise<T>{
  if(cutoverIntent&&(!this.store.cutover||!this.store.withWriter))holdCutover();
  // A read arriving after a queued mutation must wait for that mutation.
  this.reading=null;
  return this.locked(()=>{const work=async()=>{const before=await this.store.load();const outcome=await change(before);
   if(outcome.state!==before)await this.store.save(before,outcome.state,cutoverIntent);
   return structuredClone(outcome.result);
  };return this.store.withWriter?this.store.withWriter(work,cutoverIntent):work();});
 }
}
export class MemoryStore implements StateStore {
 private state:State;
 constructor(state:State){this.state=structuredClone(state);}
 async load():Promise<State>{return structuredClone(this.state);}
 async projectReviewPage(scope:ActorScope,q:ProjectReviewQuery,now:Date,readers:ProjectReviewSourceReaders){return new MemoryProjectReviewReadRepository(await this.load(),now,readers).queryProjectReview(scope,q);}
 async save(_before:State,after:State):Promise<void>{this.state=structuredClone(after);}
}
/** Only used in explicit loopback demo mode. Never a fallback for unavailable Google APIs. */
export class FileStore implements StateStore {
 private path:string;private seed:()=>State;
 constructor(path:string,seed:()=>State){this.path=path;this.seed=seed;}
 async projectReviewPage(scope:ActorScope,q:ProjectReviewQuery,now:Date,readers:ProjectReviewSourceReaders){return new MemoryProjectReviewReadRepository(await this.load(),now,readers).queryProjectReview(scope,q);}
 async load():Promise<State>{
  try{const raw=await readFile(this.path,'utf8');const state=upgradeLegacyState(JSON.parse(raw));
   for(const key of ['members','projects','tasks','links','updates','activity'] as const)if(!Array.isArray(state[key]))fail('DEMO_DATA','ไฟล์ข้อมูลสาธิตไม่ถูกต้อง');
   validateState(state);return materializeCurrent(state);
  }catch(error){
   if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   const state=this.seed();await this.save(state,state);return structuredClone(state);
  }
 }
 async save(_before:State,after:State):Promise<void>{
  validateState(after);await mkdir(dirname(this.path),{recursive:true});const temp=`${this.path}.${randomUUID()}.tmp`;
  try{await writeFile(temp,JSON.stringify(after,null,2),{encoding:'utf8',mode:0o600});await rename(temp,this.path);}
  catch(error){await unlink(temp).catch(()=>{});throw error;}
 }
}
