import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import test from 'node:test';
import {Client} from 'pg';
import {applyNativeRelease,readNativePermit,reconcileNativeRelease,requireNativeReopenRoute,type NativeIntent,type NativePermit} from '../server/production-native.ts';
import {sha256,stores,type Store} from '../server/production-host.ts';
import {postgresFixture} from './support/postgres-fixture.ts';

const lanes=['auth','automation','bau','classic','google_groups','limiter','period','scim','team','workspace'];
const rolesByStore={workspace:'pm_workspace_writer',kpi:'pm_kpi_server',ingress:'pm_cutover_ingress'} as const;

test('a signed subsequent release drains, fences, opens and falls back using exact PostgreSQL writers',async()=>{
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
  requireNativeReopenRoute(reopening,journal);
  for(const altered of [{leaseReference:'different-lease'},{databaseEpoch:2},{status:'ROUTED_UNHEALTHY'},
   {predecessor:{...predecessor,candidate:'4'.repeat(40)}}]){
   assert.throws(()=>requireNativeReopenRoute(reopening,{...journal,...altered}),/VERIFIED_CANONICAL_ROUTE_REQUIRED/);
  }
  await fixture.admin.query('BEGIN');
  try{
   await fixture.admin.query("select pg_advisory_xact_lock(hashtextextended('smartkpi:production-native-release:'||$1,0))",[provider.scopeSha256]);
   await assert.rejects(applyNativeRelease(client,signedClose,database,()=>assert.fail('busy release issued an intent')),
    /ADVISORY_LOCK_BUSY/);
  }finally{await fixture.admin.query('ROLLBACK');}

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
 }finally{
  await Promise.allSettled(clients.map(client=>client.end()));
  await fixture.admin.query('ROLLBACK').catch(()=>{});
  for(const role of initializedRoles.reverse())await fixture.admin.query(`DROP ROLE IF EXISTS ${role}`);
  await fixture.close();
 }
});
