import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {pipelineRecoveryDigest,childAction,nativeResult,operationEnvironment,pipelineSteps,requiresChildRetry,runSteps} from '../scripts/run-production-pipeline.ts';

test('recovery requires the same digest on open, every signed step and replay',()=>{
 const digest='b'.repeat(64);
 assert.equal(pipelineRecoveryDigest('recovery',digest),digest);
 assert.equal(pipelineRecoveryDigest('recovery',digest,digest),digest);
 for(const value of [undefined,null,42,'broken','c'.repeat(64)])
  assert.throws(()=>pipelineRecoveryDigest('recovery',value,digest),/RECOVERY_PIPELINE_SCOPE/);
 for(const mode of ['primary','primary-resume','fallback'] as const)
  assert.throws(()=>pipelineRecoveryDigest(mode,digest),/RECOVERY_PIPELINE_MODE/);
});

test('restored-window recovery fences the predecessor and cannot route or reopen primary',()=>{
 const steps=pipelineSteps('recovery');
 assert.deepEqual(steps.map(s=>s.id),['open-window','stage-fallback','stage-primary','close-primary',
  'close-fallback','route-fallback','reopen-fallback','verify-fallback','restore-fallback']);
 assert.ok(steps.every(s=>s.operation!=='promote'&&s.operation!=='native-reopen-primary'));
});

test('pipeline checkpoints only verified steps and resumes after signed inputs arrive', () => {
  const steps = pipelineSteps('primary');
  const completed = new Set<string>();
  const calls:string[] = [];
  let stageReady = false;
  const execute = () => runSteps(steps,step => completed.has(step.id),step => {
    calls.push(step.id);
    return {status:step.id === 'stage-fallback' && !stageReady ? 'READY_AWAITING_BINDING' : step.success[0]};
  },step => completed.add(step.id));
  assert.deepEqual(execute(),{status:'READY_AWAITING_BINDING',step:'stage-fallback'});
  assert.deepEqual([...completed],['open-window']);
  stageReady = true;
  assert.equal(execute().status,'COMPLETE');
  assert.deepEqual(calls,['open-window','stage-fallback','stage-fallback','stage-primary','close-primary','route-primary',
    'reopen-primary','verify-primary','restore-primary']);
  assert.equal(execute().status,'COMPLETE');
  assert.equal(calls.length,9);
});

test('unhealthy routing stops Primary before reopen and rollback verifies its own native outcome and restore', () => {
  const steps = pipelineSteps('primary');
  const calls:string[] = [];
  const result = runSteps(steps,() => false,current => {
    calls.push(current.id);
    return {status:current.id === 'route-primary' ? 'ROUTED_UNHEALTHY' : current.success[0]};
  },() => {});
  assert.equal(result.status,'ROUTED_UNHEALTHY');
  assert.ok(!calls.includes('reopen-primary'));
  assert.deepEqual(pipelineSteps('fallback').map(step => step.id),
    ['close-fallback','route-fallback','reopen-fallback','verify-fallback','restore-fallback']);
});

test('an existing native or provider intent selects readback and slot credentials reach only their intended subprocess', t => {
  const dir = mkdtempSync(join(tmpdir(),'smartkpi-pipeline-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const steps = pipelineSteps('primary');
  const native = steps.find(step => step.id === 'close-primary')!;
  const stage = steps.find(step => step.id === 'stage-primary')!;
  const round = 'ccddeeff';
  assert.equal(childAction(dir,round,native),'apply');
  writeFileSync(join(dir,round + '-native-close-primary-intent.json'),'{}');
  writeFileSync(join(dir,round + '-stage-primary.json'),'{}');
  assert.equal(childAction(dir,round,native),'reconcile');
  assert.equal(childAction(dir,round,stage),'reconcile');
  const source = {WORKSPACE_SCOPE_ID:'fixture-scope',SMARTKPI_ISSUE_GATE_DB_URL:'injected',SMARTKPI_PRIMARY_SUPABASE_DB_URL:'fixture-primary',SMARTKPI_FALLBACK_SUPABASE_DB_URL:'fixture-standby',
    SMARTKPI_PRODUCTION_OPERATOR_DATABASE_URL:'fixture-native',UNRELATED_SECRET:'unused'};
  const env = operationEnvironment(source,stage);
  assert.equal(env.NODE_ENV,'production');
  assert.equal(env.SUPABASE_DB_URL,'fixture-primary');
  assert.equal(env.SMARTKPI_PRODUCTION_OPERATOR_DATABASE_URL,undefined);
  assert.ok(!Object.values(env).includes('fixture-standby'));
  assert.equal(operationEnvironment(source,{...stage,action:'reconcile'}).SUPABASE_DB_URL,undefined);
  const nativeEnv = operationEnvironment(source,native);
  assert.equal(nativeEnv.SMARTKPI_PRODUCTION_OPERATOR_DATABASE_URL,undefined);
  assert.equal(nativeEnv.SMARTKPI_PRODUCTION_NATIVE_MODE,'sql-editor');
  assert.equal(nativeEnv.SUPABASE_DB_URL,undefined);
  assert.equal(nativeEnv.UNRELATED_SECRET,undefined);
  for(const item of steps){
    const scoped=['stage-primary','stage-fallback','close-primary','route-primary'].includes(item.id);
    const actual=operationEnvironment(source,item);
    assert.equal(actual.WORKSPACE_SCOPE_ID,scoped?'fixture-scope':undefined);
    assert.equal(actual.SMARTKPI_ISSUE_GATE_DB_URL,scoped?(item.id==='stage-fallback'?'fixture-standby':'fixture-primary'):undefined);
    assert.equal(operationEnvironment(source,{...item,action:'reconcile'}).SMARTKPI_ISSUE_GATE_DB_URL,undefined);
  }
  assert.equal(operationEnvironment(source,{...native,action:'retry'}).SMARTKPI_ISSUE_GATE_DB_URL,'fixture-primary');
  const recovery=pipelineSteps('recovery').find(x=>x.id==='route-fallback')!;
  assert.equal(operationEnvironment(source,recovery,true).SMARTKPI_ISSUE_GATE_DB_URL,'fixture-primary');
  assert.equal(operationEnvironment(source,{...recovery,action:'reconcile'},true).SMARTKPI_ISSUE_GATE_DB_URL,undefined);
  for(const item of pipelineSteps('fallback'))assert.equal(operationEnvironment(source,item).SMARTKPI_ISSUE_GATE_DB_URL,undefined);
});

test('automatic retries require the corresponding child to prove its prior attempt was not applied', () => {
  assert(requiresChildRetry('native','reconcile','NOT_APPLIED'));
  assert(requiresChildRetry('window','reconcile','REQUEST_NOT_APPLIED'));
  assert(!requiresChildRetry('native','reconcile','AWAITING_SQL_EDITOR'));
  assert(!requiresChildRetry('window','reconcile','PROVIDER_OUTCOME_UNCONFIRMED'));
  assert(!requiresChildRetry('window','retry','REQUEST_NOT_APPLIED'));
  assert(!requiresChildRetry('release','reconcile','ROUTE_OUTCOME_UNCONFIRMED'));
});

test('a SQL Editor handoff exposes checked files and the verified native witness pins the actual cutoff', t => {
  const dir = mkdtempSync(join(tmpdir(),'smartkpi-sql-editor-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const sql = join(dir,'close.sql'), readbackSql = join(dir,'read.sql'), witness = join(dir,'witness.json');
  const digest = (s:string) => createHash('sha256').update(s).digest('hex');
  writeFileSync(sql,'fixture close');
  writeFileSync(readbackSql,'fixture read');
  writeFileSync(witness,'{}');
  const input = {sql,sqlSha256:digest('fixture close'),readbackSql,readbackSqlSha256:digest('fixture read'),
    signedReadback:join(dir,'observed.json'),challenge:'a'.repeat(64),expiresAt:new Date(Date.now()+60_000).toISOString()};
  assert.equal(nativeResult('AWAITING_SQL_EDITOR',input,dir).sqlEditor?.sql,sql);
  assert.throws(() => nativeResult('AWAITING_SQL_EDITOR',{...input,sqlSha256:'0'.repeat(64)},dir));
  const cutoff = {epoch:1,highWater:17,closedAt:new Date().toISOString()};
  const verified = {witness,sha256:digest('{}'),phase:'closed',epoch:1,cutoff};
  assert.deepEqual(nativeResult('VERIFIED',verified,dir).nativeEvidence,verified);
  assert.throws(() => nativeResult('VERIFIED',{...verified,cutoff:{...cutoff,epoch:2}},dir));
  assert.equal(nativeResult('VERIFIED',{...verified,phase:'open',epoch:2},dir).nativeEvidence?.epoch,2);
  assert.throws(() => nativeResult('VERIFIED',{...verified,phase:'open',epoch:2,cutoff:null},dir));
});
