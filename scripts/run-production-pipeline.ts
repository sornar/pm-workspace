import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync, linkSync, readFileSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {external, hostConfig, json} from './operate-production-release.ts';
import {need, sha256, stores, type Slot} from '../server/production-host.ts';
import {readWindow} from '../server/production-window.ts';

type Tool = 'window' | 'release' | 'native';
type Flow = 'primary' | 'fallback';
type Step = {id:string; tool:Tool; operation:string; action:string; success:string[]};
type NativeEvidence = {witness:string;sha256:string;phase:'open'|'closed';epoch:number;cutoff?:{epoch:number;highWater:number;closedAt:string}};
type SqlEditorHandoff = {sql:string;sqlSha256:string;readbackSql:string;readbackSqlSha256:string;signedReadback:string;challenge:string;expiresAt:string};
type Result = {status:string;code?:string;probeUrl?:string;deployment?:string;expiresAt?:string;nativeEvidence?:NativeEvidence;sqlEditor?:SqlEditorHandoff};
const step = (id:string, tool:Tool, operation:string, action:string, ...success:string[]):Step =>
  ({id, tool, operation, action, success});

export function pipelineSteps(flow:Flow):Step[] {
  const target = flow === 'primary' ? 'promote' : 'rollback';
  const result = flow === 'primary' ? 'PRODUCTION_RELEASE_VERIFIED' : 'PRODUCTION_ROLLBACK_VERIFIED';
  const prepare = flow === 'primary' ? [
    step('open-window','window','stage-fallback','open','OPEN'),
    step('stage-fallback','release','stage-fallback','apply','STAGED_AND_BOUND'),
    step('stage-primary','release','stage-primary','apply','STAGED_AND_BOUND'),
  ] : [];
  return [...prepare,
    step('close-' + flow,'native','native-close-' + flow,'apply','VERIFIED'),
    step('route-' + flow,'release',target,'apply','ROUTE_VERIFIED_AWAITING_NATIVE_REOPEN','ROUTE_VERIFIED'),
    step('reopen-' + flow,'native','native-reopen-' + flow,'apply','VERIFIED'),
    step('verify-' + flow,'release',target,'verify',result),
    step('restore-' + flow,'window',target,'restore','RESTORED'),
  ];
}

export function operationEnvironment(input:NodeJS.ProcessEnv, step:Pick<Step,'tool'|'operation'|'action'>) {
  const env = Object.fromEntries(Object.entries(input).filter(([key]) =>
    /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|PROGRAMDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_CACHE_HOME|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|VERCEL_TOKEN|GITHUB_TOKEN|SMARTKPI_PRODUCTION_HOST_FILE)$/i.test(key)));
  if (step.tool === 'native') {
    env.SMARTKPI_PRODUCTION_NATIVE_MODE = 'sql-editor';
  } else if (step.tool === 'release' && step.operation.startsWith('stage-')) {
    if (step.action === 'apply') {
      const slot = step.operation.slice(6) as Slot;
      for (const name of Object.values(stores)) env[name] = input['SMARTKPI_' + slot.toUpperCase() + '_' + name];
    }
    env.SMARTKPI_STAGE_PROBE_BYPASS = input.SMARTKPI_STAGE_PROBE_BYPASS;
  }
  return env;
}

export function childAction(directory:string, round:string, current:Step) {
  if (current.tool === 'window') {
    const w = readWindow(directory);
    if (w?.releaseId === round && w.action === current.action) return 'reconcile';
  } else if (current.action === 'apply') {
    const suffix = current.tool === 'native' ? '-intent.json' : '.json';
    if (existsSync(join(directory, round + '-' + current.operation + suffix))) return 'reconcile';
  }
  return current.action;
}

export function runSteps(steps:Step[], completed:(step:Step)=>boolean, execute:(step:Step)=>Result,
  checkpoint:(step:Step,result:Result)=>void):Result & {step?:string} {
  for (const current of steps) {
    if (completed(current)) continue;
    const result = execute(current);
    if (!current.success.includes(result.status)) return {...result,step:current.id};
    checkpoint(current,result);
  }
  return {status:'COMPLETE'};
}

function checkedLocalPath(directory:string, path:unknown, extension:string, digest?:unknown):path is string {
  if (typeof path !== 'string' || !isAbsolute(path) || dirname(path) !== directory ||
      !basename(path).endsWith(extension) || !/^[A-Za-z0-9_.-]+$/.test(basename(path))) return false;
  if (digest === undefined) return true;
  return typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) && existsSync(path) &&
    dirname(realpathSync(path)) === realpathSync(directory) && sha256(readFileSync(path)) === digest;
}

export function nativeResult(status:string, raw:Record<string,unknown>, directory:string):Result {
  if (status === 'AWAITING_SQL_EDITOR') {
    const data = raw as Partial<SqlEditorHandoff>;
    need(checkedLocalPath(directory,data.sql,'.sql',data.sqlSha256) && typeof data.sqlSha256 === 'string' &&
      checkedLocalPath(directory,data.readbackSql,'.sql',data.readbackSqlSha256) && typeof data.readbackSqlSha256 === 'string' &&
      checkedLocalPath(directory,data.signedReadback,'.json') && typeof data.challenge === 'string' &&
      /^[a-f0-9]{32,128}$/.test(data.challenge) && typeof data.expiresAt === 'string' && Number.isFinite(Date.parse(data.expiresAt)),
      'PRODUCTION_HOST_INVALID_SQL_EDITOR_HANDOFF');
    return {status,sqlEditor:{sql:data.sql,sqlSha256:data.sqlSha256,readbackSql:data.readbackSql,
      readbackSqlSha256:data.readbackSqlSha256,signedReadback:data.signedReadback,challenge:data.challenge,expiresAt:data.expiresAt}};
  }
  if (status === 'VERIFIED') {
    const data = raw as Partial<NativeEvidence>;
    need(typeof data.sha256 === 'string' && checkedLocalPath(directory,data.witness,'.json',data.sha256) &&
      (data.phase === 'open' || data.phase === 'closed') && Number.isSafeInteger(data.epoch) && data.epoch! >= 0,
      'PRODUCTION_HOST_INVALID_NATIVE_RECEIPT');
    const cutoff = data.cutoff;
    const closedEpoch = data.phase === 'closed' ? data.epoch : data.epoch! - 1;
    need(cutoff && cutoff.epoch === closedEpoch && Number.isSafeInteger(cutoff.highWater) &&
      cutoff.highWater >= 0 && Number.isFinite(Date.parse(cutoff.closedAt)),'PRODUCTION_HOST_INVALID_NATIVE_CUTOFF');
    return {status,nativeEvidence:{witness:data.witness,sha256:data.sha256,phase:data.phase,epoch:data.epoch!,
      ...(cutoff && {cutoff:{epoch:cutoff.epoch,highWater:cutoff.highWater,closedAt:cutoff.closedAt}})}};
  }
  return {status};
}

function invoke(current:Step, action:string, permit:string, directory:string):Result {
  const script = fileURLToPath(new URL('./operate-production-' + current.tool + '.ts',import.meta.url));
  const run = spawnSync(process.execPath,['--experimental-strip-types',script,action,permit], {
    env:operationEnvironment(process.env,{...current,action}), encoding:'utf8', windowsHide:true,
    timeout:8*60_000, maxBuffer:256*1024,
  });
  if (run.error || run.signal) return {status:'CHILD_OUTCOME_UNCONFIRMED'};
  for (const output of [run.stdout,run.stderr]) {
    for (const line of (output ?? '').trim().split(/\r?\n/).reverse()) {
      try {
        const result = JSON.parse(line) as Result & {host?:string};
        if (/^[A-Z_]+$/.test(result.status)) {
          if (run.status !== 0 && current.success.includes(result.status)) return {status:'CHILD_OUTCOME_UNCONFIRMED'};
          if (current.tool === 'native' && ['VERIFIED','AWAITING_SQL_EDITOR'].includes(result.status))
            return nativeResult(result.status,result as Record<string,unknown>,directory);
          const probe = result.status === 'READY_AWAITING_BINDING' && typeof result.host === 'string' &&
            /^[a-z0-9][a-z0-9-]+\.vercel\.app$/.test(result.host) && /^dpl_[A-Za-z0-9]+$/.test(result.deployment ?? '') &&
            typeof result.expiresAt === 'string' && Number.isFinite(Date.parse(result.expiresAt))
            ? {probeUrl:'https://' + result.host + '/api/health',deployment:result.deployment,expiresAt:result.expiresAt} : {};
          return {status:result.status,...probe,...(result.code && /^PRODUCTION_[A-Z_]+$/.test(result.code) ? {code:result.code} : {})};
        }
      } catch { /* Reading only structured control output keeps provider details out of the driver journal. */ }
    }
  }
  return {status:'CHILD_OUTCOME_UNCONFIRMED'};
}

function storeOnce(path:string, bytes:Buffer|string) {
  const contents = Buffer.from(bytes);
  if (!existsSync(path)) {
    const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp';
    writeFileSync(temporary,contents,{flag:'wx',flush:true});
    try {linkSync(temporary,path);} catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {unlinkSync(temporary);}
  }
  need(readFileSync(path).equals(contents),'PRODUCTION_HOST_PIPELINE_IMMUTABLE_RECORD_CONFLICT');
}

function runCycle(flow:Flow, round:string, inbox:string, directory:string, project:string) {
  const checkpointPath = (current:Step) => join(directory, round + '-pipeline-' + current.id + '.json');
  const completed = (current:Step) => {
    if (!existsSync(checkpointPath(current))) return false;
    const record = json(checkpointPath(current)) as {round:string;project:string;step:string;status:string};
    need(record.round === round && record.project === project && record.step === current.id && current.success.includes(record.status),
      'PRODUCTION_HOST_PIPELINE_CHECKPOINT_INVALID');
    return true;
  };
  const execute = (current:Step):Result => {
    const path = join(inbox,current.id + '.json');
    if (!existsSync(path)) {
      const prior = [...pipelineSteps(flow)].slice(0,pipelineSteps(flow).findIndex(step => step.id === current.id)).reverse()
        .find(step => step.tool === 'native' && completed(step));
      const evidence = prior ? (json(checkpointPath(prior)) as {nativeEvidence?:NativeEvidence}).nativeEvidence : undefined;
      return {status:'AWAITING_SIGNED_INPUT',...(evidence && {nativeEvidence:evidence})};
    }
    const envelope = json(path,256*1024) as {payload:string};
    const payload = JSON.parse(envelope.payload) as {releaseId:string;operation:string;verification:{candidateRepo:string}};
    need(payload.releaseId === round && payload.operation === current.operation,'PRODUCTION_HOST_PIPELINE_ENVELOPE_SCOPE_MISMATCH');
    const candidate = realpathSync(payload.verification.candidateRepo);
    external(inbox,candidate);
    external(path,candidate);
    external(directory,candidate);
    const bytes = Buffer.from(JSON.stringify(envelope));
    const fixed = join(directory,round + '-permit-' + sha256(bytes) + '.json');
    storeOnce(fixed,bytes);
    const action = childAction(directory,round,current);
    const result = invoke(current,action,fixed,directory);
    if (action === 'reconcile' && ['NOT_APPLIED','REQUEST_NOT_APPLIED'].includes(result.status) &&
        ['native','window'].includes(current.tool)) {
      const retry = join(directory,round + '-pipeline-' + current.id + '-retry.json');
      try {writeFileSync(retry,JSON.stringify({round,project,step:current.id}),{flag:'wx',flush:true});} catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return result;
        throw error;
      }
      return invoke(current,'retry',fixed,directory);
    }
    return result;
  };
  return runSteps(pipelineSteps(flow),completed,execute,(current,result)=>{
    // Child controls serialize mutations. Concurrent drivers can only record the same verified step.
    const record = JSON.stringify({round,project,step:current.id,status:result.status,
      ...(result.nativeEvidence && {nativeEvidence:result.nativeEvidence})}) + '\n';
    storeOnce(checkpointPath(current),record);
  });
}

async function main([mode,round,path,waitSeconds='0',...extra]:string[]) {
  need((mode === 'primary' || mode === 'fallback') && /^[a-f0-9]{8,32}$/.test(round ?? '') &&
    isAbsolute(path ?? '') && /^\d{1,5}$/.test(waitSeconds) && Number(waitSeconds) <= 7200 && !extra.length,
    'PRODUCTION_HOST_PIPELINE_ARGUMENTS_INVALID');
  const host = hostConfig(), directory = external(host.stateDirectory), inbox = external(path);
  let flow:Flow = mode;
  const deadline = Date.now() + Number(waitSeconds)*1000;
  const pending = ['AWAITING_SIGNED_INPUT','STAGE_OUTCOME_UNCONFIRMED','READY_AWAITING_BINDING','ROUTE_OUTCOME_UNCONFIRMED',
    'PROVIDER_OUTCOME_UNCONFIRMED','CHILD_OUTCOME_UNCONFIRMED','OUTCOME_UNCONFIRMED'];
  for (;;) {
    // A confirmed unhealthy primary selects recovery. The fallback has its own signed authorizations.
    const recovery = join(directory,round + '-pipeline-recovery.json');
    if (existsSync(recovery)) {
      const record = json(recovery) as {round:string;project:string;reason:string};
      need(record.round === round && record.project === host.provider.project && record.reason === 'ROUTED_UNHEALTHY','PRODUCTION_HOST_RECOVERY_CHECKPOINT_INVALID');
      flow = 'fallback';
    }
    const result = runCycle(flow,round,inbox,directory,host.provider.project);
    if (result.status === 'ROUTED_UNHEALTHY' && flow === 'primary' && result.step === 'route-primary') {
      storeOnce(recovery,JSON.stringify({round,project:host.provider.project,reason:result.status}));
      flow = 'fallback';
      continue;
    }
    if (result.status === 'COMPLETE') return {status:flow === 'primary' ? 'PRODUCTION_RELEASE_VERIFIED' : 'PRODUCTION_ROLLBACK_VERIFIED',round};
    if (!pending.includes(result.status) || Date.now() >= deadline) return {...result,round,flow};
    await wait(Math.min(10_000, Math.max(0,deadline-Date.now())));
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then(result=>{
    console.log(JSON.stringify(result));
    if (!['PRODUCTION_RELEASE_VERIFIED','PRODUCTION_ROLLBACK_VERIFIED'].includes(result.status)) process.exitCode = 1;
  }).catch(error=>{
    const code = error instanceof Error && /^PRODUCTION_[A-Z_]+$/.test(error.message) ? error.message : 'PRODUCTION_HOST_PIPELINE_INPUT_OR_OPERATION_FAILED';
    console.error(JSON.stringify({status:'BLOCKED',code}));
    process.exitCode = 1;
  });
}
