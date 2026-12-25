import {createReadiness} from './readiness.ts';
import {createReviewAdvisor} from './review-responses.ts';
import {postgresWriteCutover} from './write-cutover.ts';
import {KpiPeriodService} from './kpi-period-service.ts';
import {BauService} from './bau-service.ts';
import {PostgresStateStore} from './postgres-state.ts';
import {MemoryLoginLimiter} from './login-limiter.ts';
import {loadConfig} from './config.ts';
import {Repository,FileStore} from './store.ts';
import {DemoKpiStore,PostgresKpiStore} from './kpi-store.ts';
import {demoSeed} from '../src/domain/seed.ts';
import {createApiHandler} from './http.ts';
import {createAutomationRuntime} from './automation-runtime.ts';
import {createWebhookOutboxDelivery} from './webhook-outbox.ts';
import {ScimService} from './scim.ts';
import {createGoogleGroupDirectory,GoogleGroupsProvisioner} from './google-groups.ts';
// Native Next API entry: request work is awaited; coordination never relies on process lifetime.
export async function createRuntime(){
 const cfg=loadConfig([]);
 const cutover=cfg.kpiCutoverIngressUrl?postgresWriteCutover(cfg.kpiCutoverIngressUrl,cfg.workspaceScopeId):undefined;
 const store=cfg.mode==='demo'?new FileStore(cfg.demoPath,demoSeed):new PostgresStateStore(cfg.controlUrl!,cfg.workspaceScopeId,undefined,cutover);
 const repo=new Repository(store);
 const kpis=cfg.mode==='demo'?new DemoKpiStore(cfg.demoPath+'.kpis.json'):new PostgresKpiStore(cfg.kpiUrl!,cfg.workspaceScopeId,undefined,cutover);
 const kpiPeriods=kpis instanceof PostgresKpiStore?new KpiPeriodService(kpis.periodStore()):undefined;
 const recurringBau=store instanceof PostgresStateStore?new BauService(store.bauStore(),cfg.secret):undefined;
 const webhookDelivery=createWebhookOutboxDelivery(repo,cfg.integrationEncryptionKey??(cfg.mode==='demo'?cfg.secret:''),
  {guarded:store instanceof PostgresStateStore?store.guardedOutbox:undefined});
 const googleGroups=cfg.mode==='google'&&cfg.serviceAccountEmail&&cfg.privateKey&&cfg.googleDirectoryAdminEmail?new GoogleGroupsProvisioner(repo,createGoogleGroupDirectory({serviceAccountEmail:cfg.serviceAccountEmail,privateKey:cfg.privateKey,delegatedAdminEmail:cfg.googleDirectoryAdminEmail})):undefined;
 return createApiHandler(cfg,repo,undefined,kpis,store instanceof PostgresStateStore?store.loginLimiter:new MemoryLoginLimiter(),{readiness:createReadiness(cfg)},{automationRuntime:createAutomationRuntime(repo,cfg.workspaceId??cfg.workspaceScopeId,webhookDelivery),scim:new ScimService(repo),googleGroups,kpiPeriods,recurringBau,get reviewAdvisor(){return createReviewAdvisor(cfg.mode);}});
}
