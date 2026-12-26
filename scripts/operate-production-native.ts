import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {dispatchIssueGate,recoveryBinding,external,hostConfig,json,releaseVerdict,routedContext,snapshotProductionRoute,withProductionHostLock} from './operate-production-release.ts';
import {checkRoutedOpening,checkRoutedSnapshot,preserveRoutedHistory} from '../server/production-routed-reopen.ts';
import {need,sha256,type Binding,type Slot} from '../server/production-host.ts';
import {expectedNativeCanonical,nativeSlot,readNativePermit,requireNativeReopenRoute,type NativePermit,type NativeWitness} from '../server/production-native.ts';
import {prepareEditorHandoff,verifyEditorReadback,type EditorHandoff} from '../server/production-native-editor.ts';
import {assertActiveWindow,matchesWindow,nativeOperationStem,readWindow,assertStageResumeHistory} from '../server/production-window.ts';
import {nativeRosterDigest} from '../server/production-unapplied.ts';

const slots=['primary','fallback'] as const;

function verifyStageBindings(plan:NativePermit,bindings:Partial<Record<Slot,Binding>>){
 for(const slot of slots){
  const stage=bindings[slot];
  const cohort=plan.staged[slot];
  need(stage?.deployment===cohort.deployment&&stage.candidate===cohort.candidate&&stage.writers.length===3&&
   cohort.writers.every(writer=>stage.writers.some(row=>row.store===writer.store&&row.identitySha256===writer.identitySha256)),
  'PRODUCTION_NATIVE_STAGE_BINDINGS_CHANGED');
 }
}

function verifyApprovedRoute(directory:string,plan:NativePermit,live:Awaited<ReturnType<typeof snapshotProductionRoute>>){
 const operation=nativeSlot(plan.operation)==='primary'?'promote':'rollback';
 requireNativeReopenRoute(plan,json(join(directory,plan.releaseId+'-'+operation+'.json')),live);
}

function publishWitness(directory:string,stem:string,witness:NativeWitness){
 const bytes=JSON.stringify(witness)+'\n';
 const digest=sha256(bytes);
 const file=join(directory,stem+'-witness-'+Date.parse(witness.observedAt)+'-'+digest.slice(0,16)+'.json');
 if(existsSync(file))need(sha256(readFileSync(file))===digest,'PRODUCTION_NATIVE_WITNESS_FILE_CONFLICT');
 else writeFileSync(file,bytes,{flag:'wx',flush:true});
 return {status:'VERIFIED' as const,witness:file,sha256:digest,phase:witness.phase,epoch:witness.epoch,cutoff:witness.cutoff};
}

function editorPaths(directory:string,stem:string,handoff:EditorHandoff){
 need(/^[a-f0-9]{64}$/.test(handoff.challenge),'PRODUCTION_NATIVE_EDITOR_HANDOFF_MISMATCH');
 const prefix=join(directory,stem+'-'+handoff.challenge.slice(0,24));
 return {sql:prefix+'.sql',readbackSql:prefix+'-readback.sql',signedReadback:prefix+'-signed-readback.json'};
}

function packetReport(files:ReturnType<typeof editorPaths>,handoff:EditorHandoff){
 return {status:'AWAITING_SQL_EDITOR' as const,...files,sqlSha256:handoff.sqlSha256,readbackSqlSha256:handoff.readbackSqlSha256,
  challenge:handoff.challenge,expiresAt:handoff.expiresAt};
}

export function captureNativeEditorPacket(directory:string,stem:string,intentPath:string,packet:ReturnType<typeof prepareEditorHandoff>,retry:boolean){
 const files=editorPaths(directory,stem,packet.handoff);
 const backup=intentPath+'.before-retry';
 const previous=retry?readFileSync(intentPath):undefined;
 const hasBackup=retry&&existsSync(backup);
 if(hasBackup)need(previous&&readFileSync(backup).equals(previous),'PRODUCTION_NATIVE_RECOVERY_ATTEMPT_ALREADY_USED');
 writeFileSync(files.sql,packet.sql,{flag:'wx',flush:true});
 writeFileSync(files.readbackSql,packet.readbackSql,{flag:'wx',flush:true});
 const bytes=JSON.stringify(packet.handoff)+'\n';
 if(previous){
  const temporary=intentPath+'.'+randomBytes(8).toString('hex')+'.tmp';
  writeFileSync(temporary,bytes,{flag:'wx',flush:true});
  if(!hasBackup){
   const archived=backup+'.'+randomBytes(8).toString('hex')+'.tmp';
   writeFileSync(archived,previous,{flag:'wx',flush:true});
   renameSync(archived,backup);
  }
  renameSync(temporary,intentPath);
 }else writeFileSync(intentPath,bytes,{flag:'wx',flush:true});
 return packetReport(files,packet.handoff);
}

async function run([mode,permitPath,...extra]:string[]){
 const routed=mode==='recover-routed'||mode==='reconcile-routed';
 need((routed||mode==='apply'||mode==='reconcile'||mode==='retry')&&permitPath&&extra.length===0,'PRODUCTION_NATIVE_COMMAND_REQUIRED');
 need((process.env.SMARTKPI_PRODUCTION_NATIVE_MODE??'sql-editor')==='sql-editor','PRODUCTION_NATIVE_SQL_EDITOR_MODE_REQUIRED');
 const host=hostConfig();
 need(Boolean(host.routedReopen)===routed,'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
 const input=external(permitPath);
 const envelope=json(input) as {keyId:string};
 const authorization=readNativePermit(envelope,host.provider,host.authorities,Date.now(),mode==='reconcile');
 const {plan}=authorization;
 need(plan.operatorLogin==='postgres','PRODUCTION_NATIVE_HOST_WITNESS_OPERATOR_MISMATCH');
 const candidate=external(plan.verification.candidateRepo);
 external(input,candidate);
 const directory=external(host.stateDirectory,candidate);
 return withProductionHostLock(directory,plan,async()=>{
  if(routed){
   const issue=mode==='recover-routed';
   const context=()=>{
    const ctx=routedContext(host,directory,candidate,issue?'issue':'reconcile');
    need(ctx.auth.permitSha256===authorization.permitSha256&&ctx.keyId===envelope.keyId,
      'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
    return ctx;
   };
   const ctx=context();
   const {stem}=ctx;
   const intent=join(directory,stem+'-intent.json');
   recoveryBinding(directory,plan);
   if(!issue){
    const handoff=json(external(intent,candidate)) as EditorHandoff;
    const rebuilt=prepareEditorHandoff(ctx.auth,ctx.keyId,handoff.challenge,Date.parse(handoff.createdAt));
    const files=editorPaths(directory,stem,handoff);
    need(JSON.stringify(rebuilt.handoff)===JSON.stringify(handoff)&&
     readFileSync(external(files.sql,candidate),'utf8')===rebuilt.sql&&
     readFileSync(external(files.readbackSql,candidate),'utf8')===rebuilt.readbackSql,
     'PRODUCTION_NATIVE_EDITOR_HANDOFF_MISMATCH');
    if(!existsSync(files.signedReadback)){
     need(Date.now()<Date.parse(handoff.expiresAt),'PRODUCTION_NATIVE_EDITOR_OUTCOME_UNCONFIRMED');
     return packetReport(files,handoff);
    }
    return publishWitness(directory,stem,checkRoutedOpening(directory,ctx,host.authorities));
   }
   releaseVerdict(plan,host,candidate,'preflight');
   const live=await snapshotProductionRoute(host,plan,plan.staged.primary,plan.staged);
   verifyStageBindings(plan,live.bindings);
   await dispatchIssueGate(host,directory,candidate,plan);
   const confirmed=context();
   checkRoutedSnapshot(confirmed,live);
   const packet=prepareEditorHandoff(confirmed.auth,confirmed.keyId,randomBytes(32).toString('hex'));
   preserveRoutedHistory(directory,confirmed);
   return captureNativeEditorPacket(directory,stem,intent,packet,false);
  }
  need(!('routedReopen' in plan)&&!existsSync(join(directory,plan.releaseId+'-recover-native-reopen-primary-intent.json')),
   'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
  const window=readWindow(directory);
  if(window?.releaseId===plan.releaseId && window.resumedFrom?.afterNotApplied){
   need(matchesWindow(window,plan) && nativeRosterDigest(plan)===window.resumedFrom.afterNotApplied.rosterSha256,
    'PRODUCTION_NATIVE_UNAPPLIED_ROSTER_MISMATCH');
   assertStageResumeHistory(directory,plan.releaseId,window.resumedFrom);
  }
  const stem=nativeOperationStem(directory,plan.releaseId,plan.operation);
  const intentPath=join(directory,stem+'-intent.json');
  recoveryBinding(directory,plan);
  if(mode==='apply')need(!existsSync(intentPath),'PRODUCTION_NATIVE_EXISTING_INTENT_RECONCILE_FIRST');
  else{
   const handoff=json(external(intentPath,candidate)) as EditorHandoff;
   const rebuilt=prepareEditorHandoff(authorization,envelope.keyId,handoff.challenge,Date.parse(handoff.createdAt));
   need(JSON.stringify(rebuilt.handoff)===JSON.stringify(handoff),'PRODUCTION_NATIVE_EDITOR_HANDOFF_MISMATCH');
   const files=editorPaths(directory,stem,handoff);
   need(readFileSync(external(files.sql,candidate),'utf8')===rebuilt.sql&&
    readFileSync(external(files.readbackSql,candidate),'utf8')===rebuilt.readbackSql,'PRODUCTION_NATIVE_EDITOR_SQL_DIGEST_MISMATCH');
   if(!existsSync(files.signedReadback))return packetReport(files,handoff);
   const result=verifyEditorReadback(authorization,handoff,json(external(files.signedReadback,candidate)),host.authorities);
   if(result.status==='VERIFIED')return publishWitness(directory,stem,result.witness);
   if(result.status==='AWAITING_SQL_EDITOR')return packetReport(files,handoff);
   if(mode==='reconcile')return {status:'NOT_APPLIED',intent:intentPath};
  }
  assertActiveWindow(directory,plan);
  releaseVerdict(plan,host,candidate,'preflight');
  const route=await snapshotProductionRoute(host,plan,expectedNativeCanonical(plan),plan.staged,plan.operation==='native-close-fallback');
  verifyStageBindings(plan,route.bindings);
  if(plan.operation==='native-close-primary')await dispatchIssueGate(host,directory,candidate,plan);
  if(plan.operation.startsWith('native-reopen-'))verifyApprovedRoute(directory,plan,route);
  assertActiveWindow(directory,plan);
  const packet=prepareEditorHandoff(authorization,envelope.keyId,randomBytes(32).toString('hex'));
  return captureNativeEditorPacket(directory,stem,intentPath,packet,mode==='retry');
 });
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 run(process.argv.slice(2)).then(result=>{
  console.log(JSON.stringify(result));
  if(!['VERIFIED','AWAITING_SQL_EDITOR'].includes(result.status))process.exitCode=1;
 }).catch(error=>{
  const code=error instanceof Error?error.message:'';
  const status=code==='PRODUCTION_NATIVE_EDITOR_OUTCOME_UNCONFIRMED'?'OUTCOME_UNCONFIRMED':'BLOCKED';
  console.error(JSON.stringify({status,code:/^PRODUCTION_[A-Z_]+$/.test(code)?code:'PRODUCTION_NATIVE_COMMAND_REFUSED'}));
  process.exitCode=1;
 });
}
