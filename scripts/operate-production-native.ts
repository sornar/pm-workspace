import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {TLSSocket} from 'node:tls';
import {pathToFileURL} from 'node:url';
import {Client} from 'pg';
import {external,hostConfig,json,releaseVerdict,snapshotProductionRoute,withProductionHostLock} from './operate-production-release.ts';
import {need,sha256,type Binding,type Slot} from '../server/production-host.ts';
import {applyNativeRelease,expectedNativeCanonical,nativeSlot,readNativePermit,reconcileNativeRelease,requireNativeReopenRoute,
 type NativeIntent,type NativePermit,type NativeWitness} from '../server/production-native.ts';
import {assertActiveWindow} from '../server/production-window.ts';
import {supabaseTls} from '../server/supabase-tls.ts';

const slots=['primary','fallback'] as const;

function operatorUrl(plan:NativePermit){
 const raw=process.env.SMARTKPI_PRODUCTION_OPERATOR_DATABASE_URL;
 let url:URL;
 try{url=new URL(raw??'');}catch{throw new Error('PRODUCTION_NATIVE_OPERATOR_CUSTODY_REQUIRED');}
 const direct=url.hostname===`db.${plan.provider.databaseProject}.supabase.co`&&url.username===plan.operatorLogin;
 const session=url.hostname===plan.provider.databasePooler&&url.username===`${plan.operatorLogin}.${plan.provider.databaseProject}`;
 need(url.protocol==='postgresql:'&&url.port==='5432'&&url.pathname==='/postgres'&&url.password&&!url.search&&!url.hash&&
  (direct||session),'PRODUCTION_NATIVE_OPERATOR_DATABASE_SCOPE_MISMATCH');
 return raw!;
}

function verifyStageBindings(plan:NativePermit,bindings:Partial<Record<Slot,Binding>>){
 for(const slot of slots){
  const stage=bindings[slot];
  const cohort=plan.staged[slot];
  need(stage?.deployment===cohort.deployment&&stage.candidate===cohort.candidate&&stage.writers.length===3&&
   cohort.writers.every(writer=>stage.writers.some(row=>row.store===writer.store&&row.identitySha256===writer.identitySha256)),
  'PRODUCTION_NATIVE_STAGE_BINDINGS_CHANGED');
 }
}

function verifyApprovedRoute(directory:string,plan:NativePermit){
 const slot=nativeSlot(plan.operation);
 const operation=slot==='primary'?'promote':'rollback';
 requireNativeReopenRoute(plan,json(join(directory,plan.releaseId+'-'+operation+'.json')));
}

function publish(file:string,value:unknown){
 const bytes=JSON.stringify(value)+'\n';
 writeFileSync(file,bytes,{flag:'wx',flush:true});
 return sha256(bytes);
}

function publishWitness(directory:string,stem:string,witness:NativeWitness){
 const bytes=JSON.stringify(witness)+'\n';
 const digest=sha256(bytes);
 const file=join(directory,stem+'-witness-'+Date.parse(witness.observedAt)+'-'+digest.slice(0,16)+'.json');
 if(existsSync(file))need(sha256(readFileSync(file))===digest,'PRODUCTION_NATIVE_WITNESS_FILE_CONFLICT');
 else writeFileSync(file,bytes,{flag:'wx',flush:true});
 return {status:'VERIFIED' as const,witness:file,sha256:digest,phase:witness.phase,epoch:witness.epoch,cutoff:witness.cutoff};
}

function replaceUnappliedIntent(intentPath:string,archived:string,entry:NativeIntent){
 const bytes=readFileSync(intentPath);
 if(existsSync(archived))need(readFileSync(archived).equals(bytes),'PRODUCTION_NATIVE_RECOVERY_ATTEMPT_ALREADY_USED');
 else writeFileSync(archived,bytes,{flag:'wx',flush:true});
 const temporary=intentPath+'.'+randomBytes(8).toString('hex')+'.tmp';
 publish(temporary,entry);
 renameSync(temporary,intentPath);
}

async function run([mode,permitPath,...extra]:string[]){
 need((mode==='apply'||mode==='reconcile'||mode==='retry')&&permitPath&&extra.length===0,'PRODUCTION_NATIVE_COMMAND_REQUIRED');
 const host=hostConfig();
 const input=external(permitPath);
 const authorization=readNativePermit(json(input),host.provider,host.authorities,Date.now(),mode==='reconcile');
 const {plan}=authorization;
 const candidate=external(plan.verification.candidateRepo);
 external(input,candidate);
 const directory=external(host.stateDirectory,candidate);
 const stem=plan.releaseId+'-'+plan.operation;
 const intentPath=join(directory,stem+'-intent.json');
 const close=plan.operation==='native-close-primary'||plan.operation==='native-close-fallback';
 return withProductionHostLock(directory,plan,async()=>{
  if(mode==='apply')need(!existsSync(intentPath),'PRODUCTION_NATIVE_EXISTING_INTENT_RECONCILE_FIRST');
  else need(existsSync(intentPath),'PRODUCTION_NATIVE_DURABLE_INTENT_REQUIRED');
  if(mode!=='reconcile'){
   assertActiveWindow(directory,plan);
   releaseVerdict(plan,host,candidate,'preflight');
   if(!close)verifyApprovedRoute(directory,plan);
   const route=await snapshotProductionRoute(host,plan,expectedNativeCanonical(plan),plan.staged,plan.operation==='native-close-fallback');
   verifyStageBindings(plan,route.bindings);
  }
  // The existing Production owner uses this login with SET LOCAL ROLE, which scopes the native SQL below.
  need(plan.operatorLogin==='postgres','PRODUCTION_NATIVE_HOST_WITNESS_OPERATOR_MISMATCH');
  const client=new Client({connectionString:operatorUrl(plan),ssl:supabaseTls(),application_name:'smartkpi-production-native',
   connectionTimeoutMillis:7_000,query_timeout:37_000});
  try{
   await client.connect();
   const stream=client.connection.stream;
   need(stream instanceof TLSSocket&&stream.authorized&&['TLSv1.2','TLSv1.3'].includes(stream.getProtocol()??''),'PRODUCTION_NATIVE_OPERATOR_TLS_REQUIRED');
   if(mode==='retry'){
    const prior=await reconcileNativeRelease(client,authorization,'postgres',json(intentPath) as NativeIntent);
    if(prior.status==='VERIFIED')return publishWitness(directory,stem,prior.witness);
   }
   if(mode!=='reconcile'){
    assertActiveWindow(directory,plan);
    await applyNativeRelease(client,authorization,'postgres',intent=>{
     if(mode==='retry')replaceUnappliedIntent(intentPath,join(directory,stem+'-first-not-applied.json'),intent);
     else publish(intentPath,intent);
    });
   }
   const result=await reconcileNativeRelease(client,authorization,'postgres',json(intentPath) as NativeIntent);
   if(result.status==='NOT_APPLIED')return {status:'NOT_APPLIED',intent:intentPath};
   return publishWitness(directory,stem,result.witness);
  }catch(error){
   if(existsSync(intentPath)){
    const code=error instanceof Error?error.message:'';
    return {status:'OUTCOME_UNCONFIRMED',intent:intentPath,
     code:/^PRODUCTION_[A-Z_]+$/.test(code)?code:'PRODUCTION_NATIVE_DATABASE_OPERATION_UNCONFIRMED'};
   }
   throw error;
  }finally{
   await client.end().catch(()=>{});
  }
 });
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 run(process.argv.slice(2)).then(result=>{
  console.log(JSON.stringify(result));
  if(result.status!=='VERIFIED')process.exitCode=1;
 }).catch(error=>{
  const code=error instanceof Error?error.message:'';
  console.error(JSON.stringify({status:'BLOCKED',code:/^PRODUCTION_[A-Z_]+$/.test(code)?code:'PRODUCTION_NATIVE_COMMAND_REFUSED'}));
  process.exitCode=1;
 });
}
