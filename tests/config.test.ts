import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from '../server/config.ts';
import {SupabaseControl} from '../server/supabase-control.ts';
import nextConfig from '../next.config.ts';
import {createHash} from 'node:crypto';
const valid={SUPABASE_KPI_DB_URL:'postgresql://pm_kpi_server:test@db.test.supabase.co:5432/postgres',APP_MODE:'google',APP_URL:'http://localhost:3000',SESSION_SECRET:'test-only-session-secret-at-least-32-characters',CRON_SECRET:'test-only-cron-secret-at-least-32-characters',GOOGLE_CLIENT_ID:'test-client',GOOGLE_SPREADSHEET_ID:'test-sheet',GOOGLE_SERVICE_ACCOUNT_EMAIL:'test@example.invalid',GOOGLE_PRIVATE_KEY:'test-only-not-a-key',SUPABASE_DB_URL:'postgresql://pm_workspace_writer:test@db.test.supabase.co:5432/postgres',INTEGRATION_ENCRYPTION_KEY:'test-only-integration-encryption-key-longer-than-32-characters'};
const sessionPoolerValid={...valid,SUPABASE_DB_URL:'postgresql://pm_workspace_writer.test:test@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres',SUPABASE_KPI_DB_URL:'postgresql://pm_kpi_server.test:test@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres'};
const poolerValid={...sessionPoolerValid,SUPABASE_DB_URL:sessionPoolerValid.SUPABASE_DB_URL.replace(':5432/',':6543/'),SUPABASE_KPI_DB_URL:sessionPoolerValid.SUPABASE_KPI_DB_URL.replace(':5432/',':6543/')};

test('write cutover requires separate ingress, KPI and Workspace logins on one database and Supavisor project',()=>{
 const ingress='postgresql://pm_fixture_ingress:test@db.test.supabase.co:5432/postgres';
 assert.equal(loadConfig([],valid).kpiCutoverIngressUrl,undefined);
 assert.equal(loadConfig([],{...valid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:ingress}).kpiCutoverIngressUrl,ingress);
 for(const bad of [valid.SUPABASE_KPI_DB_URL,ingress.replace('db.test','db.other'),ingress.replace('/postgres','/different'),'']){
  assert.throws(()=>loadConfig([],{...valid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:bad}),{code:'CONFIG'});
 }
 assert.throws(()=>loadConfig([],{...poolerValid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:poolerValid.SUPABASE_KPI_DB_URL.replace('pm_kpi_server.test','ingress.other')}),{code:'CONFIG'});
 for(const workspace of [valid.SUPABASE_KPI_DB_URL,ingress,valid.SUPABASE_DB_URL.replace('db.test','db.other'),valid.SUPABASE_DB_URL.replace('/postgres','/other')]){
  assert.throws(()=>loadConfig([],{...valid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:ingress,SUPABASE_DB_URL:workspace}),{code:'CONFIG'});
 }
 const poolerIngress=poolerValid.SUPABASE_KPI_DB_URL.replace('pm_kpi_server.test','ingress.test');
 assert.equal(loadConfig([],{...poolerValid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:poolerIngress}).kpiCutoverIngressUrl,poolerIngress);
 assert.throws(()=>loadConfig([],{...poolerValid,SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:poolerIngress,SUPABASE_DB_URL:poolerValid.SUPABASE_DB_URL.replace('pm_workspace_writer.test','pm_workspace_writer.other')}),{code:'CONFIG'});
 assert.throws(()=>loadConfig(['--demo'],{SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL:ingress}),{code:'CONFIG'});
});

test('whole-instance write hold is opt-in and rejects invalid settings',()=>{
 assert.equal(loadConfig([],valid).writeCutoverHold,undefined);
 assert.equal(loadConfig([],{...valid,SMARTKPI_WRITE_CUTOVER_HOLD:'1'}).writeCutoverHold,true);
 assert.equal(loadConfig([],{...valid,SMARTKPI_WRITE_CUTOVER_HOLD:'0'}).writeCutoverHold,undefined);
 assert.throws(()=>loadConfig([],{...valid,SMARTKPI_WRITE_CUTOVER_HOLD:'true'}),{code:'CONFIG'});
});

test('workspace scope alias preserves database scope and recovery identity',()=>{
 const legacy=loadConfig([],valid);
 const primary=loadConfig([],{...valid,GOOGLE_SPREADSHEET_ID:undefined,WORKSPACE_SCOPE_ID:'test-sheet'});
 const both=loadConfig([],{...valid,WORKSPACE_SCOPE_ID:'test-sheet'});
 for(const config of [legacy,primary,both]){
  assert.equal(config.workspaceScopeId,'test-sheet');
  assert.equal(config.workspaceId,createHash('sha256').update('google:test-sheet').digest('hex'));
 }
 assert.throws(()=>loadConfig([],{...valid,WORKSPACE_SCOPE_ID:'different'}),/must match/);
 assert.throws(()=>loadConfig([],{...valid,GOOGLE_SPREADSHEET_ID:undefined}),/WORKSPACE_SCOPE_ID/);
});
test('production never silently falls back to demo when Google settings are missing',()=>{
 assert.throws(()=>loadConfig([],{}),/CONFIG/);
 assert.throws(()=>loadConfig([],{...valid,SUPABASE_KPI_DB_URL:''}),/SUPABASE_KPI_DB_URL/);
 assert.equal(loadConfig([],valid).mode,'google');
});
test('production requires dedicated integration encryption key material',()=>{
 assert.throws(()=>loadConfig([],{...valid,INTEGRATION_ENCRYPTION_KEY:''}),/INTEGRATION_ENCRYPTION_KEY/);
 assert.throws(()=>loadConfig([],{...valid,INTEGRATION_ENCRYPTION_KEY:'too-short'}),/INTEGRATION_ENCRYPTION_KEY/);
 assert.ok((loadConfig([],valid).integrationEncryptionKey??'').length>=32);
});
test('demo is explicit, local-only and needs no Google credentials',()=>{
 const demo=loadConfig(['--demo'],{});assert.equal(demo.mode,'demo');assert.equal(demo.hostname,'127.0.0.1');assert.ok(demo.secret.length>=32);
 assert.throws(()=>loadConfig(['--demo'],{APP_URL:'https://team.example.invalid'}),/CONFIG/);
});
test('production accepts Supavisor transaction pooling but rejects unsafe database URLs',()=>{
 assert.throws(()=>loadConfig([],{...valid,SUPABASE_DB_URL:''}),/CONFIG/);
 assert.throws(()=>loadConfig([],{...valid,SUPABASE_DB_URL:valid.SUPABASE_DB_URL.replace('5432','6543')}),/CONFIG/);
 assert.equal(loadConfig([],poolerValid).mode,'google');
 for(const query of ['ssl=no-verify','ssl=false','sslmode=disable','host=example.invalid','port=6543'])assert.throws(()=>loadConfig([],{...valid,SUPABASE_DB_URL:valid.SUPABASE_DB_URL+'?'+query}),/CONFIG/);
 assert.equal(loadConfig([],{...valid,AWS_LAMBDA_FUNCTION_NAME:'function'}).mode,'google');
});
test('Vercel normalizes Supavisor session pooling to transaction pooling for both PostgreSQL roles',()=>{
 const vercel={APP_URL:'https://team.example.invalid',VERCEL:'1'};
 const normalized=loadConfig([],{...sessionPoolerValid,...vercel});
 assert.equal(new URL(normalized.controlUrl!).port,'6543');
 assert.equal(new URL(normalized.kpiUrl!).port,'6543');
 assert.throws(()=>loadConfig([],{...valid,...vercel}),/Supavisor pooler/i);
 assert.throws(()=>loadConfig([],{...sessionPoolerValid,...vercel,SUPABASE_KPI_DB_URL:valid.SUPABASE_KPI_DB_URL}),/Supavisor pooler/i);
 assert.equal(loadConfig([],{...poolerValid,...vercel}).mode,'google');
});
test('transaction pooling cannot enter the legacy session-lock writer-control path',async()=>{
 const control=new SupabaseControl(poolerValid.SUPABASE_DB_URL,'test-scope');
 await assert.rejects(()=>control.exclusive(async()=>undefined),/session pooler/i);
});
test('non-local origins require HTTPS; origins cannot contain a path',()=>{
 assert.throws(()=>loadConfig([],{...valid,APP_URL:'http://team.example.invalid'}),/CONFIG/);
 assert.throws(()=>loadConfig([],{...valid,APP_URL:'https://team.example.invalid/app'}),/CONFIG/);
 assert.throws(()=>loadConfig([],{...valid,APP_URL:'not a valid URL'}),/CONFIG/);
 assert.equal(loadConfig([],{...valid,APP_URL:'https://team.example.invalid'}).port,3000);
});
test('Vercel production requires explicit APP_URL and CRON_SECRET',()=>{
 assert.throws(()=>loadConfig([],{...valid,APP_URL:undefined,VERCEL:'1'}),/APP_URL/);
 assert.throws(()=>loadConfig([],{...valid,APP_URL:'https://team.example.invalid',CRON_SECRET:undefined,VERCEL:'1'}),/CRON_SECRET/);
 const config=loadConfig([],{...sessionPoolerValid,APP_URL:'https://team.example.invalid',VERCEL:'1'});
 assert.equal(config.origin,'https://team.example.invalid');assert.equal(new URL(config.controlUrl!).port,'6543');
});
test('hosting marker selects one runtime and rejects invalid values before choosing a store',()=>{
 const localEnv={...valid,VERCEL_URL:'ignored.invalid'};
 for(const VERCEL of [undefined,'']){
  const direct=loadConfig([],{...localEnv,VERCEL});
  assert.equal(direct.vercel,false);
  assert.equal(direct.cronHost,undefined);
 }
 for(const VERCEL of ['0','false','yes',' 1','1 ']){
  assert.throws(()=>loadConfig([],{...localEnv,VERCEL}),/VERCEL must be 1 or unset/);
 }
 const hostedEnv={...sessionPoolerValid,VERCEL:'1',APP_URL:'https://workspace.example.invalid'};
 const hosted=loadConfig([],{...hostedEnv,VERCEL_URL:'workspace-preview.vercel.app'});
 assert.equal(hosted.vercel,true);
 assert.equal(hosted.cronHost,'workspace-preview.vercel.app');
 assert.equal(loadConfig([],hostedEnv).cronHost,undefined);
 assert.throws(()=>loadConfig([],{...hostedEnv,VERCEL_URL:'invalid.example'}),/VERCEL_URL/);
 assert.throws(()=>loadConfig([],{...hostedEnv,APP_MODE:'demo'}),/Vercel requires Google mode/);
 assert.throws(()=>loadConfig(['--demo'],hostedEnv),/Vercel requires Google mode/);
});
test('invalid explicit ports cannot silently become the default port',()=>{
 for(const PORT of ['0','','not-a-port','65536','-1','3.5'])assert.throws(()=>loadConfig([],{...valid,PORT}),/CONFIG/);
 assert.equal(loadConfig([],{...valid,PORT:'4000'}).port,4000);
});
test('production Next responses carry browser security headers on Vercel-native pages',async()=>{
 const env=process.env as Record<string,string|undefined>;const previous=env.NODE_ENV;env.NODE_ENV='production';
 try{
  assert.equal(typeof nextConfig.headers,'function');
  const rules=await nextConfig.headers!();const global=rules.find(rule=>rule.source==='/:path*');assert.ok(global);
  const headers=Object.fromEntries(global.headers.map(header=>[header.key.toLowerCase(),header.value]));
  assert.equal(headers['x-content-type-options'],'nosniff');assert.equal(headers['x-frame-options'],'DENY');
  assert.equal(headers['referrer-policy'],'strict-origin-when-cross-origin');assert.match(headers['permissions-policy'],/camera=\(\)/);
  assert.match(headers['strict-transport-security'],/max-age=31536000/);
  assert.match(headers['content-security-policy'],/default-src 'self'/);assert.match(headers['content-security-policy'],/https:\/\/accounts\.google\.com/);
  assert.match(headers['content-security-policy'],/frame-ancestors 'none'/);
  assert.match(headers['content-security-policy'],/frame-src 'self' https:\/\/accounts\.google\.com/);
 }finally{if(previous===undefined)delete env.NODE_ENV;else env.NODE_ENV=previous;}
});
