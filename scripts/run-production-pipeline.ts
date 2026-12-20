import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync, linkSync, readFileSync, realpathSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {external, hostConfig, json, snapshotProductionRoute} from './operate-production-release.ts';
import {need, sha256, stores, type Journal, type Permit, type Slot} from '../server/production-host.ts';
import {assertNoIncompatibleStageResumeCheckpoints, assertResumeEntry, readStageResumePermit, requireStageResumeTerminal, stageResumeCheckpointPrefix} from '../server/production-stage-resume.ts';
import {assertStageResumeHistory, matchesWindow, nativeOperationStem, readWindow, windowFile, windowArchivePath} from '../server/production-window.ts';

type Tool = 'window' | 'release' | 'native' | 'stage-resume';
type Flow = 'primary' | 'primary-resume' | 'fallback' | 'recovery';
type Step = {id:string; tool:Tool; operation:string; action:string; success:string[]};
type NativeEvidence = {witness:string;sha256:string;phase:'open'|'closed';epoch:number;cutoff?:{epoch:number;highWater:number;closedAt:string}};
type SqlEditorHandoff = {sql:string;sqlSha256:string;readbackSql:string;readbackSqlSha256:string;signedReadback:string;challenge:string;expiresAt:string};
type Result = {status:string;code?:string;probeUrl?:string;deployment?:string;expiresAt?:string;nativeEvidence?:NativeEvidence;sqlEditor?:SqlEditorHandoff};
type ResumeContext = ReturnType<typeof readStageResumePermit>;
const step = (id:string, tool:Tool, operation:string, action:string, ...success:string[]):Step =>
  ({id, tool, operation, action, success});

export function pipelineSteps(flow:Flow):Step[] {
  // After a restored promotion the verified predecessor is still serving.
  // Fence it once, then require the existing-fence rollback permits.
  if(flow==='recovery')return [...pipelineSteps('primary').slice(0,4),...pipelineSteps('fallback')];
  const slot = flow === 'fallback' ? 'fallback' : 'primary';
  const target = slot === 'primary' ? 'promote' : 'rollback';
  const result = slot === 'primary' ? 'PRODUCTION_RELEASE_VERIFIED' : 'PRODUCTION_ROLLBACK_VERIFIED';
  const prepare = flow === 'primary' ? [
    step('open-window','window','stage-fallback','open','OPEN'),
    step('stage-fallback','release','stage-fallback','apply','STAGED_AND_BOUND'),
    step('stage-primary','release','stage-primary','apply','STAGED_AND_BOUND'),
  ] : flow === 'primary-resume' ? [step('resume-window','stage-resume','resume-stage-window','apply','OPEN')] : [];
  return [...prepare,
    step('close-' + slot,'native','native-close-' + slot,'apply','VERIFIED'),
    step('route-' + slot,'release',target,'apply','ROUTE_VERIFIED_AWAITING_NATIVE_REOPEN','ROUTE_VERIFIED'),
    step('reopen-' + slot,'native','native-reopen-' + slot,'apply','VERIFIED'),
    step('verify-' + slot,'release',target,'verify',result),
    step('restore-' + slot,'window',target,'restore','RESTORED'),
  ];
}

// The dispatcher checks consistency only. Each child still verifies the signed permit and its authority.
export function pipelineRecoveryDigest(flow:Flow,value:unknown,expected?:string){
  if(flow!=='recovery'){
    need(value===undefined&&expected===undefined,'RECOVERY_PIPELINE_MODE');
    return;
  }
  need(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)&&(!expected||expected===value),'RECOVERY_PIPELINE_SCOPE');
  return value;
}

export function operationEnvironment(input:Readonly<Record<string,string|undefined>>, step:Pick<Step,'tool'|'operation'|'action'>, recovery=false) {
  const inherited = Object.fromEntries(Object.entries(input).filter(([key]) =>
    /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|PROGRAMDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL|XDG_CONFIG_HOME|XDG_CACHE_HOME|HTTPS_PROXY|HTTP_PROXY|NO_PROXY|VERCEL_TOKEN|GITHUB_TOKEN|SMARTKPI_PRODUCTION_HOST_FILE)$/i.test(key)));
  const env:NodeJS.ProcessEnv={...inherited,NODE_ENV:'production'};
  if (step.tool === 'native') {
    env.SMARTKPI_PRODUCTION_NATIVE_MODE = 'sql-editor';
  } else if (step.tool === 'release' && step.operation.startsWith('stage-')) {
    if (step.action === 'apply') {
      const slot = step.operation.slice(6) as Slot;
      for (const name of Object.values(stores)) env[name] = input['SMARTKPI_' + slot.toUpperCase() + '_' + name];
    }
    env.SMARTKPI_STAGE_PROBE_BYPASS = input.SMARTKPI_STAGE_PROBE_BYPASS;
  }
  const stageApply=step.tool==='release'&&step.action==='apply'&&['stage-fallback','stage-primary'].includes(step.operation);
  const close=step.tool==='native'&&step.operation==='native-close-primary'&&['apply','retry'].includes(step.action);
  const promote=step.tool==='release'&&step.operation==='promote'&&step.action==='apply';
  const recoveryRoute=recovery&&step.tool==='release'&&step.operation==='rollback'&&step.action==='apply';
  if(stageApply||close||promote||recoveryRoute){
    const slot=step.operation==='stage-fallback'?'FALLBACK':'PRIMARY';
    env.WORKSPACE_SCOPE_ID=input.WORKSPACE_SCOPE_ID;
    env.SMARTKPI_ISSUE_GATE_DB_URL=input['SMARTKPI_'+slot+'_SUPABASE_DB_URL'];
  }
  return env;
}

export function childAction(directory:string, round:string, current:Step) {
  if (current.tool === 'window' || current.tool === 'stage-resume') {
    const w = readWindow(directory);
    const action = current.tool === 'stage-resume' ? 'resume' : current.action;
    if (w?.releaseId === round && w.action === action) return 'reconcile';
  } else if (current.action === 'apply') {
    const suffix = current.tool === 'native' ? '-intent.json' : '.json';
    const stem = current.tool === 'native' ? nativeOperationStem(directory,round,current.operation) : round + '-' + current.operation;
    if (existsSync(join(directory,stem+suffix))) return 'reconcile';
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

function invoke(current:Step, action:string, permit:string, directory:string, recovery:boolean):Result {
  const script = fileURLToPath(new URL('./operate-production-' + current.tool + '.ts',import.meta.url));
  const run = spawnSync(process.execPath,['--experimental-strip-types',script,action,permit], {
    env:operationEnvironment(process.env,{...current,action},recovery), encoding:'utf8', windowsHide:true,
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

export function requiresChildRetry(tool:Tool,action:string,status:string){
  return action==='reconcile'&&((tool==='native'&&status==='NOT_APPLIED')||
    ((tool==='window'||tool==='stage-resume')&&status==='REQUEST_NOT_APPLIED'));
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

export function requireResumeInput(resume:ResumeContext|undefined, payload:string) {
  need(resume && sha256(payload)===resume.permitSha256,'PRODUCTION_HOST_STAGE_RESUME_INPUT_CHANGED');
}

export function requireResumeOpen(directory:string, resume:ResumeContext|undefined) {
  const window=readWindow(directory);
  need(resume && window?.action==='resume' && window.status==='OPEN' && matchesWindow(window,resume.plan) &&
    window.resumedFrom?.permitSha256===resume.permitSha256 &&
    window.resumedFrom.afterNotApplied?.windowSha256===resume.plan.afterNotApplied?.windowSha256,
  'PRODUCTION_HOST_STAGE_RESUME_OPEN_MISMATCH');
  assertStageResumeHistory(directory,resume.plan.releaseId,window.resumedFrom);
}

function runCycle(flow:Flow, round:string, inbox:string, directory:string, project:string, prefix:string, resume?:ResumeContext) {
  const window=readWindow(directory);
  let digest=window?.releaseId===round?window.recoverySha256:undefined;
  const checkpointPath = (current:Step) => join(directory, prefix + '-' + current.id + '.json');
  const completed = (current:Step) => {
    if (!existsSync(checkpointPath(current))) return false;
    const record = json(checkpointPath(current)) as {round:string;project:string;step:string;status:string;resumePermitSha256?:string;recoverySha256?:string};
    digest=pipelineRecoveryDigest(flow,record.recoverySha256,digest);
    need(record.round === round && record.project === project && record.step === current.id && current.success.includes(record.status) &&
      record.resumePermitSha256 === resume?.permitSha256,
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
    if (current.tool==='stage-resume') requireResumeInput(resume,envelope.payload);
    const payload = JSON.parse(envelope.payload) as {releaseId:string;operation:string;verification:{candidateRepo:string};lease?:Permit['lease'];releaseCenter?:{recovery?:{sha256:string}}};
    digest=pipelineRecoveryDigest(flow,payload.releaseCenter?.recovery?.sha256,digest);
    need(payload.releaseId === round && payload.operation === current.operation,'PRODUCTION_HOST_PIPELINE_ENVELOPE_SCOPE_MISMATCH');
    if (resume) need(payload.lease && stageResumeCheckpointPrefix({releaseId:round,lease:payload.lease}) === prefix,
      'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_LEASE_MISMATCH');
    const candidate = realpathSync(payload.verification.candidateRepo);
    external(inbox,candidate);
    external(path,candidate);
    external(directory,candidate);
    const bytes = Buffer.from(JSON.stringify(envelope));
    const fixed = join(directory,round + '-permit-' + sha256(bytes) + '.json');
    storeOnce(fixed,bytes);
    const action = childAction(directory,round,current);
    const result = invoke(current,action,fixed,directory,flow==='recovery');
    // Each child serializes and counts the actual durable retry before the remote operation.
    if (requiresChildRetry(current.tool,action,result.status)) return invoke(current,'retry',fixed,directory,flow==='recovery');
    return result;
  };
  return runSteps(pipelineSteps(flow),completed,execute,(current,result)=>{
    // Child controls serialize mutations. Concurrent drivers can only record the same verified step.
    if (current.tool==='stage-resume') requireResumeOpen(directory,resume);
    const record = JSON.stringify({round,project,step:current.id,status:result.status,recoverySha256:digest,
      ...(resume && {resumePermitSha256:resume.permitSha256}),
      ...(result.nativeEvidence && {nativeEvidence:result.nativeEvidence})}) + '\n';
    storeOnce(checkpointPath(current),record);
  });
}

export function requireResumePipelineEntry(directory:string, mode:Flow, round:string, resume:ResumeContext) {
  const active=readWindow(directory);
  const {plan,permitSha256}=resume;
  const existing=active?.releaseId===round ? active.resumedFrom : undefined;
  need(plan.releaseId===round,'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_LEASE_MISMATCH');
  if (existing?.permitSha256===permitSha256) {
    need(existing.afterNotApplied?.windowSha256===plan.afterNotApplied?.windowSha256,
      'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_LEASE_MISMATCH');
    return;
  }
  if (!plan.afterNotApplied) {
    need(!existing,'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_LEASE_MISMATCH');
    return;
  }
  need(mode==='primary-resume' && existing && !existing.afterNotApplied && active?.action==='abort' && active.status==='RESTORED' &&
    sha256(readFileSync(windowFile(directory)))===plan.afterNotApplied.windowSha256 &&
    sha256(readFileSync(windowArchivePath(directory,round,true)))===plan.afterNotApplied.windowSha256,
  'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_LEASE_MISMATCH');
  assertResumeEntry(directory,plan,true);
}

async function main([mode,round,path,waitSeconds='0',...extra]:string[]) {
  need((mode === 'primary' || mode === 'primary-resume' || mode === 'fallback' || mode === 'recovery') && /^[a-f0-9]{8,32}$/.test(round ?? '') &&
    isAbsolute(path ?? '') && /^\d{1,5}$/.test(waitSeconds) && Number(waitSeconds) <= 7200 && !extra.length,
    'PRODUCTION_HOST_PIPELINE_ARGUMENTS_INVALID');
  const host = hostConfig(), directory = external(host.stateDirectory), inbox = external(path);
  let flow:Flow = mode;
  const deadline = Date.now() + Number(waitSeconds)*1000;
  const active = readWindow(directory);
  const previouslyResumed = active?.releaseId === round && !!active.resumedFrom;
  need((mode !== 'primary' && mode !== 'recovery') || !previouslyResumed,'PRODUCTION_HOST_STAGE_RESUME_PIPELINE_MODE_REQUIRED');
  const resumeMode = mode === 'primary-resume' || (mode === 'fallback' && previouslyResumed);
  const resumeFile = join(inbox,'resume-window.json');
  let resume:ResumeContext|undefined;
  if (resumeMode) {
    // Legacy follow-on receipts cannot supply any completed step in the resumed lease.
    assertNoIncompatibleStageResumeCheckpoints(directory,round,
      previouslyResumed ? stageResumeCheckpointPrefix({releaseId:round,lease:active.resumedFrom!.lease}) : undefined);
    while (!existsSync(resumeFile) && Date.now() < deadline) await wait(Math.min(10_000,Math.max(0,deadline-Date.now())));
    if (!existsSync(resumeFile)) return {status:'AWAITING_SIGNED_INPUT',step:'resume-window',round,flow};
    resume = readStageResumePermit(json(resumeFile,256*1024),host.provider,host.authorities,Date.now(),true);
    requireResumePipelineEntry(directory,mode,round,resume);
    external(resumeFile,resume.plan.verification.candidateRepo);
  }
  const prefix = resume ? stageResumeCheckpointPrefix(resume.plan) : round + '-pipeline';
  if (resume) assertNoIncompatibleStageResumeCheckpoints(directory,round,prefix);
  const pending = ['AWAITING_SIGNED_INPUT','STAGE_OUTCOME_UNCONFIRMED','READY_AWAITING_BINDING','ROUTE_OUTCOME_UNCONFIRMED',
    'PROVIDER_OUTCOME_UNCONFIRMED','CHILD_OUTCOME_UNCONFIRMED','OUTCOME_UNCONFIRMED'];
  for (;;) {
    // A confirmed unhealthy primary selects recovery. The fallback has its own signed authorizations.
    const recovery = join(directory,prefix + '-recovery.json');
    if (existsSync(recovery)) {
      need(mode!=='recovery','RECOVERY_PIPELINE_MODE');
      const record = json(recovery) as {round:string;project:string;reason:string;resumePermitSha256?:string};
      need(record.round === round && record.project === host.provider.project && record.reason === 'ROUTED_UNHEALTHY' &&
        record.resumePermitSha256 === resume?.permitSha256,'PRODUCTION_HOST_RECOVERY_CHECKPOINT_INVALID');
      flow = 'fallback';
    }
    const result = runCycle(flow,round,inbox,directory,host.provider.project,prefix,resume);
    if (result.status === 'ROUTED_UNHEALTHY' && flow !== 'fallback' && result.step === 'route-primary') {
      storeOnce(recovery,JSON.stringify({round,project:host.provider.project,reason:result.status,...(resume && {resumePermitSha256:resume.permitSha256})}));
      flow = 'fallback';
      continue;
    }
    if (result.status === 'COMPLETE') {
      if (resume) {
        const {plan,permitSha256} = resume;
        const slot = flow === 'fallback' ? 'fallback' : 'primary';
        const journal = json(join(directory,round + (slot === 'fallback' ? '-rollback.json' : '-promote.json'))) as Journal;
        const window = readWindow(directory);
        const target = requireStageResumeTerminal(plan,permitSha256,slot,window,journal);
        assertStageResumeHistory(directory,round,window!.resumedFrom!);
        need(readFileSync(windowArchivePath(directory,round,window!.resumedFrom),'utf8')===JSON.stringify(window,null,2)+'\n',
          'PRODUCTION_HOST_STAGE_RESUME_WINDOW_ARCHIVE_CHANGED');
        await snapshotProductionRoute(host,plan,target,plan.staged,false,true);
      }
      return {status:flow === 'fallback' || flow === 'recovery' ? 'PRODUCTION_ROLLBACK_VERIFIED' : 'PRODUCTION_RELEASE_VERIFIED',round};
    }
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
