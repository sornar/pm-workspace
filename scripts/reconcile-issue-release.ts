/** Offline host adapter. Never import into the web application or CI deployment steps. */
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {assertRecoveryDelivery} from '../server/release-recovery.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {Repository} from '../server/store.ts';
import {postgresWriteCutover} from '../server/write-cutover.ts';
import {checkedRuntime,need,readPermit,sha256,slotFor,validateOpenedDatabaseWitness,type Journal,type Permit} from '../server/production-host.ts';
import {sameDeployment,readWindow,windowArchivePath} from '../server/production-window.ts';
import {checkReleaseIssues,type CenterScope} from '../server/release-issue-gate.ts';
import {deliverRelease,verifiedDelivery,type DeliveryProof} from '../server/release-outbox.ts';
import {recoveryProof,historicalStageAuthorities,stageJournal,external,checkedFile,hostConfig,json,readBound,releaseVerdict,requireRoutedWitness,snapshotProductionRoute,withProductionHostLock} from './operate-production-release.ts';

async function main(){
 const [mode,permitFile,writerFile,proofFile,...extra]=process.argv.slice(2);
 need(!extra.length&&((mode==='precheck'&&!proofFile)||(mode==='deliver'&&proofFile)),'INVALID_INPUT');
 const host=hostConfig(),signed=json(external(permitFile));
 const {plan}=readPermit(signed,host.provider,host.authorities);
 const candidate=realpathSync(plan.verification.candidateRepo);
 for(const path of [permitFile,writerFile,process.env.SMARTKPI_PRODUCTION_HOST_FILE!])external(path,candidate);
 const directory=external(host.stateDirectory,candidate);
 const signedWriter=json(external(writerFile,candidate)) as {keyId:string};
 const trusted=host.stageHistoryAuthorities&&historicalStageAuthorities(host).some(a=>a.keyId===signedWriter.keyId)
  ?historicalStageAuthorities(host):host.authorities;
 const {plan:writer,permitSha256}=readPermit(signedWriter,host.provider,trusted,Date.now(),true);
 const center=(plan as Permit&{releaseCenter?:CenterScope}).releaseCenter;
 const scope=process.env.WORKSPACE_SCOPE_ID;
 need(scope&&sha256(scope)===host.provider.scopeSha256&&writer.artifact&&center&&
  (writer.operation==='stage-primary'||writer.operation==='stage-fallback'),'HOST_BINDING_REQUIRED');
 const origin=stageJournal(directory,writer,slotFor(writer.operation));
 need(origin?.permitSha256===permitSha256&&origin.leaseReference===writer.lease.reference&&
  origin.leaseExpiresAt===writer.lease.expiresAt&&Date.parse(origin.requestedAt)>=Date.parse(writer.lease.startsAt)&&
  Date.parse(origin.verifiedAt!)<Date.parse(writer.lease.expiresAt)&&Date.parse(origin.requestedAt)<=Date.parse(origin.verifiedAt!),
  'RELEASE_WRITER_HISTORY_MISMATCH');
 const binding=readBound(directory,writer,slotFor(writer.operation));
 const target=mode==='precheck'?plan.predecessor:plan.staged?.[slotFor(plan.operation)];
 need(binding&&target&&sameDeployment(binding,target)&&binding.archiveSha256===writer.artifact.archiveSha256&&
  isDeepStrictEqual(binding.writers,writer.artifact.writers),'LIVE_WRITER_REQUIRED');
 const runtime=checkedRuntime(writer,process.env);
 return withProductionHostLock(directory,{releaseId:plan.releaseId,operation:'release-center'},async()=>{
  const store=new PostgresStateStore(runtime.SUPABASE_DB_URL,scope,undefined,postgresWriteCutover(runtime.SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL,scope));
  const repo=new Repository(store);
  try{
   const meta=json(join(candidate,'package.json')) as {version:string};
   need(meta.version===center.version,'RELEASE_VERSION_CHANGED');

   if(mode==='precheck'){
    const recovery=recoveryProof(host,directory,candidate,plan);
    need(plan.operation==='promote'||plan.operation==='stage-fallback','INVALID_PREFLIGHT_OPERATION');
    releaseVerdict(plan,host,candidate,plan.operation==='promote'?'preflight':'stage-preflight');
    await checkReleaseIssues(plan,meta.version,[],()=>repo.read(),recovery?.fallbackVersion);
    return 'PRECHECK_PASSED';
   }
   const proof=json(external(proofFile,candidate)) as DeliveryProof;

   const delivery=verifiedDelivery(signed,host.provider,host.authorities,proof);
   const journal=json(join(directory,plan.releaseId+'-'+plan.operation+'.json')) as Journal;
   need(isDeepStrictEqual(proof.journal,journal)&&isDeepStrictEqual(proof.window,readWindow(directory))&&
    plan.staged&&writer.releaseId===plan.releaseId&&isDeepStrictEqual(writer.pair,plan.pair),'HOST_STATE_CHANGED');
   const stages=(['primary','fallback'] as const).map(slot=>stageJournal(directory,plan,slot));
   const recovery=recoveryProof(host,directory,candidate,plan,{journal,window:proof.window,stages});
   assertRecoveryDelivery(recovery,proof,stages);
   if(proof.previous){
    const original=proof.previous.proof;
    const archived=windowArchivePath(directory,original.journal.releaseId,original.window.resumedFrom);
    need(isDeepStrictEqual(original.window,json(archived))&&
     isDeepStrictEqual(original.journal,json(join(directory,original.journal.releaseId+'-promote.json'))),'HOST_PROMOTION_HISTORY_CHANGED');
   }
   releaseVerdict(plan,host,candidate,plan.operation==='promote'?'enforce':'preflight');
   await snapshotProductionRoute(host,plan,target,plan.staged,false,true);
   const bound={primary:readBound(directory,plan,'primary'),fallback:readBound(directory,plan,'fallback')};
   const witness=json(checkedFile(plan.databaseWitness,candidate));
   const epoch=validateOpenedDatabaseWitness(plan,witness,bound,journal);
   if(proof.window.routedReopen||host.routedReopen){
    need(proof.window.routedReopen&&host.routedReopen&&
      Date.parse((witness as {observedAt:string}).observedAt)>=Date.parse(proof.observation.through),'RELEASE_CURRENT_ROUTED_WITNESS_REQUIRED');
    requireRoutedWitness(host,directory,candidate,plan,witness,'deliver');
   }
   need(epoch===proof.observation.writerEpoch,'HOST_EPOCH_CHANGED');
   return await deliverRelease(repo,directory,delivery);
  }finally{await store.close();}
 });
}
if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 main().then(status=>console.log(JSON.stringify({status}))).catch(()=>{
  // No raw paths, payloads, credentials, issue identifiers or third-party errors.
  console.error(JSON.stringify({status:'BLOCKED',code:'RELEASE_CENTER_RECONCILIATION_REQUIRED'}));process.exitCode=1;
 });
}
