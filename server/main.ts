import {createReadiness} from './readiness.ts';
import {createReviewAdvisor} from './review-responses.ts';
import {postgresWriteCutover} from './write-cutover.ts';
import {KpiPeriodService} from './kpi-period-service.ts';
import {BauService} from './bau-service.ts';
import {PostgresStateStore} from './postgres-state.ts';
import {MemoryLoginLimiter} from './login-limiter.ts';
import {createServer} from 'node:http';
import {DemoKpiStore,PostgresKpiStore} from './kpi-store.ts';
import {loadConfig} from './config.ts';import {Repository,FileStore} from './store.ts';
import {demoSeed} from '../src/domain/seed.ts';import {createApiHandler} from './http.ts';import {createAutomationRuntime} from './automation-runtime.ts';import {createWebhookOutboxDelivery} from './webhook-outbox.ts';import {ScimService} from './scim.ts';import {createGoogleGroupDirectory,GoogleGroupsProvisioner} from './google-groups.ts';
const args=process.argv.slice(2);
async function main(){
 const cfg=loadConfig(args);const dev=args.includes('--dev'),apiOnly=args.includes('--api-only');
 const cutover=cfg.kpiCutoverIngressUrl?postgresWriteCutover(cfg.kpiCutoverIngressUrl,cfg.workspaceScopeId):undefined;
 const store=cfg.mode==='demo'?new FileStore(cfg.demoPath,demoSeed):new PostgresStateStore(cfg.controlUrl!,cfg.workspaceScopeId,undefined,cutover);
 // One repository for the lifetime of this single process, including Next development mode.
 const repo=new Repository(store);await repo.read();
 const kpiStore=cfg.mode==='demo'?new DemoKpiStore(cfg.demoPath+'.kpis.json'):new PostgresKpiStore(cfg.kpiUrl!,cfg.workspaceScopeId,undefined,cutover);
 if(kpiStore instanceof PostgresKpiStore){await kpiStore.list(1,0);await kpiStore.teams();}
 const kpiPeriods=kpiStore instanceof PostgresKpiStore?new KpiPeriodService(kpiStore.periodStore()):undefined;
 const recurringBau=store instanceof PostgresStateStore?new BauService(store.bauStore(),cfg.secret):undefined;
 const webhookDelivery=createWebhookOutboxDelivery(repo,cfg.integrationEncryptionKey??(cfg.mode==='demo'?cfg.secret:''),
  {guarded:store instanceof PostgresStateStore?store.guardedOutbox:undefined});
 const googleGroups=cfg.mode==='google'&&cfg.serviceAccountEmail&&cfg.privateKey&&cfg.googleDirectoryAdminEmail?new GoogleGroupsProvisioner(repo,createGoogleGroupDirectory({serviceAccountEmail:cfg.serviceAccountEmail,privateKey:cfg.privateKey,delegatedAdminEmail:cfg.googleDirectoryAdminEmail})):undefined;
 const api=createApiHandler(cfg,repo,undefined,kpiStore,store instanceof PostgresStateStore?store.loginLimiter:new MemoryLoginLimiter(),{readiness:createReadiness(cfg)},{automationRuntime:createAutomationRuntime(repo,cfg.workspaceId??cfg.workspaceScopeId,webhookDelivery),scim:new ScimService(repo),googleGroups,kpiPeriods,recurringBau,get reviewAdvisor(){return createReviewAdvisor(cfg.mode);}});
 let nextHandler:((req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse)=>Promise<void>)|undefined;
 if(!apiOnly){const {default:next}=await import('next');const app=next({dev,hostname:cfg.hostname,port:cfg.port});await app.prepare();nextHandler=app.getRequestHandler();}
 const server=createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  try{if(await api(req,res))return;if(nextHandler){await nextHandler(req,res);}else{res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end('PM Workspace API-only mode. Frontend requires npm install and npm run demo.');}}
  catch{if(!res.headersSent){res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});res.end('Internal server error');}else res.end();}
 });
 server.requestTimeout=30_000;server.headersTimeout=15_000;
 server.listen(cfg.port,cfg.hostname,()=>console.log(`PM Workspace | ${cfg.mode.toUpperCase()}${apiOnly?' API ONLY':''} | ${cfg.origin}`));
 const stop=()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(1),210_000).unref();};process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
main().catch(error=>{console.error(error?.code==='ERR_MODULE_NOT_FOUND'?'ยังไม่ได้ติดตั้ง dependencies ให้รัน npm install ก่อนเปิดหน้าเว็บ':error instanceof Error?error.message:'เริ่มระบบไม่สำเร็จ');process.exitCode=1;});
