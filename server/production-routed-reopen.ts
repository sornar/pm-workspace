import {createPublicKey} from 'node:crypto';
import {readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import {need, readPermit, sha256, utc, validateDatabaseWitness,
  type Authority, type EvidenceFile, type Journal, type Permit, type Provider} from './production-host.ts';
import {readNativePermit, type Cutoff, type NativePermit} from './production-native.ts';
import {verifyEditorReadback, type EditorHandoff, type EditorReadback} from './production-native-editor.ts';
import {readProtectedRecord} from './production-unapplied.ts';
import {readRoutedStageHistory, readStageResumePermit, stageResumeCheckpointPrefix, validateStageResumeDatabase} from './production-stage-resume.ts';
import {matchesWindow,sameDeployment, type WindowRecord} from './production-window.ts';
import {releaseSelection, type CenterScope} from './release-issue-gate.ts';

type Ref = EvidenceFile;
type Read = (ref:Ref)=>unknown;
type Pins = {
  windowSha256:string; routeSha256:string; from:string;
  resume:Ref; close:Ref; route:Ref; reopen:Ref;
  closedSha256:string; firstSha256:string; secondSha256:string;
};
export type ReopenPolicy = {
  releaseId:string; lease:Permit['lease']; approvalReference:string;
  history:Pins; authorities:Authority[]; permit:Ref;
};
type Scope = {routedReopen:{cutoff:Cutoff; approvalReference:string; historySha256:string; freshClose:Ref}};
type Envelope = {keyId:string; payload:string; signature:string};
type Reader = {signed:Envelope; handoff:EditorHandoff; row:EditorReadback};
type Phase = 'issue'|'reconcile'|'verify'|'restore'|'deliver';
const digest=/^[a-f0-9]{64}$/;
const time=Date.parse;
const center=(plan:object)=>(plan as {releaseCenter:CenterScope}).releaseCenter;
const problem='PRODUCTION_HOST_ROUTED_RECOVERY_MISMATCH';
const slots=['primary','fallback'] as const;
const operatorScopes=['assignment-window','native-reopen-primary','promote','recover-routed-primary'];
const der=(a:Authority)=>createPublicKey(a.publicKeyPem).export({type:'spki',format:'der'}).toString('base64');

export function requireRoutedAuthorities(authorities:Authority[],old:Authority[]){
  need(authorities.length===2 && new Set(authorities.map(a=>a.keyId)).size===2 &&
    new Set(authorities.map(der)).size===2 && authorities.some(a=>same([...a.operations].sort(),operatorScopes)) &&
    authorities.some(a=>same(a.operations,['native-sql-editor-observe'])) &&
    old.length>0 && old.every(key=>!authorities.some(k=>k.keyId===key.keyId || der(k)===der(key))),
  'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');
}

function checked(read:Read, ref:Ref) {
  need(ref && typeof ref.file==='string' && ref.file.length && digest.test(ref.sha256),problem);
  return read(ref) as Envelope;
}
function rowOf(signed:Envelope) {
  return (JSON.parse(signed.payload) as {readback:EditorReadback}).readback;
}
function drained(row:EditorReadback,through:string) {
  need(row.unresolvedAdmissions===0 && row.unresolvedDispatches===0 && row.lanes.every(l=>l.held===false) &&
    row.cohorts.length===3 && row.cohorts.every(c=>c.registered===3 && c.exact===3 && c.writers.length===3 &&
      c.writers.every(w=>w.eligible===true && utc(w.passwordExpiresAt) && time(w.passwordExpiresAt!)>=time(through))),
  'PRODUCTION_HOST_ROUTED_WRITER_NOT_READY');
}
function readPacket(directory:string,stem:string,suffix:string,files:Set<string>,pin?:string):Reader {
  const get=(name:string,hash?:string)=>{
    files.add(name);
    return readProtectedRecord(directory,name,hash);
  };
  const handoff=JSON.parse(get(stem+'-intent.json'+suffix)) as EditorHandoff;
  need(digest.test(handoff.challenge) && digest.test(handoff.sqlSha256) && digest.test(handoff.readbackSqlSha256),problem);
  const packet=stem+'-'+handoff.challenge.slice(0,24);
  get(packet+'.sql',handoff.sqlSha256);
  get(packet+'-readback.sql',handoff.readbackSqlSha256);
  const signed=JSON.parse(get(packet+'-signed-readback.json',pin)) as Envelope;
  return {signed,handoff,row:rowOf(signed)};
}

// Old keys are verification-only. The retained signed permits and readbacks
// establish what actually happened. No historical clock is used for new work.
export function checkRoutedHistory(directory:string,provider:Provider,policy:ReopenPolicy,
  authorities:Authority[],stageAuthorities:Authority[],read:Read,phase:Phase,at=Date.now()) {
  const {releaseId:id,history:h,authorities:old,lease}=policy;
  requireRoutedAuthorities(authorities,[...old,...stageAuthorities]);
  need(/^[a-f0-9]{8,32}$/.test(id) && /^sha256:[a-f0-9]{64}$/.test(policy.approvalReference) &&
    [h.windowSha256,h.routeSha256,h.closedSha256,h.firstSha256,h.secondSha256].every(s=>digest.test(s)) &&
    time(lease.expiresAt)-time(lease.startsAt)<=3600000,problem);
  const signed=checked(read,policy.permit);
  const auth=readNativePermit(signed,provider,authorities,at);
  const plan=auth.plan as NativePermit & Scope;
  const scope=plan.routedReopen;
  need(plan.releaseId===id && plan.operation==='native-reopen-primary' && same(plan.lease,lease) &&
    authorities.some(a=>a.keyId===signed.keyId && a.operations.includes('recover-routed-primary')) &&
    scope && scope.approvalReference===policy.approvalReference && scope.historySha256===sha256(JSON.stringify(h)),
  'PRODUCTION_HOST_ROUTED_APPROVAL_REQUIRED');

  const {plan:resume,permitSha256}=readStageResumePermit(checked(read,h.resume),provider,old,at,true);
  const close=checked(read,h.close),reopen=checked(read,h.reopen);
  const prior=readNativePermit(close,provider,old,at,true);
  const attempted=readNativePermit(reopen,provider,old,at,true);
  const route=readPermit(checked(read,h.route),provider,old,at,true);
  const base=prior.plan;
  need(resume.releaseId===id && !resume.afterNotApplied && resume.lease.startsAt===h.from &&
    resume.approvalReference!==policy.approvalReference &&
    time(resume.lease.expiresAt)<=time(lease.startsAt) && resume.lease.reference!==lease.reference &&
    base.operatorLogin==='postgres' && base.operation==='native-close-primary' && base.baseEpoch===resume.baseEpoch &&
    same(attempted.plan,{...base,operation:'native-reopen-primary'}) && !(base as NativePermit & Partial<Scope>).routedReopen &&
    same(plan,{...attempted.plan,lease,verification:plan.verification,writerValidThrough:plan.writerValidThrough,routedReopen:scope}) &&
    time(plan.writerValidThrough)>=time(base.writerValidThrough) && plan.verification.candidateRepo===resume.verification.candidateRepo &&
    plan.verification.manifest.sha256===resume.verification.manifest.sha256 &&
    plan.verification.hostedCi.sha256===resume.verification.hostedCi.sha256 && !center(resume).recovery &&
    [base,route.plan].every(p=>p.releaseId===id && same(p.lease,resume.lease) && same(p.provider,resume.provider) &&
      same(p.pair,resume.pair) && same(p.verification,resume.verification) && sameDeployment(p.predecessor,resume.predecessor) &&
      same(center(p),center(resume)) && slots.every(slot=>sameDeployment(p.staged![slot],resume.staged[slot]))) &&
    route.plan.operation==='promote' && same(route.plan.staged,resume.staged),problem);
  const terminal=phase==='deliver';
  const window=JSON.parse(readProtectedRecord(directory,terminal?id+'-recover-prior-window.json':'production-assignment-window.json',h.windowSha256)) as WindowRecord;
  const routeRecord=JSON.parse(readProtectedRecord(directory,id+'-promote.json')) as Journal;
  const original=readRoutedStageHistory(directory,resume,permitSha256,stageAuthorities,read,at,terminal?window:undefined);
  const selection=releaseSelection(resume,center(resume).version).digest;
  need(!window.cleanup && !window.routedReopen && !window.recoverySha256 && !window.retryOf && same(window.initial,resume.predecessor) &&
    same(window.target,resume.predecessor) && utc(window.requestedAt) && utc(window.observedAt) &&
    time(window.requestedAt)>=time(h.from) && time(window.observedAt!)>=time(window.requestedAt) &&
    routeRecord.status===(terminal||phase==='restore'?'PRODUCTION_VERIFIED':'ROUTE_VERIFIED') &&
    sha256(JSON.stringify({...routeRecord,status:'ROUTE_VERIFIED'}))===h.routeSha256 &&
    routeRecord.releaseId===id && routeRecord.operation==='promote' && routeRecord.project===provider.project &&
    !routeRecord.recoverySha256 && routeRecord.permitSha256===route.permitSha256 && routeRecord.releaseCenterSha256===selection &&
    same(routeRecord.pair,plan.pair) && routeRecord.databaseEpoch===base.baseEpoch &&
    same(routeRecord.predecessor,resume.predecessor) && routeRecord.deployment===resume.staged.primary.deployment &&
    routeRecord.leaseReference===resume.lease.reference && routeRecord.leaseExpiresAt===resume.lease.expiresAt &&
    utc(routeRecord.requestedAt) && utc(routeRecord.verifiedAt) && time(routeRecord.requestedAt)<=time(routeRecord.verifiedAt!) &&
    time(routeRecord.verifiedAt!)<time(resume.lease.expiresAt) &&
    slots.every(slot=>original[slot].journal.releaseCenterSha256===selection && same(center(original[slot].permit),center(resume)) &&
      plan.staged[slot].writers.every(w=>original[slot].writerOids[w.identitySha256]===w.oid &&
        original[slot].binding.writers.some(x=>x.store===w.store && x.identitySha256===w.identitySha256))),problem);
  const before=validateStageResumeDatabase(resume,read(resume.databaseWitness),original,time(window.requestedAt));
  need(before.cutoff==null,problem);

  const files=new Set<string>();
  if(terminal){
    const archive='production-assignment-window-'+id+'-resumed.json';
    const active=readProtectedRecord(directory,'production-assignment-window.json');
    const restored=JSON.parse(active) as WindowRecord;
    need(active===readProtectedRecord(directory,archive) && restored.action==='restore' && restored.status==='RESTORED' &&
      matchesWindow(restored,plan) && !restored.retryOf && same(restored.initial,window.initial) &&
      same(restored.target,resume.staged.primary) && same(restored.resumedFrom,window.resumedFrom) &&
      same(restored.routedReopen,{lease,windowSha256:h.windowSha256,permitSha256:policy.permit.sha256}) &&
      utc(restored.requestedAt) && utc(restored.observedAt) && time(restored.requestedAt)>=time(lease.startsAt) &&
      time(restored.observedAt!)>=time(restored.requestedAt) && time(restored.observedAt!)<=at,problem);
    files.add(archive);
  }
  const prefix=stageResumeCheckpointPrefix(resume);
  const step=(name:string,status:string)=>{
    const path=prefix+'-'+name+'.json';
    files.add(path);
    const row=JSON.parse(readProtectedRecord(directory,path));
    need(row.round===id && row.step===name && row.project===provider.project && row.status===status &&
      row.resumePermitSha256===permitSha256 && row.recoverySha256===undefined,problem);
    return row.nativeEvidence;
  };
  step('resume-window','OPEN');
  step('route-primary','ROUTE_VERIFIED');
  const receipt=step('close-primary','VERIFIED');
  const closed=readPacket(directory,id+'-native-close-primary','',files,h.closedSha256);
  const first=readPacket(directory,id+'-native-reopen-primary','.before-retry',files,h.firstSha256);
  const second=readPacket(directory,id+'-native-reopen-primary','',files,h.secondSha256);
  const proof=verifyEditorReadback(prior,closed.handoff,closed.signed,old,time(closed.row.observedAt));
  need(proof.status==='VERIFIED' && closed.handoff.permitKeyId===close.keyId &&
    time(closed.handoff.createdAt)>=time(window.observedAt!) && time(closed.row.observedAt)<=time(routeRecord.requestedAt) &&
    same(proof.witness.cutoff,scope.cutoff) && time(scope.cutoff.closedAt)<=time(closed.row.observedAt) &&
    new Set([closed,first,second].map(x=>x.handoff.challenge)).size===3 &&
    time(first.handoff.createdAt)>=time(routeRecord.verifiedAt!) && time(second.handoff.createdAt)>=time(first.row.observedAt) &&
    time(second.row.observedAt)<time(resume.lease.expiresAt),problem);
  drained(closed.row,plan.writerValidThrough);
  const witness=proof.witness;
  const witnessFile=id+'-native-close-primary-witness-'+time(witness.observedAt)+'-'+route.plan.databaseWitness.sha256.slice(0,16)+'.json';
  files.add(witnessFile);
  need(same(receipt,{witness:join(directory,witnessFile),sha256:route.plan.databaseWitness.sha256,
    phase:'closed',epoch:plan.baseEpoch,cutoff:scope.cutoff}) && receipt.witness===route.plan.databaseWitness.file &&
    same(JSON.parse(readProtectedRecord(directory,witnessFile,receipt.sha256)),witness) &&
    validateDatabaseWitness(route.plan,witness,{primary:original.primary.binding,fallback:original.fallback.binding},time(routeRecord.requestedAt))===base.baseEpoch,
  'PRODUCTION_HOST_ROUTED_CUTOFF_CHANGED');
  for(const packet of [first,second]){
    const result=verifyEditorReadback(attempted,packet.handoff,packet.signed,old,time(packet.row.observedAt));
    need(result.status==='NOT_APPLIED' && packet.handoff.permitKeyId===reopen.keyId &&
      same(packet.row.cutoff,scope.cutoff) && same(packet.row.cohorts,closed.row.cohorts),
    'PRODUCTION_HOST_ROUTED_NOT_APPLIED_REQUIRED');
    drained(packet.row,plan.writerValidThrough);
  }

  const stem=id+'-recover-native-reopen-primary';
  const names=readdirSync(directory);
  if(phase!=='issue'){
    readProtectedRecord(directory,id+'-recover-prior-window.json',h.windowSha256);
    const priorRoute=JSON.parse(readProtectedRecord(directory,id+'-recover-prior-route.json'));
    need(sha256(JSON.stringify(priorRoute))===h.routeSha256,problem);
    const intent=JSON.parse(readProtectedRecord(directory,stem+'-intent.json')) as EditorHandoff;
    const prefix=stem+'-'+intent.challenge.slice(0,24);
    const exact=new Set([id+'-recover-prior-window.json',id+'-recover-prior-route.json',stem+'-intent.json',
      prefix+'.sql',prefix+'-readback.sql',prefix+'-signed-readback.json']);
    need(names.filter(n=>n.toLowerCase().startsWith(id+'-recover-')).every(n=>exact.has(n)||
      (n.startsWith(stem) && /^-witness-\d+-[a-f0-9]{16}\.json$/.test(n.slice(stem.length)))),
    'PRODUCTION_HOST_ROUTED_COMPETING_INTENT');
  }
  const occupied=names.filter(n=>{
    const name=n.toLowerCase();
    return ['-native-','-pipeline-','-after-not-applied-','-rollback','-promote','-retire'].some(p=>name.startsWith(id+p)) ||
      name.startsWith('production-assignment-window-'+id+'-resumed');
  });
  files.add(id+'-promote.json');
  need(occupied.length===files.size && occupied.every(n=>files.has(n)) &&
    (phase!=='issue'||!names.some(n=>n.toLowerCase().startsWith(id+'-recover-'))),
  'PRODUCTION_HOST_ROUTED_COMPETING_INTENT');
  const fresh=checked(read,scope.freshClose),db=rowOf(fresh);
  const observer=authorities.find(a=>a.keyId===fresh.keyId && a.operations.includes('native-sql-editor-observe'));
  const previousOperator=old.find(a=>a.keyId===close.keyId);
  need(observer && previousOperator && observer.keyId!==signed.keyId && time(db.observedAt)>=time(lease.startsAt) &&
    time(db.observedAt)<=at && same(db,{...closed.row,observedAt:db.observedAt}),problem);
  const evidence=verifyEditorReadback(prior,closed.handoff,fresh,[previousOperator,observer],
    phase==='issue'?at:time(db.observedAt));
  need(evidence.status==='VERIFIED' && same(evidence.witness.cutoff,scope.cutoff),problem);
  return {auth:{...auth,recoveredCutoff:scope.cutoff},keyId:signed.keyId,stem,window,routeRecord,resume,plan,observedAt:db.observedAt};
}

type Verified=ReturnType<typeof checkRoutedHistory>;
export function preserveRoutedHistory(directory:string,ctx:Verified){
  const id=ctx.plan.releaseId;
  for(const [source,dest,record] of [
    ['production-assignment-window.json','window',ctx.window],
    [id+'-promote.json','route',ctx.routeRecord],
  ] as const){
    const bytes=readProtectedRecord(directory,source);
    need(same(JSON.parse(bytes),record),problem);
    writeFileSync(join(directory,id+'-recover-prior-'+dest+'.json'),bytes,{flag:'wx',flush:true,mode:0o600});
  }
}
export function checkRoutedSnapshot(ctx:Verified,live:{observedAt:string;canonical:Permit['predecessor'];healthy:boolean},at=Date.now()){
  const {plan,observedAt}=ctx;
  need(live.healthy && sameDeployment(live.canonical,plan.staged.primary) && utc(live.observedAt) &&
    time(live.observedAt)>=time(observedAt) && time(live.observedAt)<=at && at-time(observedAt)<=300000 &&
    at<time(plan.lease.expiresAt),'PRODUCTION_HOST_ROUTED_CURRENT_PRIMARY_REQUIRED');
}

// Reconcile only the one issued recovery packet. A fresh observation may
// update its timestamp, but cannot replace its cutoff or writer identities.
export function checkRoutedOpening(directory:string,ctx:Verified,authorities:Authority[],at=Date.now(),refresh?:Envelope){
  const packet=readPacket(directory,ctx.stem,'',new Set());
  const {auth,plan,keyId}=ctx;
  const {handoff,row,signed}=packet;
  need(handoff.permitKeyId===keyId && time(handoff.createdAt)>=time(ctx.observedAt) &&
    time(handoff.createdAt)-time(ctx.observedAt)<=300000 && time(row.observedAt)<=at &&
    time(row.observedAt)<time(plan.lease.expiresAt) && at<time(plan.lease.expiresAt),problem);
  const result=verifyEditorReadback(auth,handoff,signed,authorities,refresh?time(row.observedAt):at);
  need(result.status==='VERIFIED' && result.witness.phase==='open' && result.witness.epoch===plan.baseEpoch+1 &&
    result.witness.activeDeployment===plan.staged.primary.deployment && same(result.witness.cutoff,auth.recoveredCutoff),
  'PRODUCTION_HOST_ROUTED_OPENING_REQUIRED');
  drained(row,plan.writerValidThrough);
  if(!refresh)return result.witness;
  const latest=verifyEditorReadback(auth,handoff,refresh,authorities,at);
  const observed=rowOf(refresh);
  need(latest.status==='VERIFIED' && time(observed.observedAt)>time(row.observedAt) &&
    same(observed,{...row,observedAt:observed.observedAt}),problem);
  drained(observed,plan.writerValidThrough);
  return latest.witness;
}

export function requireRoutedFollowup(ctx:Verified,plan:Permit,delivery=false){
  const selection=delivery?{...center(ctx.plan),proofSha256:center(plan).proofSha256}:center(ctx.plan);
  need(plan.operation==='promote' && plan.releaseId===ctx.plan.releaseId && same(plan.lease,ctx.plan.lease) &&
    same(plan.provider,ctx.plan.provider) && same(plan.pair,ctx.plan.pair) && same(plan.staged,ctx.resume.staged) &&
    same(plan.predecessor,ctx.resume.predecessor) && (!delivery || digest.test(selection.proofSha256??'')) &&
    same(center(plan),selection) &&
    same(plan.verification,{...ctx.plan.verification,bundle:plan.verification.bundle}),problem);
}
