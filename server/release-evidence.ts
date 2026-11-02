import {createHash,createPublicKey,verify} from 'node:crypto';
import {
 evaluateReleaseLintGate,evaluatePmUatGate,MANDATORY_RELEASE_EVIDENCE,REQUIRED_PM_UAT_DIMENSIONS,signedTimestamp,
 type ReleaseEvidenceRow,type ReleaseLintEvidence,type PmUatSignedEvidence,
} from '../src/domain/release-acceptance.ts';
import {checkClockWindow,checkEvidenceTime,parseFreshnessPolicy,type FreshnessPolicy,type ReleaseTarget} from './release-freshness.ts';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=2000;
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{40}$/i.test(value);
const key=(row:{stage:string;check:string})=>row.stage+'/'+row.check;
const required=new Set(MANDATORY_RELEASE_EVIDENCE.map(key));
const targetMatches=(value:unknown,expected:Readonly<ReleaseTarget>)=>record(value)
 &&Object.keys(value).length===5&&(['environment','projectId','alias','buildRoot','action'] as const)
  .every(field=>Object.hasOwn(value,field)&&value[field]===expected[field]);

/** Host policy is provisioned separately from the untrusted bundle. No enrollment or signing is performed here. */
export interface ReleaseTrustPolicy {
 schema:'smartkpi.release-trust.v1';candidateSha:string;accountablePmMemberId:string;freshness:FreshnessPolicy;
 authorities:Array<{keyId:string;memberId:string;publicKeyPem:string;checks:string[]}>;
}
export interface SignedReleaseEnvelope {keyId:string;payload:string;signature:string;}
export interface ReleaseEvidenceBundle {schema:'smartkpi.release-bundle.v1';receipts:SignedReleaseEnvelope[];}
export interface PendingExactApproval {
 status:'PENDING_REVOCATION';candidateSha:string;memberId:string;target:Readonly<ReleaseTarget>;signedAt:string;evidenceReference:string;
}
// Clock injection is for trusted callers/tests; the CLI always supplies its own host start time.
type ClockWindow={startMs:number;endMs?:number};
type CheckedTime={observedAt:unknown;issuedAt:unknown;maxAgeSeconds:number};

/** Only pinned signatures produce verified non-Production rows; G5 requires a fresh host observation. */
export function assembleTrustedReleaseEvidence(
 candidateSha:string,input:unknown,hostPolicy:unknown,clock?:ClockWindow,
):{pass:boolean;reasons:string[];rows:ReleaseEvidenceRow[];approval?:PendingExactApproval} {
 const reasons:string[]=[],rows:ReleaseEvidenceRow[]=[],times:CheckedTime[]=[];
 let approval:PendingExactApproval|undefined;
 const reject=(reason:string)=>({pass:false,reasons:[reason],rows:[]});
 if(!sha(candidateSha))return reject('EVIDENCE_CANDIDATE_NOT_FROZEN');
 if(!record(hostPolicy))return reject('TRUST_POLICY_MISSING');
 if(hostPolicy.schema!=='smartkpi.release-trust.v1'||!sha(hostPolicy.candidateSha)
  ||hostPolicy.candidateSha.toLowerCase()!==candidateSha.toLowerCase()
  ||!text(hostPolicy.accountablePmMemberId)||!Array.isArray(hostPolicy.authorities)||!hostPolicy.authorities.length)
  return reject('TRUST_POLICY_INVALID');
 const authorities=new Map<string,{memberId:string;publicKey:ReturnType<typeof createPublicKey>;checks:Set<string>}>();
 const publicKeys=new Set<string>();
 try{
  for(const authority of hostPolicy.authorities){
   if(!record(authority)||!text(authority.keyId)||!text(authority.memberId)||!text(authority.publicKeyPem)
    ||!Array.isArray(authority.checks)||!authority.checks.length
    ||authority.checks.some(check=>typeof check!=='string'||!required.has(check))
    ||new Set(authority.checks).size!==authority.checks.length||authorities.has(authority.keyId))
    return reject('TRUST_AUTHORITY_INVALID');
   const publicKey=createPublicKey(authority.publicKeyPem);
   if(publicKey.asymmetricKeyType!=='ed25519')return reject('TRUST_KEY_ALGORITHM_UNSUPPORTED');
   const publicKeyIdentity=publicKey.export({type:'spki',format:'der'}).toString('base64');
   if(publicKeys.has(publicKeyIdentity))return reject('TRUST_KEY_DUPLICATE');
   publicKeys.add(publicKeyIdentity);
   authorities.set(authority.keyId,{memberId:authority.memberId,publicKey,checks:new Set(authority.checks as string[])});
  }
 }catch{return reject('TRUST_KEY_INVALID');}
 const freshness=parseFreshnessPolicy(hostPolicy.freshness);
 if(!freshness)return reject('TRUST_FRESHNESS_POLICY_INVALID');
 if(clock!==undefined&&(!clock||!Number.isSafeInteger(clock.startMs)||(clock.endMs!==undefined&&!checkClockWindow(clock.startMs,clock.endMs))))return reject('EVIDENCE_CLOCK_INVALID');
 const startMs=clock===undefined?Date.now():clock.startMs;
 if(!Number.isSafeInteger(startMs))return reject('EVIDENCE_CLOCK_INVALID');
 if(!record(input)||input.schema!=='smartkpi.release-bundle.v1'||!Array.isArray(input.receipts)
  ||!input.receipts.length||input.receipts.length>MANDATORY_RELEASE_EVIDENCE.length)
  return reject('EVIDENCE_BUNDLE_INVALID_OR_EMPTY');
 const seen=new Set<string>();
 const checkTime=(observedAt:unknown,issuedAt:unknown,maxAgeSeconds:number)=>{
  const reason=checkEvidenceTime(observedAt,issuedAt,startMs,maxAgeSeconds,freshness.clockSkewSeconds);
  if(reason)throw new Error(reason);times.push({observedAt,issuedAt,maxAgeSeconds});
 };
 for(const envelope of input.receipts){
  try{
   if(!record(envelope)||!text(envelope.keyId)||typeof envelope.payload!=='string'
    ||Buffer.byteLength(envelope.payload,'utf8')>256*1024||typeof envelope.signature!=='string')
    throw new Error('SIGNED_ENVELOPE_INVALID');
   const authority=authorities.get(envelope.keyId);
   if(!authority)throw new Error('SIGNER_NOT_TRUSTED');
   const signature=Buffer.from(envelope.signature,'base64');
   if(signature.length!==64||signature.toString('base64')!==envelope.signature
    ||!verify(null,Buffer.from(envelope.payload,'utf8'),authority.publicKey,signature))
    throw new Error('SIGNATURE_NOT_VERIFIED');
   const payload:unknown=JSON.parse(envelope.payload);
   if(!record(payload)||payload.schema!=='smartkpi.release-receipt.v2'||!sha(payload.candidateSha)
    ||payload.candidateSha.toLowerCase()!==candidateSha.toLowerCase()
    ||!signedTimestamp(payload.issuedAt)||!text(payload.evidenceReference))
    throw new Error('SIGNED_RECEIPT_INVALID');
   const receiptRef='receipt-sha256:'+createHash('sha256').update(envelope.payload).digest('hex');
   const add=(row:ReleaseEvidenceRow)=>{
    const id=key(row);
    if(!required.has(id)||!authority.checks.has(id))throw new Error('CHECK_NOT_AUTHORIZED');
    if(seen.has(id))throw new Error('DUPLICATE_EVIDENCE');
    seen.add(id);rows.push({...row,evidenceReference:receiptRef+'#'+id});
   };
   if(payload.kind==='lint'){
    if(!record(payload.lint))throw new Error('LINT_EVIDENCE_INVALID');
    checkTime(payload.observedAt,payload.issuedAt,freshness.lintMaxAgeSeconds);
    const decision=evaluateReleaseLintGate(payload.lint as unknown as ReleaseLintEvidence);
    add({stage:'LOCAL',check:'LINT',candidateSha,status:decision.pass?'PASS':'FAIL',verified:true});
    reasons.push(...decision.reasons.map(reason=>'LINT:'+reason));
   }else if(payload.kind==='pm-uat'){
    if(authority.memberId!==hostPolicy.accountablePmMemberId)throw new Error('PM_SIGNER_NOT_ACCOUNTABLE');
    if(!record(payload.uat)||payload.uat.environment!==freshness.uatEnvironment)throw new Error('UAT_ENVIRONMENT_MISMATCH');
    checkTime(payload.uat.signedAt,payload.issuedAt,freshness.uatMaxAgeSeconds);
    const evidence=payload.uat as unknown as PmUatSignedEvidence;
    const decision=evaluatePmUatGate(evidence,{
     frozenCandidateSha:candidateSha,accountablePmMemberIds:[authority.memberId],signedEvidenceVerified:true,
    });
    for(const check of REQUIRED_PM_UAT_DIMENSIONS)
     add({stage:'PM_UAT',check,candidateSha,status:decision.pass?'PASS':'FAIL',verified:true});
    reasons.push(...decision.reasons.map(reason=>'PM_UAT:'+reason));
   }else if(payload.kind==='approval'){
    const claim=payload.approval,id='PRODUCTION/EXACT_APPROVAL';
    if(!authority.checks.has(id))throw new Error('CHECK_NOT_AUTHORIZED');
    if(seen.has(id))throw new Error('DUPLICATE_EVIDENCE');
    if(!record(claim)||!sha(claim.candidateSha)||claim.candidateSha.toLowerCase()!==candidateSha.toLowerCase()
     ||claim.approverMemberId!==authority.memberId||claim.status!=='APPROVED'
     ||!targetMatches(claim.target,freshness.target)||!signedTimestamp(claim.signedAt))throw new Error('EXACT_APPROVAL_INVALID');
    checkTime(claim.signedAt,payload.issuedAt,freshness.approvalMaxAgeSeconds);
    seen.add(id);approval={status:'PENDING_REVOCATION',candidateSha,memberId:authority.memberId,
     target:freshness.target,signedAt:claim.signedAt as string,evidenceReference:receiptRef+'#'+id};
   }else if(payload.kind==='checks'){
    if(!Array.isArray(payload.checks)||!payload.checks.length||payload.checks.length>MANDATORY_RELEASE_EVIDENCE.length)
     throw new Error('OBSERVATIONS_INVALID');
    for(const row of payload.checks){
     if(!record(row)||typeof row.stage!=='string'||typeof row.check!=='string'
      ||!['PASS','FAIL'].includes(String(row.status))||!text(row.evidenceReference))
      throw new Error('OBSERVATION_INVALID');
     if(row.stage==='PRODUCTION'||row.stage==='PM_UAT'||row.stage==='HOSTED_CI'
      ||(row.stage==='LOCAL'&&['PROVENANCE','LINT'].includes(row.check)))
      throw new Error('SPECIAL_GATE_BYPASS_REJECTED');
     const id=key({stage:row.stage,check:row.check});
     if(row.stage!=='LOCAL'||!required.has(id)||!authority.checks.has(id))throw new Error('CHECK_NOT_AUTHORIZED');
     checkTime(row.observedAt,payload.issuedAt,freshness.localCheckMaxAgeSeconds[row.check]);
     add({stage:'LOCAL',check:row.check,candidateSha,status:row.status as 'PASS'|'FAIL',verified:true});
     if(row.status!=='PASS')reasons.push('OBSERVATION_NOT_PASS:'+id);
    }
   }else throw new Error('RECEIPT_KIND_UNSUPPORTED');
  }catch(error){
   // Emit stable codes only; never echo signed payloads, private references, PEM or signature bytes.
   const code=error instanceof Error?error.message:'SIGNED_RECEIPT_REJECTED';
   reasons.push(/^[A-Z][A-Z0-9_:]*$/.test(code)?code:'SIGNED_RECEIPT_REJECTED');
  }
 }
 const endMs=clock?.endMs===undefined?Date.now():clock.endMs;
 if(!checkClockWindow(startMs,endMs))reasons.push('EVIDENCE_CLOCK_INVALID');
 else for(const item of times){const reason=checkEvidenceTime(item.observedAt,item.issuedAt,endMs,item.maxAgeSeconds,freshness.clockSkewSeconds);if(reason)reasons.push(reason);}
 // Atomic trust assembly: one invalid/failed receipt cannot leave rows or an approval behind.
 return reasons.length?{pass:false,reasons,rows:[]}:{pass:true,reasons:[],rows,...(approval?{approval}:{})};
}
