import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {stateFingerprint} from '../server/control-store.ts';

const hook=`import {registerHooks} from 'node:module';import {readFileSync} from 'node:fs';
globalThis.__migrationFixture=JSON.parse(readFileSync(process.env.MIGRATION_TEST_FIXTURE,'utf8'));globalThis.__migrationTrace=[];
process.on('exit',()=>console.log('MIGRATION_TEST_TRACE '+JSON.stringify(globalThis.__migrationTrace)));
const common='const f=globalThis.__migrationFixture,t=globalThis.__migrationTrace;';const sources={
 pg:common+"export class Client{async connect(){t.push({kind:'connect'});}async end(){t.push({kind:'end'});}async query(sql,params){t.push({kind:'query',sql,params});let rows=[];if(sql.includes('select source_fingerprint'))rows=f.existing?[{source_fingerprint:f.fingerprint}]:[];else if(sql.includes('pending_writes'))rows=f.pending?[{id:'pending',expected_fingerprint:f.pending==='matching'?f.fingerprint:'different',events:[]}]:[];return {rows,rowCount:rows.length};}}",
 '../server/sheets.ts':common+"export class GoogleSheetsTransport{async readTables(){t.push({kind:'sheetsRead'});return f.before;}}export const serviceAccountTokenProvider=async()=>()=> 'test-only-token';export const decodeState=x=>x;",
 '../server/supabase-control.ts':common+"export const validateControlUrl=()=>t.push({kind:'validateUrl'});export class SupabaseControl{async exclusive(work){t.push({kind:'exclusive'});return work({pending:async()=>f.pending?{id:'pending',expectedFingerprint:f.pending==='matching'?f.fingerprint:'different',events:[]}:null,complete:async()=>t.push({kind:'complete'}),assertOwned:async()=>t.push({kind:'assertOwned'})});}}",
 '../server/postgres-state.ts':common+"export const readPmState=async()=>{t.push({kind:'readState'});return f.after;};export const writePmState=async()=>t.push({kind:'writeState'});export const writePmAudit=async()=>t.push({kind:'writeAudit'});",
 'node:fs/promises':common+"export const mkdir=async()=>t.push({kind:'backupDirectory'});export const writeFile=async()=>t.push({kind:'backupWrite'});"
};
registerHooks({resolve(specifier,context,next){if(Object.hasOwn(sources,specifier))return {url:'migration-test:'+encodeURIComponent(specifier),shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url.startsWith('migration-test:'))return {format:'module',source:sources[decodeURIComponent(url.slice('migration-test:'.length))],shortCircuit:true};return next(url,context);}});`;

function invoke(options:{existing?:boolean;pending?:'matching'|'different'}={},check=true){
 const dir=mkdtempSync(path.join(tmpdir(),'migration-readonly-'));
 try{
  const before=fixture(),data={...options,before,after:materializeCurrent(before),fingerprint:stateFingerprint(before)},dataPath=path.join(dir,'fixture.json'),hookPath=path.join(dir,'hook.mjs');
  writeFileSync(dataPath,JSON.stringify(data));writeFileSync(hookPath,hook);
  const result=spawnSync(process.execPath,['--experimental-strip-types','--import',pathToFileURL(hookPath).href,'scripts/migrate-to-postgres.ts',...(check?['--check']:[])],{
   cwd:process.cwd(),encoding:'utf8',timeout:20000,env:{...process.env,MIGRATION_TEST_FIXTURE:dataPath,GOOGLE_SPREADSHEET_ID:'test-only-scope',SUPABASE_DB_URL:'postgresql://test:fake@db.test.supabase.co:5432/postgres',GOOGLE_SERVICE_ACCOUNT_EMAIL:'test@example.invalid',GOOGLE_PRIVATE_KEY:'not-a-real-key'},maxBuffer:256*1024,
  });
  const traceLine=result.stdout.split(/\r?\n/).find(line=>line.startsWith('MIGRATION_TEST_TRACE '));assert.ok(traceLine,result.stderr);
  const trace=JSON.parse(traceLine.slice('MIGRATION_TEST_TRACE '.length)) as Array<{kind:string;sql?:string;params?:unknown[]}>;
  const reports=result.stdout.split(/\r?\n/).filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
  return {result,trace,report:reports[0]};
 }finally{rmSync(dir,{recursive:true,force:true});}
}
function readOnly(trace:Array<{kind:string;sql?:string;params?:unknown[]}>){
 assert.equal(trace[0]?.kind,'validateUrl','validate database configuration before opening the connection');
 assert.deepEqual(trace.filter(row=>['exclusive','complete','assertOwned','writeState','writeAudit','backupDirectory','backupWrite'].includes(row.kind)),[],'--check must not enter writer control, complete requests, or write backup/data');
 const queries=trace.filter(row=>row.kind==='query').map(row=>row.sql!);
 assert.ok(queries.some(sql=>/^begin .*read only$/i.test(sql)),'database-enforced read-only transaction required');
 assert.ok(queries.every(sql=>/^select\b/i.test(sql)||/^begin .*read only$/i.test(sql)||/^rollback$/i.test(sql)),'only SELECT and read-only transaction control are allowed');
 assert.ok(queries.every(sql=>!/pg_(?:try_)?advisory/i.test(sql)),'no advisory locks in --check');
 assert.equal(queries.at(-1),'rollback');
}
test('migration --check validates Sheets while leaving matching pending requests, DB and backups untouched',()=>{
 const {result,trace,report}=invoke({pending:'matching'});assert.equal(result.status,0,result.stderr);readOnly(trace);assert.equal(report.status,'validated');assert.equal(report.checkOnly,true);assert.equal(report.pendingRequestPreserved,true);assert.equal(report.backup,undefined);
});
test('migration --check refuses unresolved mismatched source without completing or writing anything',()=>{
 const {result,trace}=invoke({pending:'different'});assert.notEqual(result.status,0);readOnly(trace);assert.match(result.stderr,/Unresolved Sheets request/);
});
test('migration --check observes an existing migration using only a read-only transaction',()=>{
 const {result,trace,report}=invoke({existing:true});assert.equal(result.status,0,result.stderr);readOnly(trace);assert.equal(report.status,'already migrated');assert.equal(report.checkOnly,true);assert.equal(trace.filter(row=>row.kind==='sheetsRead').length,0);
});
test('normal migration retains writer control, pending recovery, backup and commit behavior',()=>{
 const {result,trace,report}=invoke({pending:'matching'},false);assert.equal(result.status,0,result.stderr);for(const kind of ['exclusive','complete','backupWrite','writeState','writeAudit'])assert.ok(trace.some(row=>row.kind===kind),kind);assert.ok(trace.some(row=>row.sql==='commit'));assert.equal(report.status,'migrated');
});
