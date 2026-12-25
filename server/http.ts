import {normalizeOutcomeQuery} from '../src/domain/outcome-view.ts';
import {normalizePortfolioQuery} from '../src/domain/portfolio.ts';
import {outcomeDependency,readKpiCatalog} from './outcome-read.ts';
import type {CommandContext} from '../src/domain/engine.ts';
import {hiddenPlanningIds} from '../src/domain/planning-visibility.ts';
import type {ActionCategory} from '../src/domain/action-center.ts';

import {getUserPreferences} from '../src/domain/preferences.ts';
import {notificationPage} from '../src/domain/notifications.ts';
import {automationState,publicEndpoint} from '../src/domain/automation.ts';
import {validatePublicWebhookUrl,type DnsResolver} from './webhook-security.ts';
import {encryptIntegrationSecret} from './integration-secrets.ts';
import {normalizeTaskQuery} from '../src/domain/task-query.ts';
import {normalizeOverviewQuery} from '../src/domain/overview-view.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {buildWorkspaceBootstrap,type BootstrapReadState} from './bootstrap.ts';
import {existingIssueKpiIds,issueView} from '../src/domain/issues.ts';
import {isIssue,isPrivateAction,isPrivateKind,receiptResult} from '../src/domain/private-records.ts';
import {releaseCenterView,releaseAnnouncement} from '../src/domain/release-center.ts';
import {releaseMetadata} from '../src/lib/release.ts';
import {prepareUpload,uploadWorker,fileAccess,availableCapacity,issueStorage,type IssueStorage} from './issue-storage.ts';
import {createHmac,randomUUID} from 'node:crypto';
import {isPlanningCommand} from '../src/domain/planning-validation.ts';
import {jsonLog,requestRoute,safeErrorCode,type LogSink} from './observability.ts';
import {normalizeProjectReviewQuery} from '../src/domain/project-review.ts';
import {reviewCounts,reviewSnapshot} from '../src/domain/project-review-brief.ts';
import type {ReviewAdvisor} from './review-responses.ts';
import type {ReadinessCheck} from './readiness.ts';
import type {AutomationRuntime} from './automation-runtime.ts';
import type {ScimService} from './scim.ts';
import type {GoogleGroupsProvisioner} from './google-groups.ts';
import {emptyProvisioningState} from '../src/domain/provisioning.ts';
export interface ApiObservability {readiness?:ReadinessCheck;log?:LogSink;}
import {dispatchKpiPeriod,kpiPeriodRoute} from './kpi-period-http.ts';
import {dispatchRecurringBau,recurringBauRoute} from './bau-http.ts';
import type {BauService} from './bau-service.ts';
import type {KpiPeriodService} from './kpi-period-service.ts';
export interface ApiServices {issueStorage?:IssueStorage;automationRuntime?:AutomationRuntime;webhookResolver?:DnsResolver;scim?:ScimService;googleGroups?:GoogleGroupsProvisioner;kpiPeriods?:KpiPeriodService;recurringBau?:BauService;reviewAdvisor?:ReviewAdvisor;}
import {MemoryLoginLimiter,loginBucket,callerAddress,type LoginLimiter} from './login-limiter.ts';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Repository} from './store.ts';import type {Identity,SessionClaims,ChallengeClaims} from './auth.ts';
import {issueChallenge,issueSession,unseal,sameSecret,authenticateGoogle,verifyGoogleCredential,SESSION_SECONDS} from './auth.ts';
import {signupStatus} from '../src/domain/registration.ts';
import {lastLoginTimes} from '../src/domain/member-history.ts';
import {applyCommand,activeActor,publicData,commandHash} from '../src/domain/engine.ts';import {DEFAULT_TEAMS,WORK_TYPES,type Command,type State,type Member} from '../src/domain/model.ts';
import {accessEnforced,actorScope,can,workspaceAdmin,type ActorScope} from '../src/domain/access.ts';
import {taskParents} from '../src/domain/task-hierarchy.ts';
import {fteActualDetail,fteMemberDetail,fteRequests,fteReviewQueue,fteSummary,fteTaskDetail} from '../src/domain/fte-view.ts';
import {DomainError,fail,record,text,identifier,dateOnly,parseEnvelope} from '../src/domain/validation.ts';
import {recordLogin} from './login-history.ts';
import {serveKpiAsset} from './kpi-assets.ts';
import {DemoKpiStore,type KpiStore} from './kpi-store.ts';
import {kpiPage} from './kpi-read.ts';
import {KpiService,versioned} from './kpi-protocol.ts';
import {cutoverRecoveryPrincipal,holdCutover,knownCutoverRejection,reserveInternalWrite,type KpiWriteIntent} from './write-cutover.ts';
export interface ApiConfig {workspaceId?:string;mode:'demo'|'google';vercel?:boolean;origin:string;secret:string;googleClientId:string;cronSecret?:string;cronHost?:string;integrationEncryptionKey?:string;writeCutoverHold?:boolean;}
const SESSION='pm_session',CHALLENGE='pm_challenge';
const legacyKpiWrites=new Set(['/api/kpi/records','/api/kpi/delete']);
const heldPostRoutes=new Set([
 '/api/project-review/brief',
 '/api/commands','/api/issues/files','/api/kpi/commands','/api/kpi-periods/commands','/api/kpi-periods/outcome/check',
 '/api/recurring-bau/commands','/api/auth/demo','/api/auth/google',...legacyKpiWrites,
]);
function isHeldCutoverRoute(method:string,path:string,cronRoute:boolean):boolean{
 // The SCIM limiter mutates storage even on reads and unsupported methods.
 if(cronRoute||path.startsWith('/api/scim/v2/'))return true;
 if(method==='POST')return heldPostRoutes.has(path);
 return method==='GET'&&(path==='/api/auth/status'||path==='/api/kpi/outcome'||
  /^\/api\/kpi-periods\/outcome\/[^/]+$/.test(path)||path.startsWith('/api/recurring-bau/outcome/'));
}
function writeCutoverHeld(res:ServerResponse):true{
 res.statusCode=503;
 res.setHeader('Cache-Control','no-store');
 res.end();
 return true;
}
function cookies(req:IncomingMessage):Record<string,string>{
 const result:Record<string,string>={};for(const item of (req.headers.cookie??'').split(';')){const i=item.indexOf('=');if(i>0)result[item.slice(0,i).trim()]=item.slice(i+1).trim();}return result;
}
function cookie(name:string,value:string,secure:boolean,maxAge:number,path='/'):string{return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure?'; Secure':''}`;}
function json(res:ServerResponse,status:number,data:unknown){res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(data));}
function scimJson(res:ServerResponse,status:number,data:unknown){res.statusCode=status;res.setHeader('Content-Type','application/scim+json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(data));}
function body(req:IncomingMessage,max=65_536):Promise<unknown>{
 if(Number(req.headers['content-length'])>max){req.resume();return Promise.reject(new DomainError('PAYLOAD_TOO_LARGE','ข้อมูลมีขนาดใหญ่เกินไป',413));}
 const contentType=req.headers['content-type']?.toLowerCase()??'';
 if(!contentType.startsWith('application/json')&&!contentType.startsWith('application/scim+json'))return Promise.reject(new DomainError('CONTENT_TYPE','ต้องส่งข้อมูลแบบ application/json หรือ application/scim+json',415));
 return new Promise((resolve,reject)=>{
  let size=0,tooLarge=false;const chunks:Buffer[]=[];
  req.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>max){if(!tooLarge){tooLarge=true;chunks.length=0;reject(new DomainError('PAYLOAD_TOO_LARGE','ข้อมูลมีขนาดใหญ่เกินไป',413));}}else if(!tooLarge)chunks.push(chunk);});
  req.on('end',()=>{if(tooLarge)return;try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(new DomainError('VALIDATION','JSON ไม่ถูกต้อง',400));}});
  req.on('error',reject);
 });
}
function publicMember(m:Member){const {googleSub,...member}=m;void googleSub;return member;}
function strictQuery(url:URL,allowed:string[],message='Invalid FTE query parameter.'){for(const key of url.searchParams.keys())if(!allowed.includes(key))fail('VALIDATION',message,400);for(const key of allowed)if(url.searchParams.getAll(key).length>1)fail('VALIDATION',message,400);}
function requiredQuery(url:URL,key:string):string{const value=url.searchParams.get(key);if(value===null||value==='')fail('VALIDATION',`Missing ${key}.`,400);return value;}
export function checkActorScope(state:State,claims:SessionClaims):{actor:Member;scope:ActorScope}{
 const actor=activeActor(state,claims.uid);if(actor.googleSub!==claims.sub)fail('FORBIDDEN','บัญชี Google ไม่ตรงกับสมาชิก',403);
 return {actor,scope:actorScope(state.access,actor)};
}
const derivedBauRequest=/^bau_[0-9a-f]{38}$/;
const directWorkspaceTargets=new Set<Command['type']>([
 'CREATE_TASK','CREATE_SUBTASK','UPDATE_TASK','TRANSITION_TASK','APPROVE_TASK','RETURN_TASK','ADD_UPDATE','SET_LINKS',
 'CREATE_PROJECT','UPDATE_PROJECT','ARCHIVE_PROJECT','CREATE_WORKSTREAM','UPDATE_WORKSTREAM','SET_WORKSTREAM_ACTIVE',
 'INVITE_MEMBER','REVIEW_SIGNUP','UPDATE_MEMBER','SET_MEMBER_TEAM_ROLE','SET_PROJECT_TEAMS','SET_ACCESS_CUTOVER_MODE','SAVE_VIEW','DELETE_VIEW',
]);
function workspaceRecoveryAuthority(state:State,scope:ActorScope,command:Command):string{
 const referenced=new Set<string>(),values:unknown[]=[command];
 while(values.length){
  const value=values.pop();
  if(typeof value==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value))referenced.add(value);
  else if(value&&typeof value==='object')for(const child of Object.values(value))values.push(child);
 }
 const related=(id:string)=>referenced.has(id),direct=directWorkspaceTargets.has(command.type),parents=taskParents(state);
 for(const id of referenced){const parent=parents.get(id);if(parent)referenced.add(parent);}
 const byId=<T extends {id:string}>(rows:T[])=>rows.sort((a,b)=>a.id.localeCompare(b.id));
 const tasks=byId(state.tasks.filter(row=>!direct||related(row.id)));
 for(const task of tasks){referenced.add(task.ownerId);referenced.add(task.workstream);referenced.add(task.projectId);}
 const projects=byId(state.projects.filter(row=>!direct||related(row.id)));
 for(const project of projects)referenced.add(project.ownerId);
 const workstreams=byId(getWorkstreams(state).filter(row=>!direct||related(row.id)));
 const current=byId((state.current??[]).filter(row=>{
  if(isPrivateKind(row.kind)&&!isPrivateAction(command.type))return false;
  if(row.kind==='login'||row.kind==='workstream'||row.kind==='preferences')return false;
  if(!direct||related(row.entityId))return true;
  if(row.kind!=='planning')return false;
  const doc=row.body.document as {generatedTaskIds?:Record<string,string>}|undefined;
  return Object.values(doc?.generatedTaskIds??{}).some(related);
 }));
 // A changed role, target owner or scope invalidates only the replay proof. No command is executed here.
 return JSON.stringify([accessEnforced(state),scope.workspaceRole,[...scope.teamRoles],
  tasks.map(row=>[row.id,row.ownerId,row.projectId,row.workstream,row.requiresReview,row.status,parents.get(row.id)]),
  projects.map(row=>[row.id,row.ownerId,row.archived]),workstreams.map(row=>[row.id,row.teamId,row.active!==false]),
  byId(state.members.filter(row=>!direct||related(row.id))).map(row=>[row.id,row.active,row.role]),
  byId((state.access?.projectTeams??[]).filter(row=>!direct||related(row.projectId))).map(row=>[row.projectId,row.teamId]),
  current.map(row=>[row.kind,row.entityId,row.body]),
  ...(!direct?[state.fte,state.automation?.rules,state.automation?.notifications?.map(row=>[row.id,row.recipientId]),state.outcomeLinks]:[]),
 ]);
}
function checkBootstrapScope(snapshot:BootstrapReadState,claims:SessionClaims):{actor:Member;scope:ActorScope}{
 const actor=snapshot.actor;if(!actor.active)fail('FORBIDDEN','บัญชีนี้ถูกปิดใช้งาน',403);if(actor.googleSub!==claims.sub)fail('FORBIDDEN','บัญชี Google ไม่ตรงกับสมาชิก',403);
 return {actor,scope:actorScope(snapshot.access,actor)};
}
export function createApiHandler(config:ApiConfig,repository:Repository,verify?:(credential:string)=>Promise<Identity>,kpiStore?:KpiStore,loginLimiter:LoginLimiter=new MemoryLoginLimiter(),observability:ApiObservability={},services:ApiServices={}){
 const kpis=kpiStore??(config.mode==='demo'?new DemoKpiStore():null);
 const storage=services.issueStorage??(config.mode==='demo'?undefined:issueStorage());
 const kpiService=kpis?new KpiService(kpis):null;
 const teamDefinitions=async()=>kpis?(await kpis.teams()).map(team=>({id:team.team_id,name:team.team_name,sortOrder:team.sort_order,active:team.is_active})):structuredClone(DEFAULT_TEAMS);
 const verifyIdentity=verify??((credential:string)=>verifyGoogleCredential(credential,config.googleClientId));
 return async(req:IncomingMessage,res:ServerResponse):Promise<boolean>=>{
  const url=new URL(req.url??'/','http://internal.invalid');if(!url.pathname.startsWith('/api/'))return false;
  const requestId=randomUUID(),started=performance.now(),log=observability.log??jsonLog;let errorCode:string|undefined,operation:string|undefined,durableRequestId:string|undefined;
  res.setHeader('X-Request-ID',requestId);
  res.once('finish',()=>log({event:'request',requestId,route:requestRoute(url.pathname),method:['GET','POST','PUT','DELETE','PATCH','OPTIONS','HEAD'].includes(req.method??'')?req.method:'OTHER',status:res.statusCode,durationMs:Math.round(performance.now()-started),...(operation?{operation}:{}),...(durableRequestId?{durableRequestId}:{}),...(errorCode?{errorCode}:{})}));
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  const secure=new URL(config.origin).protocol==='https:';
  try{
   // Only the two internal cron routes accept the provider's exact deployment hostname.
   const method=req.method??'GET',path=url.pathname;
   const cronRoute=(method==='GET'||method==='POST')&&(path==='/api/internal/automation/tick'||path==='/api/internal/provisioning/google-groups/sync');
   // Return an ambiguous hold before origin or auth can give a legacy client
   // a definite rejection that clears its pending request.
   if(config.writeCutoverHold===true&&isHeldCutoverRoute(method,path,cronRoute)){
    errorCode='WRITE_CUTOVER_HELD';
    return writeCutoverHeld(res);
   }
   const cronHost=cronRoute&&config.cronHost!==undefined&&req.headers.host===config.cronHost;
   if(req.headers.host!==new URL(config.origin).host&&!cronHost)fail('ORIGIN','โดเมนไม่ตรงกับ APP_URL',403);
   if(path==='/api/internal/automation/tick'&&(method==='GET'||method==='POST')){
    strictQuery(url,[],'Invalid query parameter.');
    if(req.headers.origin||req.headers['sec-fetch-site']==='cross-site')fail('FORBIDDEN','Internal automation endpoint does not accept browser-origin requests.',403);
    const expected=config.cronSecret??'';if(!expected||!sameSecret(req.headers.authorization,`Bearer ${expected}`))fail('UNAUTHENTICATED','Automation scheduler authority is invalid.',401);
    if(!services.automationRuntime)fail('CONFIG','Automation runtime is not configured.',503);
    const run=await services.automationRuntime.tick(undefined,{secret:config.secret,requestId});json(res,200,{run});return true;
   }
   if(path==='/api/internal/provisioning/google-groups/sync'&&(method==='GET'||method==='POST')){
    strictQuery(url,[],'Invalid query parameter.');
    if(req.headers.origin||req.headers['sec-fetch-site']==='cross-site')fail('FORBIDDEN','Internal provisioning endpoint does not accept browser-origin requests.',403);
    const expected=config.cronSecret??'';if(!expected||!sameSecret(req.headers.authorization,`Bearer ${expected}`))fail('UNAUTHENTICATED','Provisioning scheduler authority is invalid.',401);
    const state=await repository.read();if(state.provisioning?.mode!=='GOOGLE_GROUP'){json(res,200,{skipped:true,reason:'GOOGLE_GROUP_NOT_AUTHORITATIVE'});return true;}
    if(!services.googleGroups)fail('CONFIG','Google Group provisioning runtime is not configured.',503);
    const run=await services.googleGroups.sync({secret:config.secret,requestId});json(res,200,{run});return true;
   }
   if(path.startsWith('/api/scim/v2/')){
    if(req.headers.origin||req.headers['sec-fetch-site']==='cross-site')fail('FORBIDDEN','SCIM endpoints do not accept browser-origin requests.',403);
    const limiterIntent=await reserveInternalWrite(repository.cutover,config.secret,'limiter','scim',requestId);
    await loginLimiter.consume([
     loginBucket(config.secret,'scim-credential',req.headers.authorization??'missing',120),
     loginBucket(config.secret,'scim-ip',callerAddress(req,config.vercel),240),
     loginBucket(config.secret,'scim-global','requests',1000)
    ],limiterIntent);
    if(!services.scim)fail('CONFIG','SCIM runtime is not configured.',503);
    const supported=['GET','POST','PATCH'];if(!supported.includes(method))fail('METHOD_NOT_ALLOWED','SCIM method is not supported.',405);
    const payload=method==='GET'?undefined:await body(req);
    const result=await services.scim.handle({method,path:path.slice('/api/scim/v2'.length),query:url.searchParams,headers:{authorization:req.headers.authorization},body:payload},{secret:config.secret,requestId});
    scimJson(res,result.status,result.body);return true;
   }
   if(method!=='GET'){
    if(req.headers.origin!==config.origin||req.headers['sec-fetch-site']==='cross-site')fail('CSRF','คำขอไม่ได้มาจากเว็บไซต์นี้',403);
   }
   const jar=cookies(req);
   const session=():SessionClaims=>{
    const s=unseal<SessionClaims>(jar[SESSION],config.secret,'session');
    if(typeof s.uid!=='string'||typeof s.sub!=='string'||typeof s.csrf!=='string')fail('UNAUTHENTICATED','เซสชันไม่ถูกต้อง',401);return s;
   };
   const checkActor=(state:State,s:SessionClaims)=>checkActorScope(state,s).actor;
   const scoped=async(s:SessionClaims)=>{const snapshot=await repository.bootstrapPage(s.uid);return {snapshot,...checkBootstrapScope(snapshot,s)};};
   const csrf=(s:SessionClaims)=>{if(!sameSecret(req.headers['x-csrf-token'],s.csrf))fail('CSRF','กรุณารีเฟรชก่อนส่งคำขออีกครั้ง',403);};
   const loginNonce=()=>{const c=unseal<ChallengeClaims>(jar[CHALLENGE],config.secret,'challenge');if(!sameSecret(c.nonce,req.headers['x-login-nonce']))fail('CSRF','กรุณาเปิดหน้าลงชื่อเข้าใช้อีกครั้ง',403);return c.nonce;};
   const loggedIn=(member:Member)=>{const s=issueSession(member,config.secret);res.setHeader('Set-Cookie',[cookie(SESSION,s.token,secure,SESSION_SECONDS),cookie(CHALLENGE,'',secure,0,'/api/auth')]);json(res,200,{ok:true});};
   if(path==='/api/recurring-bau'||path.startsWith('/api/recurring-bau/')){
    const claims=session(),route=recurringBauRoute(method,url);
    const needsBody=route.kind==='command'||route.kind==='definition-preview'||route.kind==='future-preview';
    if(needsBody)csrf(claims);
    if(!services.recurringBau)fail('DEPENDENCY_UNAVAILABLE','Recurring BAU is not configured.',503);
    const input=needsBody?await body(req,1_048_576):undefined;
    operation='recurring_bau_'+route.kind;
    if(route.kind==='command'&&input&&typeof input==='object'&&'requestId' in input)durableRequestId=identifier(input.requestId);
    json(res,200,await dispatchRecurringBau(services.recurringBau,claims,route,input));return true;
   }
   if(path==='/api/kpi-periods'||path.startsWith('/api/kpi-periods/')){
    const claims=session(),route=kpiPeriodRoute(method,url);
    if(route.kind==='command'||route.kind==='backfill-preview')csrf(claims);
    if(!services.kpiPeriods)fail('DEPENDENCY_UNAVAILABLE','KPI period storage is not configured.',503);
    const input=route.kind==='command'||route.kind==='backfill-preview'?await body(req,1_048_576):undefined;
    operation='kpi_period_'+route.kind;
    if(route.kind==='command'&&input&&typeof input==='object'&&'requestId' in input){
     durableRequestId=identifier(input.requestId);
    }
    json(res,200,await dispatchKpiPeriod(services.kpiPeriods,claims,route,input));return true;
   }
   if(path==='/api/auth/status'&&method==='GET'){
    const s=session(),state=await repository.read(),member=state.members.find(m=>m.id===s.uid&&m.googleSub===s.sub);
    if(!member)fail('UNAUTHENTICATED','กรุณาเข้าสู่ระบบอีกครั้ง',401);
    const status=member.active?'authenticated':signupStatus(state,member.id);
    if(status==='authenticated'&&!lastLoginTimes(state).has(member.id)){
     const intent=await reserveInternalWrite(repository.cutover,config.secret,'auth','first-login-audit',requestId);
     await repository.transact(current=>{
      const active=current.members.find(m=>m.id===s.uid&&m.googleSub===s.sub);
      if(!active)fail('UNAUTHENTICATED','กรุณาเข้าสู่ระบบอีกครั้ง',401);
      if(!active.active||lastLoginTimes(current).has(active.id))return {state:current,result:null};
      return {state:recordLogin(current,active).state,result:null};
     },intent);
    }
    json(res,200,{status:status==='pending'||status==='authenticated'?status:'rejected',csrf:s.csrf,expiresAt:s.exp});return true;
   }
   if(path==='/api/bootstrap'&&method==='GET'){
    strictQuery(url,[],'Invalid bootstrap query parameter.');const s=session(),checked=await scoped(s),teams=await teamDefinitions();
    const sessionInfo={storage:config.mode==='google'?'supabase' as const:'demo' as const,actor:publicMember(checked.actor),csrf:s.csrf,mode:config.mode,workspaceId:config.workspaceId??config.mode};
    const bootstrap=buildWorkspaceBootstrap({session:sessionInfo,teams,workstreams:checked.snapshot.workstreams,scope:checked.scope,enforced:checked.snapshot.access.cutover?.mode==='ENFORCED',services:{kpiPeriods:Boolean(services.kpiPeriods),recurringBau:Boolean(services.recurringBau)}});
    json(res,200,bootstrap);return true;
   }
   if(path==='/api/project-review'&&method==='GET'){
    const s=session(),query=normalizeProjectReviewQuery(url.searchParams),checked=await scoped(s);
    const page=await repository.projectReviewPage(checked.scope,query,new Date(),{...(kpis?{kpis:ids=>kpis.get(ids)}:{})});
    json(res,200,page);return true;
   }
   if(path==='/api/project-review/brief'&&method==='POST'){
    const s=session();csrf(s);
    const query=normalizeProjectReviewQuery(url.searchParams),input=record(await body(req,512));
    const {language,snapshot}=input;
    if(Object.keys(input).length!==2||(language!=='th'&&language!=='en')||
     typeof snapshot!=='string'||!/^\d{1,16}(?:\/\d{1,16}){6}$/.test(snapshot))fail('VALIDATION','Invalid review request.');
    const checked=await scoped(s);
    const page=await repository.projectReviewPage(checked.scope,query,new Date(),{fteAvailable:false});
    const counts=reviewCounts(page.facts);
    if(snapshot!==reviewSnapshot(counts))fail('REVIEW_CHANGED','Refresh the review before requesting a brief.',409);
    const local=()=>{json(res,200,{source:'local'});return true;};
    const advisor=services.reviewAdvisor;
    if(!advisor||!counts.open)return local();
    // Use the same cross-instance admission and cutover controls as other limited routes.
    const intent=await reserveInternalWrite(repository.cutover,config.secret,'limiter','review-brief',requestId);
    try{
     await loginLimiter.consume([loginBucket(config.secret,'review-brief','workspace',1)],intent);
    }catch(error){
     if(error instanceof DomainError&&error.code==='RATE_LIMIT')return local();
     throw error;
    }
    const advice=await advisor(counts,language);
    if(!advice)return local();
    json(res,200,{source:'arsa',...advice});return true;
   }
   if(path==='/api/task-context'&&method==='GET'){
    strictQuery(url,[],'Invalid task context query parameter.');const s=session(),page=await repository.taskContext(s.uid),actor=page.actor;
    if(!actor.active||actor.googleSub!==s.sub)fail('FORBIDDEN','บัญชี Google ไม่ตรงกับสมาชิก',403);json(res,200,page.context);return true;
   }
   if(path==='/api/private-recovery-key'&&method==='GET'){
    strictQuery(url,[]);const s=session();csrf(s);await scoped(s);
    // Only an active session matching this actor can recover their encrypted pending write.
    const binding=['workspace-pending-v1',config.workspaceId??config.mode,config.origin,s.uid,s.sub];
    json(res,200,{key:createHmac('sha256',config.secret).update(JSON.stringify(binding)).digest('base64')});return true;
   }
   if(path==='/api/issues/upload-worker.js'&&method==='GET'){
    strictQuery(url,[]);await scoped(session());
    if(req.headers['sec-fetch-dest']!=='worker'||req.headers['sec-fetch-site']!=='same-origin')fail('FORBIDDEN','Dedicated worker required.',403);
    const worker=uploadWorker(storage);
    res.setHeader('Content-Security-Policy',worker.policy);
    res.setHeader('Content-Type','application/javascript; charset=utf-8');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Referrer-Policy','no-referrer');
    res.end(worker.script);return true;
   }
   if(path==='/api/issues/files'&&(method==='POST'||method==='GET')){
    const s=session();csrf(s);strictQuery(url,[]);
    const state=await repository.read(),actor=checkActor(state,s);
    if(method!=='POST')fail('VALIDATION','POST required.',405);
    json(res,200,await fileAccess(storage,state,actor,await body(req,2048)));return true;
   }
   if(path==='/api/issues'&&method==='GET'){
    strictQuery(url,[]);const s=session(),state=await repository.read(),{actor,scope}=checkActorScope(state,s);
    const [teams,catalog]=await Promise.all([teamDefinitions(),kpis?outcomeDependency('kpi',requestId,log,()=>readKpiCatalog(kpis)):[]]);
    const kpiIds=catalog.filter(row=>!accessEnforced(state)||workspaceAdmin(scope)||scope.visibleTeamIds.has(row.team_id)).map(row=>row.id);
    const view=issueView(state,actor,new Date().toISOString(),{teams,kpiIds,version:releaseMetadata.version});
    view.fileStorage=await availableCapacity(storage,state,workspaceAdmin(scope));json(res,200,view);return true;
   }
   if(path==='/api/changelog'&&method==='GET'){
    strictQuery(url,['latest']);const s=session(),state=await repository.read(),actor=checkActor(state,s);
    const latest=url.searchParams.get('latest');
    if(latest!==null&&latest!=='1')fail('VALIDATION','Invalid release filter.');
    json(res,200,latest?releaseAnnouncement(state,actor):releaseCenterView(state,actor,await teamDefinitions()));return true;
   }
   if(path==='/api/preferences'&&method==='GET'){
    strictQuery(url,[],'Invalid query parameter.');const s=session(),state=await repository.read(),actor=checkActor(state,s);
    json(res,200,getUserPreferences(state,actor.id));return true;
   }
   if(path==='/api/notifications'&&method==='GET'){
    strictQuery(url,['unread','limit','cursor','issues'],'Invalid notification query parameter.');const s=session(),state=await repository.read(),checked=checkActorScope(state,s),actor=checked.actor;
    const limit=Number(url.searchParams.get('limit')??20);if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','Invalid notification limit.',400);
    const unreadRaw=url.searchParams.get('unread');if(unreadRaw!==null&&!['true','false'].includes(unreadRaw))fail('VALIDATION','Invalid unread filter.',400);
    const cursor=url.searchParams.get('cursor')??'';if(cursor)identifier(cursor);
    const page=notificationPage(state,actor,{...(unreadRaw!==null?{unread:unreadRaw==='true'}:{}),limit,...(cursor?{cursor}:{})},checked.scope);
    if(url.searchParams.get('issues')==='1'){
     const view=issueView(state,actor,new Date().toISOString());
     const awaiting=view.issues.filter(i=>i.awaitingMe).length+view.transfers.length;
     const issues=view.notifications.filter(n=>!n.read);
     json(res,200,{...page,awaiting,issues:issues.slice(0,limit),unreadCount:page.unreadCount+issues.length});
    }else json(res,200,page);
    return true;
   }
   if(path==='/api/automation/rules'&&method==='GET'){
    strictQuery(url,[],'Invalid automation query parameter.');const s=session(),state=await repository.read(),checked=checkActorScope(state,s),admin=workspaceAdmin(checked.scope);
    const teamManager=admin||[...checked.scope.visibleTeamIds].some(teamId=>can(checked.scope,'automation.manage',teamId));
    if(!teamManager)fail('FORBIDDEN','Automation rules are available only to Workspace Admins and assigned Team PMs.',403);
    const items=automationState(state).rules.filter(rule=>!rule.deletedAt&&(admin||rule.teamId!==null&&rule.teamId!==undefined&&can(checked.scope,'automation.manage',rule.teamId))).map(rule=>structuredClone(rule));
    json(res,200,{items});return true;
   }
   if(path==='/api/automation/endpoints'&&method==='GET'){
    strictQuery(url,[],'Invalid automation query parameter.');const s=session(),state=await repository.read(),checked=checkActorScope(state,s);
    if(!workspaceAdmin(checked.scope))fail('FORBIDDEN','Only a Workspace Admin can view integration endpoints.',403);
    const automation=automationState(state);
    json(res,200,{items:automation.endpoints.filter(endpoint=>!endpoint.deletedAt).map(endpoint=>{
     const latest=automation.outbox.filter(row=>row.endpointId===endpoint.id).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
     return {...publicEndpoint(endpoint),deliveryStatus:latest?.status??'READY'};
    })});return true;
   }
   if(path==='/api/provisioning'&&method==='GET'){
    strictQuery(url,[],'Invalid provisioning query parameter.');const s=session(),state=await repository.read(),checked=checkActorScope(state,s);
    if(!workspaceAdmin(checked.scope))fail('FORBIDDEN','Only a Workspace Admin can view enterprise provisioning.',403);
    const p=state.provisioning??emptyProvisioningState(),mappings=(p.groupMappings??[]).map(row=>structuredClone(row)),blocked=p.deprovisions.filter(row=>row.status==='BLOCKED').map(row=>({id:row.id,memberId:row.memberId,source:row.source,status:row.status,blockers:structuredClone(row.blockers),version:row.version,updatedAt:row.updatedAt}));
    const readiness={MANUAL:{ready:true,reason:''},SCIM:{ready:Boolean(p.scimTokenHashes?.length&&mappings.some(row=>row.source==='SCIM')),reason:!p.scimTokenHashes?.length?'Create a SCIM bearer token before switching.':!mappings.some(row=>row.source==='SCIM')?'Configure at least one SCIM Group mapping before switching.':''},GOOGLE_GROUP:{ready:Boolean(services.googleGroups&&mappings.some(row=>row.source==='GOOGLE_GROUP')),reason:!services.googleGroups?'Google Directory delegation is not configured on the server.':!mappings.some(row=>row.source==='GOOGLE_GROUP')?'Configure at least one Google Group mapping before switching.':''}};
    json(res,200,{mode:p.mode,version:p.version,updatedAt:p.updatedAt,updatedBy:p.updatedBy,scimTokenConfigured:Boolean(p.scimTokenHashes?.length),googleDirectoryConfigured:Boolean(services.googleGroups),mappings,blockedDeprovisions:blocked,assignmentCounts:{SCIM:p.assignments.filter(row=>row.source==='SCIM').length,GOOGLE_GROUP:p.assignments.filter(row=>row.source==='GOOGLE_GROUP').length},readiness});return true;
   }
   if(path==='/api/outcomes'&&method==='GET'){
    const claims=session(),query=normalizeOutcomeQuery(url.searchParams);
    const checked=await outcomeDependency('pm',requestId,log,()=>scoped(claims));
    if(!kpis)fail('DEPENDENCY_UNAVAILABLE','KPI data is not configured.',503);
    const catalog=await outcomeDependency('kpi',requestId,log,()=>readKpiCatalog(kpis));
    json(res,200,await repository.outcomePage(checked.scope,query,catalog,new Date()));return true;
   }
   if(path==='/api/portfolio'&&method==='GET'){
    const claims=session(),query=normalizePortfolioQuery(url.searchParams),checked=await scoped(claims);
    if(!kpis)fail('DEPENDENCY_UNAVAILABLE','KPI data is not configured.',503);
    const catalog=await outcomeDependency('kpi',requestId,log,()=>readKpiCatalog(kpis));
    json(res,200,await repository.portfolioPage(checked.scope,query,catalog,new Date()));return true;
   }
   if(path==='/api/actions'&&method==='GET'){
    strictQuery(url,['category','limit','cursor'],'Invalid query parameter.');const s=session(),checked=await scoped(s);
    const limit=Number(url.searchParams.get('limit')??50);if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('VALIDATION','Invalid action limit.',400);
    const category=url.searchParams.get('category')??'';if(category&&!['task','fte','governance','access'].includes(category))fail('VALIDATION','Invalid action category.',400);
    json(res,200,await repository.actionPage(checked.scope,{...(category?{category:category as ActionCategory}:{}),limit,...(url.searchParams.get('cursor')?{cursor:url.searchParams.get('cursor')!}:{})},new Date()));return true;
   }
   if(path==='/api/search'&&method==='GET'){
    strictQuery(url,['q','limit'],'Invalid query parameter.');const s=session(),checked=await scoped(s);
    const q=(url.searchParams.get('q')??'').trim(),limit=Number(url.searchParams.get('limit')??20);if(q.length<2||q.length>200)fail('VALIDATION','Invalid search query.',400);if(!Number.isSafeInteger(limit)||limit<1||limit>50)fail('VALIDATION','Invalid search limit.',400);
    const catalog=kpis?await outcomeDependency('kpi',requestId,log,()=>readKpiCatalog(kpis)):[];
    json(res,200,await repository.searchPage(checked.scope,{q,limit},catalog));return true;
   }
   if(path==='/api/tasks'&&method==='GET'){
    const claims=session(),checked=await scoped(claims),query=normalizeTaskQuery(url.searchParams);
    json(res,200,await repository.taskPage(checked.scope,query,new Date()));return true;
   }
   if(path==='/api/overview'&&method==='GET'){
    const claims=session(),checked=await scoped(claims),query=normalizeOverviewQuery(url.searchParams);
    json(res,200,await repository.overviewPage(checked.scope,query,new Date()));return true;
   }
   if(path==='/api/task-detail'&&method==='GET'){
    strictQuery(url,['taskId'],'Invalid task detail query parameter.');const claims=session(),checked=await scoped(claims),taskId=identifier(requiredQuery(url,'taskId'));
    json(res,200,await repository.taskDetailPage(checked.scope,taskId,new Date()));return true;
   }
   if(path==='/api/activity'&&method==='GET'){
    const claims=session(),state=await repository.read(),checked=checkActorScope(state,claims),actor=checked.actor,admin=workspaceAdmin(checked.scope);
    const limit=Number(url.searchParams.get('limit')??50),offset=Number(url.searchParams.get('offset')??0),period=Number(url.searchParams.get('days')??0),search=url.searchParams.get('q')??'';
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||![0,1,7,30].includes(period)||search.length>200||['actor','action','entity'].some(key=>(url.searchParams.get(key)??'').length>250))fail('VALIDATION','Invalid activity filters.',400);
    const display=publicData(state,admin,undefined,actor.id);
    const labels=[...display.members.map(m=>({id:m.id,label:m.name})),...display.tasks.map(t=>({id:t.id,label:t.title})),...display.projects.map(p=>({id:p.id,label:p.title})),...display.workstreams.map(w=>({id:w.id,label:w.name})),...display.governance.map(g=>({id:g.id,label:g.title}))];
    const visibleIds=new Set([actor.id,...labels.map(row=>row.id)]),allEntityIds=new Set([...state.members.map(row=>row.id),...state.tasks.map(row=>row.id),...state.projects.map(row=>row.id),...getWorkstreams(state).map(row=>row.id),...(state.current?.filter(row=>row.kind==='governance').map(row=>row.entityId)??[])]);
    const hidden=admin?[]:[...allEntityIds].filter(id=>!visibleIds.has(id));hidden.push(...hiddenPlanningIds(state,actor.id,admin));
    json(res,200,await repository.activityPage({limit,offset,search,actor:url.searchParams.get('actor')??'',action:url.searchParams.get('action')??'',entity:url.searchParams.get('entity')??'',since:period?new Date(Date.now()-period*86400000).toISOString():'',hidden:[...new Set(hidden)],matchingIds:search?labels.filter(r=>r.label.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(r=>r.id):[]}));return true;
   }
   if(path.startsWith('/api/fte/')&&method==='GET'){
    const s=session(),state=await repository.read(),checked=checkActorScope(state,s),actor=checked.actor;
    if(path==='/api/fte/summary'){
     strictQuery(url,['weekStart','team','workstream','member','workType']);const weekStart=dateOnly(requiredQuery(url,'weekStart'));const workType=url.searchParams.get('workType')??'';
     if(workType&&!WORK_TYPES.includes(workType as (typeof WORK_TYPES)[number]))fail('VALIDATION','Invalid Work Type.',400);
     const filters={...(url.searchParams.get('team')?{teamId:identifier(url.searchParams.get('team'))}:{}),...(url.searchParams.get('workstream')?{workstreamId:identifier(url.searchParams.get('workstream'))}:{}),...(url.searchParams.get('member')?{memberId:identifier(url.searchParams.get('member'))}:{}),...(workType?{workType:workType as (typeof WORK_TYPES)[number]}:{})};
     json(res,200,fteSummary(state,actor,weekStart,filters,checked.scope));return true;
    }
    if(path==='/api/fte/actual-detail'){
     strictQuery(url,['weekStart','team','workstream','member','workType']);const weekStart=dateOnly(requiredQuery(url,'weekStart'));const workType=url.searchParams.get('workType')??'';
     if(workType&&!WORK_TYPES.includes(workType as (typeof WORK_TYPES)[number]))fail('VALIDATION','Invalid Work Type.',400);
     const filters={...(url.searchParams.get('team')?{teamId:identifier(url.searchParams.get('team'))}:{}),...(url.searchParams.get('workstream')?{workstreamId:identifier(url.searchParams.get('workstream'))}:{}),...(url.searchParams.get('member')?{memberId:identifier(url.searchParams.get('member'))}:{}),...(workType?{workType:workType as (typeof WORK_TYPES)[number]}:{})};
     json(res,200,fteActualDetail(state,actor,weekStart,filters,checked.scope));return true;
    }
    if(path==='/api/fte/member'){strictQuery(url,['memberId','weekStart']);json(res,200,fteMemberDetail(state,actor,identifier(requiredQuery(url,'memberId')),dateOnly(requiredQuery(url,'weekStart')),checked.scope));return true;}
    if(path==='/api/fte/task'){strictQuery(url,['taskId']);json(res,200,fteTaskDetail(state,actor,identifier(requiredQuery(url,'taskId')),checked.scope));return true;}
    if(path==='/api/fte/reviews'){strictQuery(url,['weekStart']);json(res,200,fteReviewQueue(state,actor,dateOnly(requiredQuery(url,'weekStart')),checked.scope));return true;}
    if(path==='/api/fte/requests'){strictQuery(url,['weekStart']);json(res,200,fteRequests(state,actor,dateOnly(requiredQuery(url,'weekStart')),checked.scope));return true;}
    fail('NOT_FOUND','Unknown FTE endpoint.',404);
   }
   if(path.startsWith('/api/kpi/')){
    const s=session(),state=await repository.read(),checked=checkActorScope(state,s),actor=checked.actor,enforced=accessEnforced(state),admin=workspaceAdmin(checked.scope);
    if(path==='/api/kpi/session'&&method==='GET'){json(res,200,{actor:publicMember(actor),csrf:s.csrf,mode:config.mode,workspaceId:config.workspaceId??config.mode});return true;}
    if(!kpis)fail('CONFIG','KPI database is not configured.',503);
    if(path==='/api/kpi/commands'&&method==='POST'){
     csrf(s);const input=await body(req,4*1024*1024),freshState=await repository.read(),fresh=checkActorScope(freshState,s);
     if(accessEnforced(freshState)&&!workspaceAdmin(fresh.scope))fail('FORBIDDEN','Only a Workspace Admin can mutate KPI data after Team access enforcement.',403);
     const result=await kpiService!.execute({...fresh.actor,admin:workspaceAdmin(fresh.scope)},input,(rid,type)=>{durableRequestId=rid;operation=typeof type==='string'&&['save','delete','restore','previewImport','applyImportRow','undoImportRow','previewUndo'].includes(type)?type:'kpi_command';});json(res,200,result);return true;
    }
    if(path==='/api/kpi/outcome'&&method==='GET'){json(res,200,await kpiService!.outcome(actor,url.searchParams.get('requestId')??''));return true;}
    if(['/api/kpi/audit','/api/kpi/archives','/api/kpi/imports'].includes(path)&&method==='GET'){
     if(enforced&&!admin)fail('FORBIDDEN','Only a Workspace Admin can view KPI audit and recovery collections.',403);
     const offset=Number(url.searchParams.get('offset')??0);if(!Number.isSafeInteger(offset)||offset<0)fail('VALIDATION','Invalid page.',400);
     json(res,200,await kpiService!.read(path.split('/').at(-1)!,100,offset));return true;
    }
    if(path==='/api/kpi/teams'&&method==='GET'){
     const [teams,workstreams]=await Promise.all([kpis.teams(),kpis.workstreams()]),visible=enforced&&!admin?checked.scope.visibleTeamIds:null;
     json(res,200,teams.filter(team=>!visible||visible.has(team.team_id)).map(team=>({...team,workstreams:workstreams.filter(w=>w.team_id===team.team_id&&(!visible||visible.has(w.team_id)))})));return true;
    }
    if(path==='/api/kpi/records'&&method==='GET'){
     const limit=Number(url.searchParams.get('limit')??500),offset=Number(url.searchParams.get('offset')??0);
     if(!Number.isInteger(limit)||limit<1||limit>500||!Number.isSafeInteger(offset)||offset<0)fail('VALIDATION','Invalid KPI page.',400);
     const visibleTeamIds=enforced&&!admin?checked.scope.visibleTeamIds:undefined;const rows=await kpiPage(kpis,limit,offset,visibleTeamIds);json(res,200,rows.map(versioned));return true;
    }
    if(legacyKpiWrites.has(path)&&method==='POST'){csrf(s);fail('VERSION_REQUIRED','Use versioned KPI commands with a stable request ID.',400);}
    fail('NOT_FOUND','Unknown KPI endpoint.',404);
   }
   if(path.startsWith('/api/kpi-app/')&&method==='GET'){
    const s=session();checkActor(await repository.read(),s);
    await serveKpiAsset(path,res);return true;
   }
   if(path==='/api/ready'&&method==='GET'){const ready=observability.readiness?await observability.readiness(requestId,log):config.mode==='demo';if(!ready)errorCode='NOT_READY';json(res,ready?200:503,{ok:ready,requestId});return true;}
   if(path==='/api/health'&&method==='GET'){json(res,200,{ok:true,mode:config.mode});return true;}
   if(path==='/api/auth/config'&&method==='GET'){
    const challenge=issueChallenge(config.secret);res.setHeader('Set-Cookie',cookie(CHALLENGE,challenge.token,secure,600,'/api/auth'));
    const accounts=config.mode==='demo'?(await repository.read()).members.filter(m=>m.active).map(m=>({id:m.id,name:m.name,role:m.role})):undefined;
    json(res,200,{mode:config.mode,clientId:config.mode==='google'?config.googleClientId:undefined,nonce:challenge.nonce,accounts});return true;
   }
   if(path==='/api/auth/demo'&&method==='POST'){
    if(config.mode!=='demo')fail('NOT_FOUND','ไม่พบ endpoint',404);const nonce=loginNonce();await loginLimiter.consume([loginBucket(config.secret,'challenge',nonce,10),loginBucket(config.secret,'ip',callerAddress(req,config.vercel),60),loginBucket(config.secret,'global','login',600)]);const b=record(await body(req));
    if(Object.keys(b).some(k=>k!=='memberId'))fail('VALIDATION','ข้อมูลไม่ถูกต้อง');
    const id=identifier(b.memberId);const member=await repository.transact(state=>recordLogin(state,activeActor(state,id)));loggedIn(member);return true;
   }
   if(path==='/api/auth/google'&&method==='POST'){
    if(config.mode!=='google')fail('NOT_FOUND','ไม่พบ endpoint',404);
    const nonce=loginNonce();
    const preVerification=await reserveInternalWrite(repository.cutover,config.secret,'limiter','google-before-verification',requestId);
    await loginLimiter.consume([loginBucket(config.secret,'challenge',nonce,10),loginBucket(config.secret,'ip',callerAddress(req,config.vercel),60),loginBucket(config.secret,'global','login',600)],preVerification);
    const b=record(await body(req));
    if(Object.keys(b).some(k=>!['credential','intent'].includes(k))||(b.intent!==undefined&&b.intent!=='signin'&&b.intent!=='signup'))fail('VALIDATION','ข้อมูลไม่ถูกต้อง');
    const identity=await verifyIdentity(text(b.credential,'Google credential',16384));
    if(!sameSecret(identity.nonce,nonce))fail('UNAUTHENTICATED','nonce ของบัญชีไม่ตรงกับคำขอเข้าสู่ระบบ',401);
    const accountLimiter=await reserveInternalWrite(repository.cutover,config.secret,'limiter','google-verified-account',requestId);
    await loginLimiter.consume([loginBucket(config.secret,'account',identity.sub,30)],accountLimiter);
    const intent=await reserveInternalWrite(repository.cutover,config.secret,'auth','google-state',requestId);
    const result=await repository.transact(state=>{
     const outcome=authenticateGoogle(state,identity,b.intent==='signup'?'signup':'signin');
     if(outcome.result.status==='authenticated')return {state:recordLogin(outcome.state,outcome.result.member).state,result:outcome.result};
     return outcome;
    },intent);
    if(result.status==='authenticated')loggedIn(result.member);
    else{
     const applicant=result.status==='pending'?(await repository.read()).members.find(m=>m.googleSub===identity.sub):undefined;
     res.setHeader('Set-Cookie',[cookie(SESSION,applicant?issueSession(applicant,config.secret).token:'',secure,applicant?SESSION_SECONDS:0),cookie(CHALLENGE,'',secure,0,'/api/auth')]);
     json(res,result.status==='pending'?202:403,{status:result.status,...(result.status==='rejected'?{error:{code:'SIGNUP_REJECTED',message:'คำขอสมัครไม่ได้รับอนุมัติ กรุณาติดต่อ PM'}}:{})});
    }
    return true;
   }
   if(path==='/api/auth/logout'&&method==='POST'){
    if(jar[SESSION]){try{csrf(session());}catch(e){if(!(e instanceof DomainError)||e.code!=='UNAUTHENTICATED')throw e;}}
    res.setHeader('Set-Cookie',cookie(SESSION,'',secure,0));json(res,200,{ok:true});return true;
   }
   if(path==='/api/data'&&method==='GET'){
    const s=session(),state=await repository.read(),checked=checkActorScope(state,s),actor=checked.actor;
    const teams=await teamDefinitions();const data=publicData(state,workspaceAdmin(checked.scope),teams,actor.id);if(config.mode==='google'&&data.capacity)data.capacity.warnings=[];
    json(res,200,{data,session:{storage:config.mode==='google'?'supabase':'demo',actor:publicMember(actor),csrf:s.csrf,mode:config.mode,workspaceId:config.workspaceId??config.mode}});return true;
   }
   if(path==='/api/commands'&&method==='POST'){
    const s=session();csrf(s);const b=await body(req,1_048_576);const candidate=b as {command?:{type?:unknown}};if(Buffer.byteLength(JSON.stringify(b),'utf8')>65_536&&!isPlanningCommand({type:typeof candidate?.command?.type==='string'?candidate.command.type:''}))fail('PAYLOAD_TOO_LARGE','ข้อมูลมีขนาดใหญ่เกินไป',413);const envelope=parseEnvelope(b);durableRequestId=envelope.requestId;operation=isPrivateAction(envelope.command.type)?'private_update':envelope.command.type;
    const cutover=repository.cutover;
    const intent:KpiWriteIntent|undefined=cutover?{lane:'workspace',actorId:s.uid,requestId:envelope.requestId,digest:commandHash(envelope.command)}:undefined;
    const reservedNamespace=Boolean(cutover&&derivedBauRequest.test(envelope.requestId));
    const readReplay=async(state:State,proven=false)=>{
     const event=state.activity.find(row=>row.actorId===s.uid&&row.requestId===envelope.requestId);
     const digest=intent?.digest;
     const receipt=await repository.receipt(s.uid,envelope.requestId);
     const nativeAudit=event&&event.action!=='CREATE_TASK'&&event.action===envelope.command.type&&event.requestHash===digest;
     if(reservedNamespace&&!proven&&receipt?.nativeWorkspaceOrigin!==true&&!nativeAudit)return null;
     if(receipt){
      if(reservedNamespace&&!proven&&event&&(receipt.result.id!==event.result.id||receipt.result.version!==event.result.version))return null;
      if(receipt.requestHash!==(digest??commandHash(envelope.command)))fail('IDEMPOTENCY_CONFLICT','รหัสคำขอนี้ถูกใช้กับข้อมูลอื่นแล้ว',409);
      return receiptResult(receipt.result);
     }
     // Replays are resolved before any optional cross-store read, including in demo mode.
     if(event&&!proven)return applyCommand(state,s.uid,envelope).result;
     return null;
    };
    const fileCommand=envelope.command.type==='file.reserve'||envelope.command.type==='file.complete'?envelope.command:null;
    let upload:CommandContext['applyUpload'];
    // Network work must not hold the serialized writer. Recheck the caller, target
    // and immutable reservation at commit, even for a successfully inspected file.
    const inspectUpload=async()=>{
     if(!fileCommand)return;
     const snapshot=await repository.read();
     upload=await prepareUpload(storage,snapshot,checkActor(snapshot,s),fileCommand);
    };
    if(cutover&&intent){
     const inspect=(proven=false)=>repository.transact(async state=>{
      const checked=checkActorScope(state,s),result=await readReplay(state,proven);
      const principalHash=result?null:cutoverRecoveryPrincipal(config.secret,checked.actor.id,s.sub,workspaceRecoveryAuthority(state,checked.scope,envelope.command));
      return {state,result:{result,principalHash}};
     });
     const prior=await inspect();
     if(prior.result){json(res,200,{result:prior.result});return true;}
     if(reservedNamespace&&await cutover.isWorkspaceReceipt?.(s.uid,intent.requestId,intent.digest)){
      const {result}=await inspect(true);
      if(!result)holdCutover();
      json(res,200,{result});return true;
     }
     if(!prior.principalHash)holdCutover();
     const rejection=await cutover.recoverRejected?.('workspace',s.uid,intent.requestId,prior.principalHash,intent.digest);
     if(rejection?.status==='rejected'){
      const latest=await inspect();
      if(latest.result||latest.principalHash!==prior.principalHash)holdCutover();
      knownCutoverRejection();
     }
     if(reservedNamespace)holdCutover();
     await inspectUpload();
     const decision=await cutover.reserve(intent,{principalHash:prior.principalHash});
     if(decision==='committed'){
      const {result}=await inspect();
      if(!result)holdCutover();
      json(res,200,{result});return true;
     }
     if(decision==='conflict')fail('IDEMPOTENCY_CONFLICT','รหัสคำขอนี้ถูกใช้กับข้อมูลอื่นแล้ว',409);
     if(decision!=='reserved')holdCutover();
    }else if(fileCommand){
     const previous=await repository.transact(async state=>{
      checkActorScope(state,s);return {state,result:await readReplay(state)};
     });
     if(previous){json(res,200,{result:previous});return true;}
     await inspectUpload();
    }
    const result=await repository.transact(async state=>{
     const checked=checkActorScope(state,s),replay=await readReplay(state);
     if(replay)return {state,result:replay};
     const context:CommandContext={actorScope:checked.scope};
     if(envelope.command.type==='SET_PROVISIONING_MODE'&&envelope.command.mode!==state.provisioning?.mode){
      const p=state.provisioning??emptyProvisioningState(),mappings=p.groupMappings??[];
      if(envelope.command.mode==='SCIM'&&(!p.scimTokenHashes?.length||!mappings.some(row=>row.source==='SCIM')))fail('PROVISIONING_PREFLIGHT','Configure a SCIM bearer token and Group mapping before switching source.',409);
      if(envelope.command.mode==='GOOGLE_GROUP'&&(!services.googleGroups||!mappings.some(row=>row.source==='GOOGLE_GROUP')))fail('PROVISIONING_PREFLIGHT','Configure Google Directory delegation and a Group mapping before switching source.',409);
     }
     if(envelope.command.type==='ROTATE_SCIM_TOKEN'){
      const raw=req.headers['x-scim-token-secret'];if(typeof raw!=='string'||raw.length<24||raw.length>1024)fail('SCIM_TOKEN_REQUIRED','Provide the SCIM bearer only for this request.',400);
      context.preparedScimTokens=new Map([[envelope.command.tokenIntentId,raw]]);
     }
     if(envelope.command.type==='CREATE_INTEGRATION_ENDPOINT'||envelope.command.type==='ROTATE_INTEGRATION_SECRET'){
      const raw=req.headers['x-integration-secret'],key=config.integrationEncryptionKey??(config.mode==='demo'?config.secret:'');
      if(typeof raw!=='string'||raw.length<1||raw.length>1024)fail('INTEGRATION_SECRET_REQUIRED','Provide the integration secret only for this request.',400);
      if(!key)fail('CONFIG','INTEGRATION_ENCRYPTION_KEY is required for webhook integrations.',503);
      context.preparedSecrets=new Map([[envelope.command.secretIntentId,encryptIntegrationSecret(raw,key)]]);
     }
     if(envelope.command.type==='CREATE_INTEGRATION_ENDPOINT'){
      await validatePublicWebhookUrl(envelope.command.url,services.webhookResolver);context.validatedWebhookUrls=new Set([envelope.command.url]);
     }else if(envelope.command.type==='UPDATE_INTEGRATION_ENDPOINT'&&envelope.command.patch.url){
      await validatePublicWebhookUrl(envelope.command.patch.url,services.webhookResolver);context.validatedWebhookUrls=new Set([envelope.command.patch.url]);
     }
     if(envelope.command.type==='LINK_OUTCOME'){
      if(!kpis)fail('DEPENDENCY_UNAVAILABLE','KPI data is not configured.',503);
      const kpiId=envelope.command.kpiId;
      const found=await outcomeDependency('kpi',requestId,log,()=>kpis.get([kpiId]));
      context.validatedKpiIds=new Set(found.map(row=>row.id));
     }
     const command=envelope.command;
     if(isIssue(command)&&'kpiIds' in command&&command.kpiIds!==undefined){
      if(!kpis)fail('DEPENDENCY_UNAVAILABLE','KPI data unavailable.',503);
      const priorIds=command.type==='issue.relate'?existingIssueKpiIds(state,checked.actor,command.id):[];
      const candidates=[...new Set([...priorIds,...command.kpiIds])];
      const found=candidates.length?await outcomeDependency('kpi',requestId,log,()=>kpis.get(candidates)):[];
      context.validatedKpiIds=new Set(found.filter(row=>!accessEnforced(state)||workspaceAdmin(checked.scope)||checked.scope.visibleTeamIds.has(row.team_id)).map(row=>row.id));
     }
     if(command.type==='file.reserve'||command.type==='file.complete'){
      context.applyUpload=upload;
     }
     const needsTeams=isIssue(command)||command.type==='release.edit'||envelope.command.type==='CREATE_WORKSTREAM'||isPlanningCommand(envelope.command);
     const teams=needsTeams?await teamDefinitions():DEFAULT_TEAMS;
     return applyCommand(state,s.uid,envelope,new Date().toISOString(),teams,context);
    },intent);
    json(res,200,{result});return true;
   }
   fail('NOT_FOUND','ไม่พบ endpoint',404);
  }catch(error){
   errorCode=safeErrorCode(error);
   if(res.writableEnded)return true;
   if(error instanceof DomainError&&error.code==='WRITE_CUTOVER_HELD')return writeCutoverHeld(res);
   if(error instanceof DomainError){json(res,error.status,{error:{code:error.code,message:error.message.replace(`${error.code}: `,''),...('outcome' in error?{outcome:error.outcome}:{}),...('details' in error?{details:error.details}:{})}});}
   else{json(res,500,{error:{code:'INTERNAL',message:'ระบบทำงานไม่สำเร็จ กรุณาลองใหม่ โดยใช้คำขอเดิมเมื่อเป็นการบันทึก'}});}
   return true;
  }
 };
}
