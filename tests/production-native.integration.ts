import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {PostgresWriteCutover} from '../server/write-cutover.ts';
import {Client} from 'pg';
import {captureNativeEditorPacket} from '../scripts/operate-production-native.ts';
import {applyNativeRelease,readNativePermit,reconcileNativeRelease,requireNativeReopenRoute,type NativeIntent,type NativePermit} from '../server/production-native.ts';
import {prepareEditorHandoff,verifyEditorReadback} from '../server/production-native-editor.ts';
import {sha256,stores,type Store} from '../server/production-host.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const lanes=['auth','automation','bau','classic','google_groups','limiter','period','scim','team','workspace'];
const rolesByStore={workspace:'pm_workspace_writer',kpi:'pm_kpi_server',ingress:'pm_cutover_ingress'} as const;

test('an interrupted SQL Editor retry can resume until the new handoff is committed',()=>{
 const directory=mkdtempSync(join(tmpdir(),'smartkpi-native-retry-'));
 const intent=join(directory,'native-intent.json');
 const backup=intent+'.before-retry';
 const previous=Buffer.from('{"challenge":"previous"}\n');
 const packet=(character:string)=>({handoff:{schema:'smartkpi.native-sql-editor-handoff.v1' as const,releaseId:'a'.repeat(8),
  operation:'native-reopen-primary' as const,project:'prj_Fixture',databaseProject:'p'.repeat(20),permitSha256:'a'.repeat(64),
  permitKeyId:'fixture',challenge:character.repeat(64),createdAt:'2026-12-10T10:00:00.000Z',expiresAt:'2026-12-10T10:05:00.000Z',
  sqlSha256:sha256('guarded test bytes'),readbackSqlSha256:sha256('read-only test bytes')},
 sql:'guarded test bytes',readbackSql:'read-only test bytes'});
 try{
  writeFileSync(intent,previous);
  writeFileSync(backup,previous); // The old intent was archived, but the process died before replacing it.
  const expected=packet('b');
  const report=captureNativeEditorPacket(directory,'fixture-reopen',intent,expected,true);
  assert.equal(report.status,'AWAITING_SQL_EDITOR');
  assert.deepEqual(JSON.parse(readFileSync(intent,'utf8')),expected.handoff);
  assert.deepEqual(readFileSync(backup),previous);
  assert.throws(()=>captureNativeEditorPacket(directory,'fixture-reopen',intent,packet('c'),true),/RECOVERY_ATTEMPT_ALREADY_USED/);
 }finally{
  for(const character of ['b','c']){
   const prefix=join(directory,'fixture-reopen-'+character.repeat(24));
   for(const ending of ['.sql','-readback.sql'])rmSync(prefix+ending,{force:true});
  }
  for(const file of [intent,backup])rmSync(file,{force:true});
  rmdirSync(directory);
 }
});

test('a signed subsequent release and SQL Editor handoffs fence, reopen and fall back with exact PostgreSQL writers',async()=>{
 const fixture=await postgresFixture();
 const database=new URL(fixture.adminUrl).pathname.slice(1);
 const scope='native-release-fixture';
 const loginPrefix='native_'+randomBytes(5).toString('hex');
 const credentials=new Map<string,string>();
 const initializedRoles:string[]=[];
 const hostname=new URL(fixture.adminUrl);
 const clients:Client[]=[];
 const createLogin=async(suffix:string,capability:string)=>{
  const login=loginPrefix+'_'+suffix;
  const password=randomBytes(24).toString('hex');
  await fixture.admin.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' VALID UNTIL '2099-01-01 00:00:00Z';
   GRANT ${capability} TO ${login} WITH INHERIT ${capability==='pm_cutover_owner'?'FALSE':'TRUE'}, SET ${capability==='pm_cutover_owner'?'TRUE':'FALSE'}, ADMIN FALSE`);
  initializedRoles.push(login);
  credentials.set(login,password);
  const {rows:[row]}=await fixture.admin.query<{oid:string}>('select oid::text from pg_roles where rolname=$1',[login]);
  return {login,oid:row.oid};
 };
 const cohort=async(slot:string,candidate:string)=>{
  const deployment='dpl_Fixture'+slot;
  const writers:NativePermit['predecessor']['writers']=[];
  for(const store of Object.keys(stores) as Store[]){
   const role=await createLogin(slot+'_'+store,rolesByStore[store]);
   writers.push({...role,store,identitySha256:sha256(JSON.stringify([store,'postgres',role.login]))});
  }
  return {deployment,candidate,writers};
 };
 const clientFor=async(login:string)=>{
  const url=new URL(hostname);
  url.username=login;
  url.password=credentials.get(login)!;
  const connection=new Client({connectionString:url.toString(),ssl:false});
  clients.push(connection);
  await connection.connect();
  return connection;
 };
 try{
  const predecessor=await cohort('incumbent','a'.repeat(40));
  const staged={primary:await cohort('primary','b'.repeat(40)),fallback:await cohort('fallback','c'.repeat(40))};
  // Seed an installed, open generation through the same database functions used in deployment.
  await fixture.admin.query('BEGIN; SET LOCAL ROLE pm_cutover_owner');
  for(const writer of predecessor.writers)await fixture.admin.query('select pm_cutover.register_writer($1,$2,$3,$4)',
   [writer.login,writer.store,scope,predecessor.deployment]);
  await fixture.admin.query('select pm_cutover.close_generation()');
  for(const lane of lanes)await fixture.admin.query("select pm_cutover.resolve_inherited_hold('*',$1,'synthetic-installed-release')",[lane]);
  await fixture.admin.query('select pm_cutover.reopen($1,$2)',[predecessor.deployment,scope]);
  await fixture.admin.query('COMMIT');
  // Advance only this disposable fixture's original cutoff past the limiter minute.
  await fixture.admin.query("update pm_cutover.cutoff set closed_at=clock_timestamp()-interval '2 minutes' where epoch=0");

  const operator=await createLogin('operator','pm_cutover_owner');
  const client=await clientFor(operator.login);
  const ingress=await clientFor(predecessor.writers.find(writer=>writer.store==='ingress')!.login);
  const provider={project:'prj_fixture',projectName:'fixture',team:'fixture',teamId:'team_fixture',domain:'fixture.vercel.app',region:'sin1',
   databaseProject:'aaaaaaaaaaaaaaaaaaaa',databasePooler:'aws-0-ap-southeast-1.pooler.supabase.com',scopeSha256:sha256(scope)};
  const keys=generateKeyPairSync('ed25519');
  const authorities=[{keyId:'fixture-owner',publicKeyPem:keys.publicKey.export({type:'spki',format:'pem'}).toString(),
   operations:['native-close-primary','native-reopen-primary','native-close-fallback','native-reopen-fallback']}];
  const ref={file:'/synthetic/fixture.json',sha256:'e'.repeat(64)};
  const plan:NativePermit={schema:'smartkpi.production-native-permit.v1',operation:'native-close-primary',releaseId:'abcdabcd',provider,
   pair:{primary:staged.primary.candidate,fallback:staged.fallback.candidate},predecessor,staged,operatorLogin:operator.login,
   baseEpoch:1,fenceEpoch:1,lease:{reference:'fixture-release',operator:'fixture',startsAt:new Date(Date.now()-5_000).toISOString(),
    expiresAt:new Date(Date.now()+180_000).toISOString()},writerValidThrough:new Date(Date.now()+600_000).toISOString(),
   verification:{candidateRepo:'/synthetic/repo',manifest:ref,bundle:ref,hostedCi:ref}};
  const authorize=(operation:NativePermit['operation'],fenceEpoch=1,overrides:Partial<NativePermit>={})=>{
   const payload=JSON.stringify({...plan,operation,fenceEpoch,...overrides});
   const signed={keyId:authorities[0].keyId,payload,signature:sign(null,Buffer.from(payload),keys.privateKey).toString('base64')};
   assert.throws(()=>readNativePermit(signed,provider,[{...authorities[0],operations:['promote']}]),/AUTHORITY_OPERATION_MISMATCH/);
   assert.throws(()=>readNativePermit(signed,provider,authorities,Date.parse(plan.lease.expiresAt)),/LEASE_NOT_CURRENT/);
   return readNativePermit(signed,provider,authorities);
  };
  const signedClose=authorize('native-close-primary');
  const reopening=authorize('native-reopen-primary').plan;
  const journal={status:'ROUTE_VERIFIED',releaseId:plan.releaseId,operation:'promote',project:provider.project,pair:plan.pair,
   predecessor,deployment:staged.primary.deployment,databaseEpoch:1,permitSha256:'3'.repeat(64),
   requestedAt:new Date().toISOString(),verifiedAt:new Date().toISOString(),leaseReference:plan.lease.reference,
   leaseExpiresAt:plan.lease.expiresAt};
  const liveRoute={observedAt:new Date().toISOString(),canonical:staged.primary,healthy:true};
  requireNativeReopenRoute(reopening,journal,liveRoute);
  for(const altered of [{leaseReference:'different-lease'},{databaseEpoch:2},{status:'ROUTED_UNHEALTHY'},
   {predecessor:{...predecessor,candidate:'4'.repeat(40)}}]){
   assert.throws(()=>requireNativeReopenRoute(reopening,{...journal,...altered},liveRoute),/VERIFIED_CANONICAL_ROUTE_REQUIRED/);
  }
  const now=Date.now();
  const minutesAgo=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  const resumed={...reopening,lease:{...plan.lease,startsAt:minutesAgo(10)}};
  const earlierJournal={...journal,requestedAt:minutesAgo(8),verifiedAt:minutesAgo(7)};
  requireNativeReopenRoute(resumed,earlierJournal,liveRoute,now);
  for(const altered of [{observedAt:minutesAgo(6)},{canonical:staged.fallback},{healthy:false}]){
   assert.throws(()=>requireNativeReopenRoute(resumed,earlierJournal,{...liveRoute,...altered},now),/FRESH_CANONICAL_READBACK_REQUIRED/);
  }
  assert.throws(()=>requireNativeReopenRoute(resumed,earlierJournal,liveRoute,Date.parse(resumed.lease.expiresAt)),/LEASE_NOT_CURRENT/);
  await fixture.admin.query('BEGIN');
  try{
   await fixture.admin.query("select pg_advisory_xact_lock(hashtextextended('smartkpi:production-native-release:'||$1,0))",[provider.scopeSha256]);
   await assert.rejects(applyNativeRelease(client,signedClose,database,()=>assert.fail('busy release issued an intent')),
    /ADVISORY_LOCK_BUSY/);
  }finally{await fixture.admin.query('ROLLBACK');}

  // A release outbox may lose its response. Only a durably rejected reservation
  // permits the next request ID, never an unconfirmed or mismatched attempt.
  const writer=await clientFor(predecessor.writers.find(w=>w.store==='workspace')!.login);
  const gate=new PostgresWriteCutover(ingress,writer,scope);
  const principalHash=sha256('test-release-scope');
  const attempt={lane:'workspace' as const,actorId:'fixture-operator',requestId:'release_'+sha256('fixture-event').slice(0,48)+'_0',digest:sha256('fixture-observation')};
  const rejection=(hash:string)=>gate.recoverRejected(attempt.lane,attempt.actorId,attempt.requestId,hash,attempt.digest);
  assert.equal(await gate.reserve(attempt,{principalHash}),'reserved');
  assert.equal(await gate.reserve(attempt,{principalHash}),'held');
  assert.equal(await rejection(principalHash),null);
  await gate.reject(attempt);
  assert.equal(await gate.reserve(attempt,{principalHash}),'held');
  assert.equal(await rejection(sha256('other-principal')),null);
  assert.equal((await rejection(principalHash))?.status,'rejected');
  const retry={...attempt,requestId:attempt.requestId.slice(0,-1)+'1'};
  assert.equal(await gate.reserve(retry,{principalHash}),'reserved');
  await gate.reject(retry);

  const logicalRequest=[scope,'classic','fixture-actor','fixture-request','d'.repeat(64)];
  const reserve=await ingress.query('select pm_cutover.reserve($1,$2,$3,$4,$5) as outcome',logicalRequest);
  assert.equal(reserve.rows[0].outcome,'reserved');
  await assert.rejects(applyNativeRelease(client,signedClose,database,()=>assert.fail('pending release issued an intent')),
   /PENDING_OR_UNKNOWN_EFFECTS/);
  await ingress.query('select pm_cutover.reject($1,$2,$3,$4,$5)',logicalRequest);

  let interrupted:NativeIntent|undefined;
  await assert.rejects(applyNativeRelease(client,signedClose,database,entry=>{
   interrupted=entry;
   throw new Error('synthetic failure writing host intent');
  }),/synthetic failure writing host intent/);
  assert.ok(interrupted);
  assert.deepEqual(await reconcileNativeRelease(client,signedClose,database,interrupted),{status:'NOT_APPLIED'});

  const apply=async(operation:NativePermit['operation'],epoch:number,overrides:Partial<NativePermit>={})=>{
   const approved=authorize(operation,epoch,overrides);
   let recorded:NativeIntent|undefined;
   await applyNativeRelease(client,approved,database,entry=>{recorded=entry;});
   assert.ok(recorded);
   if(!overrides.existingFence){
    await assert.rejects(applyNativeRelease(client,approved,database,()=>assert.fail('completed release replayed a mutation')),
     /UNEXPECTED_GENERATION/);
   }
   const outcome=await reconcileNativeRelease(client,approved,database,recorded);
   assert.equal(outcome.status,'VERIFIED');
   if(outcome.status!=='VERIFIED')assert.fail('a committed release was not observed');
   return outcome.witness;
  };
  const firstClose=await apply('native-close-primary',1);
  assert.equal(firstClose.phase,'closed');
  assert.equal(firstClose.cutoff?.epoch,1);
  assert.equal(firstClose.writers.length,6);
  assert.equal(firstClose.unresolvedAdmissions,0);
  const firstOpen=await apply('native-reopen-primary',1);
  assert.equal(firstOpen.epoch,2);
  assert.equal(firstOpen.activeDeployment,staged.primary.deployment);
  const primaryIngress=await clientFor(staged.primary.writers.find(writer=>writer.store==='ingress')!.login);
  for(const writer of staged.primary.writers)await fixture.admin.query(`ALTER ROLE ${writer.login} NOLOGIN`);
  const secondClose=await apply('native-close-fallback',2);
  assert.equal(secondClose.cutoff?.epoch,2);
  assert.ok(secondClose.writers.filter(writer=>writer.slot==='primary').every(writer=>!writer.eligible&&writer.activatedEpoch===2));
  const recovered=await apply('native-reopen-fallback',2);
  assert.equal(recovered.epoch,3);
  assert.equal(recovered.activeDeployment,staged.fallback.deployment);
  assert.deepEqual(recovered.writers.map(writer=>writer.oid).sort(),firstClose.writers.map(writer=>writer.oid).sort());
  const retainedRequest=[scope,'classic','fixture-actor','retained-primary-request','f'.repeat(64)];
  const retained=await primaryIngress.query('select pm_cutover.reserve($1,$2,$3,$4,$5) as outcome',retainedRequest);
  assert.equal(retained.rows[0].outcome,'held');
  const next={primary:await cohort('nextprimary','1'.repeat(40)),fallback:await cohort('nextfallback','2'.repeat(40))};
  const nextPlan={releaseId:'abcdeeee',pair:{primary:next.primary.candidate,fallback:next.fallback.candidate},
   predecessor:staged.fallback,staged:next,baseEpoch:3};
  const nextClose=await apply('native-close-primary',3,nextPlan);
  assert.ok(nextClose.cutoff);
  const existingFence={canonical:{candidate:staged.fallback.candidate,deployment:staged.fallback.deployment},cutoff:nextClose.cutoff};
  await assert.rejects(apply('native-close-fallback',3,{...nextPlan,existingFence:{...existingFence,
   cutoff:{...existingFence.cutoff,highWater:existingFence.cutoff.highWater+1}}}),/EXISTING_FENCE_CHANGED/);
  const adopted=await apply('native-close-fallback',3,{...nextPlan,existingFence});
  assert.equal(adopted.operation,'rollback');
  assert.deepEqual(adopted.cutoff,nextClose.cutoff);
  assert.ok(adopted.writers.every(writer=>writer.activatedEpoch===null));
  const earlyFallback=await apply('native-reopen-fallback',3,nextPlan);
  assert.equal(earlyFallback.epoch,4);
  assert.equal(earlyFallback.activeDeployment,next.fallback.deployment);

  const editorPair={primary:await cohort('editorprimary','5'.repeat(40)),fallback:await cohort('editorfallback','6'.repeat(40))};
  const editorPlan={releaseId:'abcd9999',pair:{primary:editorPair.primary.candidate,fallback:editorPair.fallback.candidate},
   predecessor:next.fallback,staged:editorPair,baseEpoch:4};
  const observerKeys=generateKeyPairSync('ed25519');
  const observer={keyId:'db-observer',publicKeyPem:observerKeys.publicKey.export({type:'spki',format:'pem'}).toString(),
   operations:['native-sql-editor-observe']};
  const editorAuthorities=[...authorities,observer];
  async function runEditor(operation:NativePermit['operation'],fenceEpoch:number,overrides:Partial<NativePermit>={},expired=false,
   recoveredCutoff?:{epoch:number;highWater:number;closedAt:string}){
   const authorization={...authorize(operation,fenceEpoch,{...editorPlan,...overrides}),recoveredCutoff};
   const preparedAt=Date.now()-(expired?6*60_000:0);
   const packet=prepareEditorHandoff(authorization,authorities[0].keyId,randomBytes(32).toString('hex'),preparedAt,database);
   const read=async()=>{
    const results=await client.query(packet.readbackSql);
    const list=Array.isArray(results)?results:[results];
    const row=list.find(result=>result.command==='SELECT')?.rows[0]?.native_editor_readback;
    assert.ok(row);
    return row;
   };
   const signReadback=(readback:Awaited<ReturnType<typeof read>>,keyId=observer.keyId,privateKey=observerKeys.privateKey)=>{
    const payload=JSON.stringify({schema:'smartkpi.native-sql-editor-observation.v1',operation:'native-sql-editor-observe',
     source:'supabase-sql-editor',observedDatabaseProject:provider.databaseProject,
     sqlSha256:packet.handoff.sqlSha256,readbackSqlSha256:packet.handoff.readbackSqlSha256,readback});
    return {keyId,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
   };
   const verify=(observation:ReturnType<typeof signReadback>)=>
    verifyEditorReadback(authorization,packet.handoff,observation,editorAuthorities,Date.now()+1000,database);
   const before=await read();
   if(recoveredCutoff){
    const changed={...authorization,recoveredCutoff:{...recoveredCutoff,highWater:recoveredCutoff.highWater+1}};
    const wrong=prepareEditorHandoff(changed,authorities[0].keyId,randomBytes(32).toString('hex'),preparedAt,database);
    await assert.rejects(client.query(wrong.sql),/CUTOFF_DOES_NOT_BELONG_TO_LEASE/);
    await client.query('ROLLBACK');
    assert.deepEqual((await read()).cutoff,recoveredCutoff);
   }
   assert.throws(()=>verify(signReadback(before,authorities[0].keyId,keys.privateKey)),/INDEPENDENT_OBSERVER_REQUIRED/);
   assert.throws(()=>verify(signReadback({...before,challenge:'a'.repeat(64)})),/OBSERVATION_SCOPE_MISMATCH/);
   if(expired){
    await assert.rejects(client.query(packet.sql),/LEASE_NOT_CURRENT/);
    await client.query('ROLLBACK');
    assert.equal(verify(signReadback(await read())).status,'NOT_APPLIED');
    // Exercise the documented read-only projection on the disposable registry before and after binding.
    const guide=readFileSync(new URL('../docs/production-release-host.md',import.meta.url),'utf8').replaceAll('\r','');
    const projection=guide.split('\n```sql\n').map(part=>part.split('\n```')[0])
     .find(part=>part.startsWith('select jsonb_build_object(') && part.endsWith(') as cleanup_witness from'));
    assert.ok(projection && !projection.includes(';'));
    const query=packet.readbackSql.replace('select result as native_editor_readback from',()=>projection);
    const results=await client.query(query);
    const rows=Array.isArray(results)?results:[results];
    const fresh=rows.find(item=>item.command==='SELECT')?.rows[0]?.cleanup_witness;
    assert.equal(fresh?.standbyBindings,operation==='native-close-primary'?0:6);
    assert.equal(fresh.operation,'cleanup-stage-resume');
    assert.equal(fresh.epoch,before.epoch);
    assert.equal(fresh.scopeSha256,before.stateScopeSha256);
    assert.deepEqual(fresh.nativeReadback,{...before,observedAt:fresh.observedAt});
    return null;
   }
   if(!overrides.existingFence)assert.equal(verify(signReadback(before)).status,'AWAITING_SQL_EDITOR');
   try{await client.query(packet.sql);}catch(error){await client.query('ROLLBACK');throw error;}
   if(!overrides.existingFence){
    await assert.rejects(client.query(packet.sql),/UNEXPECTED_GENERATION/);
    await client.query('ROLLBACK');
   }
   const after=await read();
   const verified=verify(signReadback(after));
   if(verified.status!=='VERIFIED')assert.fail('SQL Editor effect was not independently observed');
   assert.throws(()=>verify(signReadback({...after,epoch:after.epoch+9})),/OUTCOME_UNCONFIRMED/);
   return verified.witness;
  }
  const pastLease={...plan.lease,startsAt:new Date(Date.now()-10*60_000).toISOString()};
  assert.equal(await runEditor('native-close-primary',4,{lease:pastLease},true),null);
  const editorClose=await runEditor('native-close-primary',4);
  assert.ok(editorClose);
  assert.equal(editorClose.phase,'closed');
  assert.ok(editorClose.cutoff);
  assert.equal(await runEditor('native-reopen-primary',4,{lease:pastLease},true),null);
  const editorOpen=await runEditor('native-reopen-primary',4);
  assert.ok(editorOpen);
  assert.equal(editorOpen.activeDeployment,editorPair.primary.deployment);
  for(const writer of editorPair.primary.writers)await fixture.admin.query(`ALTER ROLE ${writer.login} NOLOGIN`);
  const editorRollback=await runEditor('native-close-fallback',5);
  assert.ok(editorRollback);
  assert.equal(editorRollback.operation,'rollback');
  assert.ok(editorRollback.writers.filter(writer=>writer.slot==='primary').every(writer=>!writer.eligible));
  const editorRecovery=await runEditor('native-reopen-fallback',5);
  assert.ok(editorRecovery);
  assert.equal(editorRecovery.activeDeployment,editorPair.fallback.deployment);
  assert.equal(editorRecovery.epoch,6);
  const earlyPair={primary:await cohort('editornextprimary','7'.repeat(40)),fallback:await cohort('editornextfallback','8'.repeat(40))};
  const editorNext={releaseId:'abcd0001',pair:{primary:earlyPair.primary.candidate,fallback:earlyPair.fallback.candidate},
   predecessor:editorPair.fallback,staged:earlyPair,baseEpoch:6};
  const editorNextClose=await runEditor('native-close-primary',6,editorNext);
  assert.ok(editorNextClose?.cutoff);
  const editorExisting=await runEditor('native-close-fallback',6,{...editorNext,existingFence:{
   canonical:{deployment:editorPair.fallback.deployment,candidate:editorPair.fallback.candidate},cutoff:editorNextClose.cutoff}});
  assert.ok(editorExisting);
  assert.deepEqual(editorExisting.cutoff,editorNextClose.cutoff);
  assert.ok(editorExisting.writers.every(writer=>writer.activatedEpoch===null));
  const editorEarlyRecovery=await runEditor('native-reopen-fallback',6,editorNext);
  assert.ok(editorEarlyRecovery);
  assert.equal(editorEarlyRecovery.activeDeployment,earlyPair.fallback.deployment);
  const last={primary:await cohort('lastprimary','9'.repeat(40)),fallback:await cohort('lastfallback','d'.repeat(40))};
  const nextRelease={releaseId:'abcd0002',pair:{primary:last.primary.candidate,fallback:last.fallback.candidate},
   predecessor:earlyPair.fallback,staged:last,baseEpoch:7};
  const shut=await runEditor('native-close-primary',7,nextRelease);
  assert.ok(shut?.cutoff);
  await fixture.admin.query('select pg_sleep(0.05)');
  const freshLease={...plan.lease,reference:'routed-reopen',startsAt:new Date().toISOString()};
  const opened=await runEditor('native-reopen-primary',7,{...nextRelease,lease:freshLease},false,shut.cutoff);
  assert.ok(opened);
  assert.deepEqual(opened.cutoff,shut.cutoff);
  assert.equal(opened.activeDeployment,last.primary.deployment);
  assert.equal(opened.epoch,8);
 }finally{
  await Promise.allSettled(clients.map(client=>client.end()));
  await fixture.admin.query('ROLLBACK').catch(()=>{});
  for(const role of initializedRoles.reverse())await fixture.admin.query(`DROP ROLE IF EXISTS ${role}`);
  await fixture.close();
 }
});
