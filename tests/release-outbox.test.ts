import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {archiveWindow,windowArchivePath} from '../server/production-window.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {fixture} from './fixtures.ts';
import {sha256,type Authority,type Provider} from '../server/production-host.ts';
import {releaseCenterView} from '../src/domain/release-center.ts';
import {releaseMetadata} from '../src/lib/release.ts';
import {checkReleaseIssues,releaseSelection} from '../server/release-issue-gate.ts';
import {applyIssueCommand} from '../src/domain/issues.ts';
import {deliverRelease,verifiedDelivery,type DeliveryProof} from '../server/release-outbox.ts';

const key=generateKeyPairSync('ed25519');
const authority:Authority={keyId:'fixture',publicKeyPem:key.publicKey.export({type:'spki',format:'pem'}).toString(),operations:['promote','rollback']};
const now=Date.parse('2026-12-19T08:22:00.000Z'),at=(offset:number)=>new Date(now+offset*60000).toISOString();
const provider:Provider={project:'prj_Demo',projectName:'fixture',domain:'example.invalid',team:'qa',teamId:'team_Demo',region:'sin1',databasePooler:'fixture',databaseProject:'fixture',scopeSha256:sha256('fixture')};
const pair={primary:'a'.repeat(40),fallback:'b'.repeat(40)},releaseId='abc12345';
const staged={primary:{candidate:pair.primary,deployment:'dpl_Primary'},fallback:{candidate:pair.fallback,deployment:'dpl_Fallback'}};
const lease={startsAt:at(-20),expiresAt:at(9),reference:'test',operator:'qa'};
const scope={provider,pair,releaseId,lease,releaseCenter:{version:releaseMetadata.version,issueIds:[],actorId:'pm'}};
const ref={file:'fixture',sha256:'1'.repeat(64)};
function proof(rollback=false):DeliveryProof{
 const target=rollback?staged.fallback:staged.primary;
 return {
  journal:{releaseId,operation:rollback?'rollback':'promote',requestedAt:at(-15),project:provider.project,pair,predecessor:staged.fallback,
    releaseCenterSha256:releaseSelection(scope,releaseMetadata.version).digest,status:rollback?'ROLLBACK_VERIFIED':'PRODUCTION_VERIFIED',permitSha256:'c'.repeat(64),deployment:target.deployment},
  window:{releaseId,project:provider.project,pair,action:'restore',status:'RESTORED',leaseReference:lease.reference,
    initial:staged.fallback,target,requestedAt:at(-14),observedAt:at(-13)},
  report:{schema:'smartkpi.release-verification.v4',mode:rollback?'preflight':'enforce',readyToPromote:rollback,releaseReady:!rollback,
   provenance:{gitCommitSha:pair.primary,pass:true},hostedCi:{pass:true},trustedEvidence:{pass:true},evidenceMatrix:{pass:true}},
  exitCode:0,observation:{from:at(-12),through:at(-1),served:target,health:200,ready:200,anonymous:401,writerEpoch:16}
 };
}
const recoveryPair={primary:{...staged.primary,deployment:'dpl_Rechecked'},fallback:{...staged.fallback,deployment:'dpl_Restored'}};
function permit(p:DeliveryProof){
 const payload=JSON.stringify({schema:'smartkpi.production-host-permit.v1',operation:p.journal.operation,releaseId:p.journal.releaseId,
  provider,pair,predecessor:p.journal.predecessor,lease,staged:p.previous?recoveryPair:staged,verification:{candidateRepo:'fixture',manifest:ref,bundle:ref,hostedCi:ref},
  databaseWitness:ref,releaseCenter:{version:releaseMetadata.version,issueIds:[],actorId:'pm',proofSha256:sha256(JSON.stringify(p))}});
 return {payload,keyId:authority.keyId,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64')};
}
const check=(p:DeliveryProof)=>verifiedDelivery(permit(p),provider,[authority],p,now);
test('host delivery rejects wrong build, incomplete restore, weak observation, forged authority and expired lease',()=>{
 const ok=proof();
 assert.equal(check(ok).event.kind,'PRODUCTION_VERIFIED');
 assert.equal(check(proof(true)).event.kind,'ROLLED_BACK');
 assert.throws(()=>verifiedDelivery(permit(ok),provider,[],ok,now));
 assert.throws(()=>verifiedDelivery(permit(ok),provider,[authority],ok,now+600000));
 assert.throws(()=>verifiedDelivery(permit(ok),provider,[authority],proof(true),now));
 for(const p of [{...ok,exitCode:1},{...ok,window:{...ok.window,status:'OPEN' as const}},
  {...ok,observation:{...ok.observation,from:at(-5)}},{...ok,observation:{...ok.observation,served:staged.fallback}},
  {...ok,report:{...ok.report,releaseReady:false}}])assert.throws(()=>check(p));
});
test('outbox survives a held writer, retries atomically, and does not double publish',async()=>{
 const p=proof(),event=check(p),directory=mkdtempSync(join(tmpdir(),'issue-outbox-'));
 let admitted=false;
 const store=Object.assign(new MemoryStore(fixture()),{cutover:{
  reserve:async()=>admitted?'reserved' as const:'held' as const,reject:async()=>{},missingOutcomeHeld:async()=>true
 },withWriter:<T>(work:()=>Promise<T>)=>work()});
 const repo=new Repository(store);
 await assert.rejects(deliverRelease(repo,directory,event,()=>now));
 assert.equal(readdirSync(directory).length,1);
 admitted=true;
 assert.equal(await deliverRelease(repo,directory,event,()=>now),'APPLIED');
 assert.equal(await deliverRelease(repo,directory,event,()=>now),'REPLAY');
 const state=await repo.read();
 assert.equal(state.activity.length,1);
 assert.equal(releaseCenterView(state,state.members[0]).releases[0].status,'PRODUCTION_VERIFIED');
 assert.equal(readdirSync(directory).length,2);
});

test('release selection must match both staged slots and a fresh critical issue read',async()=>{
 const version=releaseMetadata.version,state=fixture();
 const active={...scope,lease:{...lease,expiresAt:new Date(Date.now()+60000).toISOString()}};
 const run=(prior:string[])=>checkReleaseIssues(active,version,prior,async()=>state);
 const digest=await run([]);
 assert.equal(await run([digest,digest]),digest);
 await assert.rejects(run([digest,'changed']),/SELECTION_CHANGED/);
 applyIssueCommand(state,state.members[1],{type:'issue.create',title:'Regression',issueType:'BUG',description:'Fixture',severity:'CRITICAL'},at(-15),{version});
 await assert.rejects(run([digest,digest]),/CRITICAL_ISSUE/);
 await assert.rejects(checkReleaseIssues({...active,pair:{...pair,primary:'b'.repeat(40)}},version,[digest],async()=>state),/SELECTION_CHANGED/);
});

test('unknown admission never changes the request key and proven rejection unlocks a new attempt',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'issue-retry-')),event=check(proof());
 const keys:string[]=[];
 let rejected=false;
 const store=Object.assign(new MemoryStore(fixture()),{cutover:{
  reserve:async({requestId}:{requestId:string})=>{keys.push(requestId);return requestId.endsWith('_0')?'held' as const:'reserved' as const;},
  recoverRejected:async()=>rejected?{status:'rejected' as const}:null,missingOutcomeHeld:async()=>true
 },withWriter:<T>(work:()=>Promise<T>)=>work()});
 const repo=new Repository(store);
 const run=()=>deliverRelease(repo,directory,event,()=>now);
 await assert.rejects(run(),/HELD/);
 await assert.rejects(run(),/HELD/);
 assert.equal(new Set(keys).size,1);
 rejected=true;
 assert.equal(await run(),'APPLIED');
 assert.equal(await run(),'REPLAY');
 assert.equal(new Set(keys).size,2);
 assert.equal((await repo.read()).activity.length,1);
});

test('a verified rollback repairs a missed promotion atomically with both proofs',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'issue-recovery-')),original=proof();
 original.window.observedAt=at(-30);
 original.window.requestedAt=at(-31);
 original.journal.requestedAt=at(-32);
 original.observation={...original.observation,from:at(-29),through:at(-18),writerEpoch:15};
 const rollback={...proof(true),previous:{signed:permit(original),proof:original}};
 assert.throws(()=>check(rollback));
 rollback.window.initial=staged.primary;
 rollback.journal.predecessor=staged.primary;
 rollback.window.target=rollback.observation.served=recoveryPair.fallback;
 rollback.journal.deployment=recoveryPair.fallback.deployment;
 archiveWindow(directory,original.window);
 assert.throws(()=>archiveWindow(directory,rollback.window),/ARCHIVE_CONFLICT/);
 rollback.window.releaseId=rollback.journal.releaseId='def45678';
 archiveWindow(directory,rollback.window);
 const archived=JSON.parse(readFileSync(windowArchivePath(directory,original.journal.releaseId),'utf8'));
 assert.deepEqual(archived,original.window);
 const event=check(rollback);
 assert.throws(()=>check({...rollback,previous:{...rollback.previous,proof:proof(true)}}));
 const store=Object.assign(new MemoryStore(fixture()),{cutover:{
  reserve:async()=>'reserved' as const,missingOutcomeHeld:async()=>true
 },withWriter:<T>(work:()=>Promise<T>)=>work()});
 const repo=new Repository(store);
 assert.equal(await deliverRelease(repo,directory,event,()=>now),'APPLIED');
 assert.equal(await deliverRelease(repo,directory,event,()=>now),'REPLAY');
 const state=await repo.read();
 assert.equal(state.activity.length,1);
 assert.equal(releaseCenterView(state,state.members[0]).releases[0].status,'ROLLED_BACK');
 assert.equal(readdirSync(directory).length,6);
});

test('a fallback before first restore records no verified promotion or lost fixes',async()=>{
 const event=check(proof(true));
 assert.equal(event.unpublished,true);
 const store=Object.assign(new MemoryStore(fixture()),{cutover:{
  reserve:async()=>'reserved' as const,missingOutcomeHeld:async()=>true
 },withWriter:<T>(work:()=>Promise<T>)=>work()});
 const repo=new Repository(store);
 assert.equal(await deliverRelease(repo,mkdtempSync(join(tmpdir(),'issue-early-')),event,()=>now),'APPLIED');
 const state=await repo.read(),entry=releaseCenterView(state,state.members[0]).releases[0];
 assert.equal(entry.status,'ROLLED_BACK');
 assert.deepEqual([entry.fixed,entry.lost],[[],[]]);
});
