import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,rmdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {ensureExclusiveInventory,inspectRoute,type Host,type Remote} from '../scripts/operate-production-release.ts';
import {verifyDeadLock} from '../scripts/recover-production-host-lock.ts';
import {checkedPackaging,checkedRuntime,checkedStagedDeployment,dispatchRecorded,matchingRuntimeObservation,promotionIsTerminal,protectedStageProbeRequest,readPermit,routeCommand,selectExistingProjectStageCredential,sha256,stageCommand,stageProbeNeedsDispatch,stores,validateDatabaseWitness,validateOpenedDatabaseWitness,verdict,
 type Authority,type Binding,type Journal,type Operation,type Permit,type Provider,type Slot} from '../server/production-host.ts';

const at=Date.parse('2026-06-09T16:00:00.000Z');
const date=(minutes:number)=>new Date(at+minutes*60_000).toISOString();
const primary='1'.repeat(40),fallback='2'.repeat(40),legacy='3'.repeat(40),archive='a'.repeat(64),nonce='b'.repeat(64);
const provider:Provider={project:'prj_Test',projectName:'smartkpi-simulation',team:'example-team',teamId:'team_Test',domain:'smartkpi.example.com',region:'sin1',
 databaseProject:'x'.repeat(20),databasePooler:'aws-0-ap-southeast-1.pooler.supabase.com',scopeSha256:'c'.repeat(64)};
const key=generateKeyPairSync('ed25519');
const authority:Authority={keyId:'qa-operation',publicKeyPem:key.publicKey.export({type:'spki',format:'pem'}).toString(),operations:['stage-fallback']};
const ref={file:'/operator/proof.json',sha256:'d'.repeat(64)};
const staged={primary:{candidate:primary,deployment:'dpl_Primary'},fallback:{candidate:fallback,deployment:'dpl_Fallback'}};
const roster=(slot:Slot)=>Object.entries(stores).map(([store],index)=>({store:store as keyof typeof stores,
 identitySha256:sha256(JSON.stringify([store,'postgres',`rollout_${slot}_${index+1}`]))}));
const bindings:Record<Slot,Binding>={primary:{...staged.primary,archiveSha256:archive,writers:roster('primary')},
 fallback:{...staged.fallback,archiveSha256:archive,writers:roster('fallback')}};
const packaging={candidate:fallback,tree:'4'.repeat(40),ref:'refs/heads/sornar/dev/release/example-fallback',toolingCommit:'5'.repeat(40),
 packagerSha256:'e'.repeat(64),run:'1234',attempt:1,artifactId:4321,artifactSha256:'f'.repeat(64),archiveSha256:archive};
const lanes=['auth','automation','bau','classic','google_groups','limiter','period','scim','team','workspace'].map(lane=>({lane,held:false}));

function permit(operation:Operation='stage-fallback'):Permit{
 const artifact={directory:'/operator/prebuilt',inputSha256:sha256('output'),archiveSha256:archive,packaging:ref,writers:roster('fallback')};
 return {schema:'smartkpi.production-host-permit.v1',operation,releaseId:'abcd1234',provider,pair:{primary,fallback},
  predecessor:{deployment:'dpl_Legacy',candidate:legacy},lease:{startsAt:date(-15),expiresAt:date(20),operator:'release operator',reference:'owner approval'},
  verification:{candidateRepo:'/read-only/checkout',manifest:ref,bundle:ref,hostedCi:ref},databaseWitness:ref,
  ...(operation==='stage-fallback'?{artifact}:{staged})};
}

function witness(plan:Permit,phase:'compatibility'|'closed'){
 const writer=(slot:Slot)=>roster(slot).map((row,index)=>({...row,oid:String((slot==='primary'?100:200)+index),slot,
  eligible:true,passwordExpiresAt:date(180),deployment:staged[slot].deployment,activatedEpoch:null}));
 return {schema:'smartkpi.production-host-database-witness.v1',releaseId:plan.releaseId,operation:plan.operation,
  databaseProject:provider.databaseProject,scopeSha256:provider.scopeSha256,database:'postgres',sessionUser:'postgres',effectiveUser:'pm_cutover_owner',
  phase,epoch:0,activeDeployment:null,observedAt:date(-0.5),writers:[...writer('primary'),...writer('fallback')],
  legacyWritesPreserved:true,cutoff:{epoch:0,highWater:41,closedAt:date(-1)},unresolvedAdmissions:0,unresolvedDispatches:0,lanes};
}

const envelope=(plan:Permit)=>{
 const payload=JSON.stringify(plan);
 return {keyId:authority.keyId,payload,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64')};
};

test('verify the permit Ed25519 signature, operation scope, exact provider and current lease',()=>{
 const plan=permit();
 const signed=envelope(plan);
 assert.equal(readPermit(signed,provider,[authority],at).plan.releaseId,plan.releaseId);
 assert.throws(()=>readPermit({...signed,payload:signed.payload+' '},provider,[authority],at),/SIGNATURE_INVALID/);
 assert.throws(()=>readPermit(envelope(permit('promote')),provider,[authority],at),/AUTHORITY_OPERATION_MISMATCH/);
 assert.throws(()=>readPermit(signed,{...provider,databaseProject:'y'.repeat(20)},[authority],at),/SCOPED_LEASE_REQUIRED/);
 assert.throws(()=>readPermit(signed,provider,[authority],at+30*60_000),/SCOPED_LEASE_REQUIRED/);
 assert.equal(readPermit(signed,provider,[authority],at+30*60_000,true).plan.operation,'stage-fallback');
});

test('stage requires compatibility generation and distinct cross-slot writer identities and OIDs',()=>{
 const plan=permit(),actual=witness(plan,'compatibility');
 assert.doesNotThrow(()=>validateDatabaseWitness(plan,actual,{},at));
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,legacyWritesPreserved:false},{},at),/PREPARED_STAGE_DATABASE/);
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,observedAt:date(-6)},{},at),/FRESH_DATABASE_SCOPE/);
 const [first,...rest]=actual.writers;
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,writers:[{...first,oid:rest[0].oid},...rest]},{},at),/FRESH_DATABASE_SCOPE/);
});

test('subsequent release Stage preserves the open native incumbent and promotion advances later epochs',()=>{
 const stage=permit(),open={...witness(stage,'compatibility'),phase:'open',epoch:8,activeDeployment:stage.predecessor.deployment,legacyWritesPreserved:false};
 assert.equal(validateDatabaseWitness(stage,open,{},at),8);
 assert.throws(()=>validateDatabaseWitness(stage,{...open,activeDeployment:'dpl_Other'},{},at),/PREPARED_STAGE_DATABASE/);
 const promote=permit('promote'),record=witness(promote,'closed');
 assert.equal(validateDatabaseWitness(promote,{...record,epoch:8,cutoff:{...record.cutoff,epoch:8}},bindings,at),8);
});

test('promotion requires a fresh closed cutoff and six actual provider-bound writers',()=>{
 const plan=permit('promote'),actual=witness(plan,'closed');
 assert.doesNotThrow(()=>validateDatabaseWitness(plan,actual,bindings,at));
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,unresolvedDispatches:1},bindings,at),/CLOSED_RECONCILED_FENCE/);
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,lanes:lanes.map(row=>({...row,held:row.lane==='automation'}))},bindings,at),/CLOSED_RECONCILED_FENCE/);
 assert.throws(()=>validateDatabaseWitness(plan,{...actual,cutoff:{...actual.cutoff,closedAt:date(-20)}},bindings,at),/CLOSED_RECONCILED_FENCE/);
 assert.throws(()=>validateDatabaseWitness(plan,actual,{...bindings,primary:{...bindings.primary,deployment:'dpl_Other'}},at),/CLOSED_RECONCILED_FENCE/);
});

test('epoch-one rollback requires the activated primary predecessor and the standby compatible fallback',()=>{
 const plan=permit('rollback'),actual=witness(plan,'closed');
 const closed={...actual,epoch:1,cutoff:{...actual.cutoff,epoch:1},writers:actual.writers.map(row=>({...row,
  activatedEpoch:row.slot==='primary'?1:null}))};
 assert.throws(()=>validateDatabaseWitness(plan,closed,bindings,at),/ROLLBACK_PREDECESSOR_WRONG/);
 assert.doesNotThrow(()=>validateDatabaseWitness({...plan,predecessor:staged.primary},closed,bindings,at));
 assert.doesNotThrow(()=>validateDatabaseWitness({...plan,predecessor:staged.primary},{...closed,
  writers:closed.writers.map(writer=>({...writer,eligible:writer.slot!=='primary'}))},bindings,at));
 assert.deepEqual(routeCommand({...plan,predecessor:staged.primary}),['promote','dpl_Fallback','--timeout=20s','--non-interactive']);
});

test('final verification requires a fresh observation of the newly reopened canonical generation',()=>{
 const plan=permit('promote'),closed=witness(plan,'closed');
 const journal:Journal={releaseId:plan.releaseId,operation:'promote',permitSha256:sha256('permit'),project:provider.project,
  pair:plan.pair,predecessor:plan.predecessor,requestedAt:date(-2),verifiedAt:date(-1),databaseEpoch:9,status:'ROUTE_VERIFIED'};
 const opened={...closed,phase:'open',epoch:10,activeDeployment:staged.primary.deployment,writers:closed.writers.map(row=>({...row,
  activatedEpoch:row.slot==='primary'?10:null}))};
 assert.equal(validateOpenedDatabaseWitness(plan,opened,bindings,journal,at),10);
 assert.throws(()=>validateOpenedDatabaseWitness(plan,closed,bindings,journal,at),/REOPENED_GENERATION_REQUIRED/);
 assert.throws(()=>validateOpenedDatabaseWitness(plan,{...opened,activeDeployment:staged.fallback.deployment},bindings,journal,at),/REOPENED_GENERATION_REQUIRED/);
 assert.throws(()=>validateOpenedDatabaseWitness(plan,{...opened,observedAt:date(-1.5)},bindings,journal,at),/REOPENED_GENERATION_REQUIRED/);
});

test('stage selects exact Production artifact and takes approved credential names without values on the command line',()=>{
 const plan=permit();
 const env=Object.fromEntries(Object.values(stores).map((store,index)=>[store,
  `postgresql://rollout_fallback_${index+1}.${provider.databaseProject}:${String(index+1).repeat(64)}@${provider.databasePooler}:6543/postgres`]));
 assert.deepEqual(checkedRuntime(plan,env),env);
 assert.throws(()=>checkedRuntime(plan,{...env,[stores.kpi]:env[stores.workspace]}),/RUNTIME_CUSTODY_INVALID/);
 assert.throws(()=>checkedRuntime(plan,{...env,[stores.kpi]:env[stores.kpi].replace(provider.databasePooler,'other.example.com')}),/RUNTIME_CUSTODY_INVALID/);
 assert.equal(checkedPackaging(plan,packaging).run,'1234');
 assert.throws(()=>checkedPackaging(plan,{...packaging,candidate:primary}),/EXACT_PACKAGING_PROOF_REQUIRED/);
 const args=stageCommand(plan,nonce,packaging);
 assert(args.includes('--prod')&&args.includes('--skip-domain')&&args.includes('--prebuilt'));
 for(const name of Object.values(stores))assert(args.some((item,index)=>item==='--env'&&args[index+1]===name));
 for(const secret of Object.values(env))assert(!args.includes(secret));
});

test('provider stage and runtime proof share immutable Deployment, artifact, nonce, and within-window TLS evidence',()=>{
 const plan=permit(),url='stage-fallback.vercel.app',id=staged.fallback.deployment;
 const journal:Journal={releaseId:plan.releaseId,operation:'stage-fallback',permitSha256:sha256('permit'),project:provider.project,
  pair:plan.pair,predecessor:plan.predecessor,requestedAt:date(-2),expiresAt:date(10),nonce,packaging,status:'REQUESTED'};
 const deploy={id,url,target:'production',readyState:'READY',projectId:provider.project,regions:[provider.region],createdAt:at,
  meta:{smartkpiObservation:nonce,smartkpiCandidate:fallback,smartkpiPairSlot:'fallback',smartkpiArchiveSha256:archive,
   smartkpiNormalizedInputSha256:plan.artifact!.inputSha256,smartkpiPackagingRun:packaging.run,smartkpiPackagingArtifact:String(packaging.artifactId)}};
 assert.deepEqual(checkedStagedDeployment(deploy,plan,journal),{id,url});
 assert.throws(()=>checkedStagedDeployment({...deploy,meta:{...deploy.meta,smartkpiPackagingArtifact:'456'}},plan,journal),/PROVIDER_STAGE_IDENTITY/);
 const observation={event:'staged-runtime-binding',schema:'smartkpi.staged-runtime-binding-observation.v1',projectId:provider.project,
  deploymentId:id,hostname:url,target:'production',buildSha:fallback,workspaceScopeSha256:provider.scopeSha256,challenge:nonce,observedAt:date(-0.5),
  bindings:roster('fallback').map(row=>({...row,tls:'TLSv1.3'}))};
 assert(matchingRuntimeObservation(observation,plan,journal,id,url,at));
 assert(!matchingRuntimeObservation({...observation,observedAt:date(1)},plan,journal,id,url,at));
 assert(!matchingRuntimeObservation({...observation,hostname:provider.domain},plan,journal,id,url,at));
 assert(!matchingRuntimeObservation({...observation,bindings:observation.bindings.map(row=>({...row,tls:'SSLv3'}))},plan,journal,id,url,at));
});

test('Stage may dispatch a single optional probe only in its original lease and observation window',()=>{
 const plan=permit();
 const journal:Journal={releaseId:plan.releaseId,operation:'stage-fallback',permitSha256:sha256('permit'),project:provider.project,
  pair:plan.pair,predecessor:plan.predecessor,requestedAt:date(-2),expiresAt:date(10),nonce,packaging,status:'REQUESTED',
  leaseReference:plan.lease.reference,leaseExpiresAt:plan.lease.expiresAt};
 assert(stageProbeNeedsDispatch(plan,journal,at));
 assert(!stageProbeNeedsDispatch(plan,{...journal,probeAttemptedAt:date(-1)},at));
 assert(!stageProbeNeedsDispatch(plan,{...journal,leaseReference:'different window'},at));
 assert(!stageProbeNeedsDispatch(plan,journal,Date.parse(date(10))));
 assert(!stageProbeNeedsDispatch(plan,{...journal,expiresAt:date(30)},Date.parse(date(25))));
 assert(!stageProbeNeedsDispatch(plan,{...journal,requestedAt:date(1)},at));
});

test('only a unique current Automation Bypass entry on the pinned protected project may power the exact Stage GET',()=>{
 const key='synthetic-existing-credential';
 const active={scope:'automation-bypass'},safe={id:provider.project,name:provider.projectName,accountId:provider.teamId,
  autoAssignCustomDomains:false,ssoProtection:{deploymentType:'all_except_custom_domains'},protectionBypass:{[key]:active,
   expired:{...active,expiresAt:at-1},revoked:{...active,revoked:true},share:{scope:'shareable-link'}}};
 assert.equal(selectExistingProjectStageCredential(safe,provider,at),key);
 assert.equal(selectExistingProjectStageCredential({...safe,id:'prj_Other'},provider,at),undefined);
 assert.equal(selectExistingProjectStageCredential({...safe,accountId:'team_Other'},provider,at),undefined);
 assert.equal(selectExistingProjectStageCredential({...safe,autoAssignCustomDomains:true},provider,at),undefined);
 assert.equal(selectExistingProjectStageCredential({...safe,protectionBypass:{...safe.protectionBypass,second:active}},provider,at),undefined);
 assert.equal(selectExistingProjectStageCredential({...safe,protectionBypass:{'bad\r\nheader':active}},provider,at),undefined);
 const stage={id:'dpl_ExactSynthetic',url:'exact-synthetic.vercel.app'};
 const req=protectedStageProbeRequest(stage,provider,key);
 assert.deepEqual(req,{url:'https://exact-synthetic.vercel.app/api/health',options:{method:'GET',
  headers:{'x-vercel-protection-bypass':key},redirect:'manual',credentials:'omit',cache:'no-store'}});
 assert.throws(()=>protectedStageProbeRequest({...stage,url:provider.domain},provider,key),/STAGE_PROBE_TARGET_INVALID/);
 assert.throws(()=>protectedStageProbeRequest({...stage,url:'exact-synthetic.vercel.app.evil.example'},provider,key),/STAGE_PROBE_TARGET_INVALID/);
});

test('provider terminal status accepts only the exact idle or currently routed deployment formats',()=>{
 const live={id:'dpl_Current',url:'exact-deployment.vercel.app'},project='smartkpi',version='66.0.0';
 const banner='Vercel CLI 66.0.0\n> Checking promotion status of smartkpi…';
 assert(promotionIsTerminal('> No deployment promotion in progress for smartkpi.',banner,version,project,live));
 assert(promotionIsTerminal(`> Success! smartkpi was promoted to ${live.url} (${live.id})`,banner,version,project,live));
 assert(!promotionIsTerminal(`> Success! smartkpi was promoted to ${live.url} (dpl_Other)`,banner,version,project,live));
 assert(!promotionIsTerminal('pending: No deployment promotion in progress',banner,version,project,live));
 assert(!promotionIsTerminal('No deployment promotion in progress\nUnexpected provider result',banner,version,project,live));
});

type ListedDeployment=Remote['deployments'][number];
const incumbentId='dpl_Legacy';
const preLeaseAt=at-60*60_000;
const preLeaseBlocked=(uid:string):ListedDeployment=>({uid,projectId:provider.project,created:preLeaseAt,target:'production',readyState:'BLOCKED'});
const listedIncumbent:ListedDeployment={...preLeaseBlocked(incumbentId),readyState:'READY'};
const refused=(row:ListedDeployment)=>({id:row.uid,projectId:provider.project,createdAt:row.created,target:'production',readyState:'BLOCKED',source:'cli',
 alwaysRefuseToBuild:true,buildSkipped:true,isInConcurrentBuildsQueue:false,isInSystemBuildsQueue:false,aliasAssigned:false,alias:[provider.domain],builds:[],
 seatBlock:{blockCode:'TEAM_ACCESS_REQUIRED',isVerified:false}});
const idlePromotion=`> No deployment promotion in progress for ${provider.projectName}.`;

function providerReadback(listed:ListedDeployment[],details:Record<string,unknown>,options:{
 inventoryAfter?:ListedDeployment[];aliases?:string[];promotions?:string[];productionTargets?:string[];
}={}){
 const calls:string[]=[];
 let listingReads=0,aliasReads=0,promotionReads=0,projectReads=0;
 const host:Host={schema:'smartkpi.production-host.v1',provider,authorities:[],stateDirectory:'/operator/state',
  vercelPackageDirectory:'/operator/vercel',vercelEntrySha256:'',vercelPackageSha256:'',releaseTrustFile:'/operator/trust.json',
  packagingWorkflow:'.github/workflows/verify.yml'};
 const cli=Object.assign((args:string[])=>{
  if(args[0]==='promote'){
   assert.equal(args[1],'status');
   calls.push('promotion-status');
   return {out:options.promotions?.[promotionReads++]??idlePromotion,err:`Vercel CLI 66.0.0\n> Checking promotion status of ${provider.projectName}…`};
  }
  assert.equal(args[0],'api');
  assert.equal(args[2],'--raw');
  const path=new URL(args[1],'https://api.vercel.com');
  assert.equal(path.searchParams.get('teamId'),provider.teamId);
  calls.push(path.pathname);
  let response:unknown;
  if(path.pathname===`/v9/projects/${provider.project}`){
   response={id:provider.project,name:provider.projectName,accountId:provider.teamId,link:null,autoAssignCustomDomains:false,
    ssoProtection:{deploymentType:'all_except_custom_domains'},targets:{production:{id:options.productionTargets?.[projectReads++]??incumbentId}}};
  }else if(path.pathname===`/v4/aliases/${provider.domain}`){
   response={alias:provider.domain,projectId:provider.project,deploymentId:options.aliases?.[aliasReads++]??incumbentId};
  }else if(path.pathname===`/v13/deployments/${incumbentId}`){
   response={...listedIncumbent,id:incumbentId,url:'incumbent-synthetic.vercel.app'};
  }else if(path.pathname==='/v6/deployments'){
   assert.equal(path.searchParams.get('projectId'),provider.project);
   response={deployments:listingReads++===0?listed:options.inventoryAfter??listed,pagination:{next:null}};
  }else{
   const id=path.pathname.slice('/v13/deployments/'.length);
   assert.equal(path.pathname,`/v13/deployments/${id}`);
   assert(Object.hasOwn(details,id),`Unexpected detail read for ${id}`);
   response=details[id];
  }
  return {out:JSON.stringify(response),err:''};
 },{version:'66.0.0'});
 return {host,cli,calls};
}

test('stage resume confirms the exact historical nonce once in refreshed inventory',()=>{
 const plan=permit(),nonce='0'.repeat(64),oldStage={...listedIncumbent,uid:'dpl_OriginalStage',meta:{smartkpiObservation:nonce}};
 const refusedAuthor=preLeaseBlocked('dpl_RefusedAuthor');
 const listed=[listedIncumbent,oldStage,refusedAuthor];
 const expected=[{deployment:oldStage.uid,nonce}];
 const unchanged=providerReadback(listed,{dpl_RefusedAuthor:refused(refusedAuthor)});
 assert.deepEqual(inspectRoute(unchanged.cli,unchanged.host,plan,false,expected).deployments,[]);
 const duplicate=providerReadback(listed,{dpl_RefusedAuthor:refused(refusedAuthor)},
  {inventoryAfter:[...listed,{...oldStage,uid:'dpl_DuplicateStage'}]});
 assert.throws(()=>inspectRoute(duplicate.cli,duplicate.host,plan,false,expected),/PROVIDER_STAGE_INVENTORY_MISMATCH/);
 const absent=providerReadback(listed,{dpl_RefusedAuthor:refused(refusedAuthor)},{inventoryAfter:[listedIncumbent,refusedAuthor]});
 assert.throws(()=>inspectRoute(absent.cli,absent.host,plan,false,expected),/PROVIDER_STAGE_INVENTORY_MISMATCH/);
});

test('known pre-lease author refusals are checked by exact ID and the current-window inventory is refreshed',()=>{
 const plan=permit(),noTeam=preLeaseBlocked('dpl_NoTeam'),noAuthor={...preLeaseBlocked('dpl_NoAuthor'),target:null};
 const noAuthorWithoutListedTarget={...preLeaseBlocked('dpl_NoTarget'),target:undefined};
 const current={...preLeaseBlocked('dpl_Current'),created:Date.parse(plan.lease.startsAt)};
 const listed=[listedIncumbent,noTeam,noAuthor,noAuthorWithoutListedTarget];
 const gitRefusal=(row:ListedDeployment)=>({...refused(row),source:'git',target:null,seatBlock:{blockCode:'COMMIT_AUTHOR_REQUIRED'}});
 const fake=providerReadback(listed,{dpl_NoTeam:refused(noTeam),dpl_NoAuthor:gitRefusal(noAuthor),
  dpl_NoTarget:gitRefusal(noAuthorWithoutListedTarget)},{inventoryAfter:[...listed,current]});
 const observation=inspectRoute(fake.cli,fake.host,plan);
 assert.deepEqual(observation.deployments,[current]);
 assert.deepEqual(fake.calls.filter(call=>call.startsWith('/v13/')),
  ['/v13/deployments/dpl_Legacy','/v13/deployments/dpl_NoTeam','/v13/deployments/dpl_NoAuthor','/v13/deployments/dpl_NoTarget']);
 assert.equal(fake.calls.filter(call=>call==='/v6/deployments').length,2);
 assert.equal(fake.calls.filter(call=>call==='promotion-status').length,2);
 const state=mkdtempSync(join(tmpdir(),'smartkpi-refusal-'));
 try{
  assert.throws(()=>ensureExclusiveInventory(observation,state,plan),/OTHER_DEPLOYMENT_IN_ACTIVE_WINDOW/);
 }finally{rmdirSync(state);}
});

test('historical refusal fails closed when a provider identity, denial, queue, build or assignment observation differs',()=>{
 const plan=permit(),row=preLeaseBlocked('dpl_Refused'),valid=refused(row);
 const variants:Record<string,unknown>={
  'wrong detail ID':{...valid,id:'dpl_Other'},
  'wrong detail project':{...valid,projectId:'prj_Other'},
  'different provider creation time':{...valid,createdAt:preLeaseAt+1},
  'missing provider creation time':{...valid,createdAt:undefined},
  'non-Production detail':{...valid,target:'preview'},
  'progressing detail':{...valid,readyState:'QUEUED'},
  'conflicting detail states':{...valid,state:'READY'},
  'deny code outside allowlist':{...valid,seatBlock:{blockCode:'BUILD_DISABLED',isVerified:false}},
  'verified author':{...valid,seatBlock:{...valid.seatBlock,isVerified:true}},
  'unknown author verification':{...valid,seatBlock:{...valid.seatBlock,isVerified:null}},
  'missing verification on CLI':{...valid,seatBlock:{blockCode:'COMMIT_AUTHOR_REQUIRED'}},
  'missing verification on team access denial':{...valid,source:'git',seatBlock:{blockCode:'TEAM_ACCESS_REQUIRED'}},
  'may build':{...valid,alwaysRefuseToBuild:false},
  'build skip unknown':{...valid,buildSkipped:undefined},
  'in concurrent queue':{...valid,isInConcurrentBuildsQueue:true},
  'system queue unknown':{...valid,isInSystemBuildsQueue:undefined},
  'alias assigned':{...valid,aliasAssigned:true},
  'alias assignment unknown':{...valid,aliasAssigned:undefined},
  'build exists':{...valid,builds:[{}]},
  'missing build records':{...valid,builds:undefined},
 };
 for(const [name,detail] of Object.entries(variants)){
  const fake=providerReadback([listedIncumbent,row],{dpl_Refused:detail});
  assert.throws(()=>inspectRoute(fake.cli,fake.host,plan),/PREEXISTING_PROVIDER_WORK_UNRESOLVED/,name);
 }
 const gitRow={...row,target:null};
 const gitRefusal={...valid,source:'git',target:null,seatBlock:{blockCode:'COMMIT_AUTHOR_REQUIRED'}};
 for(const detail of [
  {...gitRefusal,target:'production'},
  {...gitRefusal,seatBlock:{blockCode:'TEAM_ACCESS_REQUIRED'}},
  {...gitRefusal,seatBlock:{blockCode:'COMMIT_AUTHOR_REQUIRED',isVerified:null}},
  {...gitRefusal,seatBlock:{blockCode:'COMMIT_AUTHOR_REQUIRED',isVerified:true}},
 ]){
  const fake=providerReadback([listedIncumbent,gitRow],{dpl_Refused:detail});
  assert.throws(()=>inspectRoute(fake.cli,fake.host,plan),/PREEXISTING_PROVIDER_WORK_UNRESOLVED/);
 }
 const queued={...row,readyState:'QUEUED'};
 const fake=providerReadback([listedIncumbent,queued],{});
 assert.throws(()=>inspectRoute(fake.cli,fake.host,plan),/PREEXISTING_PROVIDER_WORK_UNRESOLVED/);
 assert(!fake.calls.includes('/v13/deployments/dpl_Refused'));
});

test('a new unresolved historical row or changed routing during refusal checks still blocks the operation',()=>{
 const plan=permit(),row=preLeaseBlocked('dpl_Refusal'),listed=[listedIncumbent,row],details={dpl_Refusal:refused(row)};
 const cases=[
  {options:{aliases:[incumbentId,'dpl_NewCanonical']},failure:/CANONICAL_ALIAS_CHANGED_DURING_REFUSAL_CHECK/},
  {options:{promotions:[idlePromotion,'Promotion is still running.']},failure:/PENDING_OR_UNKNOWN_PROMOTION/},
  {options:{productionTargets:[incumbentId,'dpl_Refusal']},failure:/PROJECT_CHANGED_DURING_REFUSAL_CHECK/},
  {options:{productionTargets:[incumbentId,'dpl_DifferentProductionTarget']},failure:/PROJECT_CHANGED_DURING_REFUSAL_CHECK/},
  {options:{inventoryAfter:[listedIncumbent,{...row,target:null}]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
  {options:{inventoryAfter:[listedIncumbent]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
  {options:{inventoryAfter:[listedIncumbent,{...row,readyState:'READY'}]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
  {options:{inventoryAfter:[listedIncumbent,{...row,readyState:'ERROR'}]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
  {options:{inventoryAfter:[listedIncumbent,{...row,created:Date.parse(plan.lease.startsAt)}]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
  {options:{inventoryAfter:[...listed,preLeaseBlocked('dpl_NewHistorical')]},failure:/PREEXISTING_PROVIDER_WORK_UNRESOLVED/},
 ];
 for(const {options,failure} of cases){
  const fake=providerReadback(listed,details,options);
  assert.throws(()=>inspectRoute(fake.cli,fake.host,plan),failure);
 }
});

test('write ahead of dispatch, retain an unknown result, and never dispatch again for the same intent',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-production-host-test-'));
 const path=join(dir,'intent.json');
 try{
  let calls=0;
  const create=()=>writeFileSync(path,JSON.stringify({status:'REQUESTED'}),{flag:'wx',flush:true});
  const timeout=()=>{
   calls++;
   assert(existsSync(path));
   throw new Error('simulated remote timeout');
  };
  assert.equal(dispatchRecorded(create,timeout),false);
  assert.equal(JSON.parse(readFileSync(path,'utf8')).status,'REQUESTED');
  assert.throws(()=>dispatchRecorded(create,timeout),{code:'EEXIST'});
  assert.equal(calls,1);
 }finally{rmSync(path,{force:true});rmdirSync(dir);}
});

test('lock recovery only accepts the actual terminated worker on the intended host and operation',()=>{
 const lock={schema:'smartkpi.production-host-lock.v1',hostname:'release-host',process:333,releaseId:'abcde123',
  operation:'promote',startedAt:date(-1),nonce:'a'.repeat(32)};
 const raw=Buffer.from(JSON.stringify(lock));
 const scope={releaseId:lock.releaseId,lockedOperation:'promote'};
 const processState=(code:string)=>()=>{throw Object.assign(new Error(code),{code});};
 assert.equal(verifyDeadLock(raw,scope,lock.hostname,processState('ESRCH')).process,333);
 assert.throws(()=>verifyDeadLock(raw,scope,'other-host',processState('ESRCH')),/DEAD_LOCK_SCOPE_INVALID/);
 assert.throws(()=>verifyDeadLock(raw,{...scope,lockedOperation:'rollback'},lock.hostname,processState('ESRCH')),/DEAD_LOCK_SCOPE_INVALID/);
 assert.throws(()=>verifyDeadLock(raw,scope,lock.hostname,processState('EPERM')),/OWNER_STATE_UNKNOWN/);
 assert.throws(()=>verifyDeadLock(raw,scope,lock.hostname,()=>true),/STILL_ALIVE/);
});

test('the official release gate requires successful hosted and trusted rows specific to stage, route and final verification',()=>{
 const result={schema:'smartkpi.release-verification.v4',mode:'stage-preflight',stageEvidenceReady:true,readyToPromote:false,releaseReady:false,
  provenance:{gitCommitSha:primary,pass:true},trustedEvidence:{pass:true},hostedCi:{pass:true},evidenceMatrix:{pass:true}};
 assert(verdict(result,primary,'stage-preflight'));
 assert(!verdict(result,primary,'preflight'));
 assert(!verdict(result,fallback,'stage-preflight'));
 assert(!verdict({...result,hostedCi:{pass:false}},primary,'stage-preflight'));
 assert(verdict({...result,mode:'preflight',readyToPromote:true},primary,'preflight'));
 assert(verdict({...result,mode:'enforce',releaseReady:true},primary,'enforce'));
});
