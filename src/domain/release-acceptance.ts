export interface ReleaseLintEvidence {
 errors:number;
 warnings:number;
 baselineWarnings:number;
 changedWarnings:number;
 releaseCriticalWarnings:number;
}
export interface ReleaseLintDecision {pass:boolean;reasons:string[];}

function count(value:number,label:string):number {
 if(!Number.isSafeInteger(value)||value<0)throw new RangeError('Invalid lint '+label+' count evidence.');
 return value;
}

/** Q14: legacy warnings are backlog, not silently accepted growth. New/release-critical warnings remain blockers. */
export function evaluateReleaseLintGate(input:ReleaseLintEvidence):ReleaseLintDecision {
 const errors=count(input.errors,'error'),warnings=count(input.warnings,'warning'),
  baseline=count(input.baselineWarnings,'baseline warning'),changed=count(input.changedWarnings,'changed warning'),
  critical=count(input.releaseCriticalWarnings,'release-critical warning');
 const reasons:string[]=[];
 if(errors>0)reasons.push('LINT_ERRORS');
 if(changed>0)reasons.push('CHANGED_FILE_WARNINGS');
 if(critical>0)reasons.push('RELEASE_CRITICAL_WARNINGS');
 if(warnings>baseline)reasons.push('REPOSITORY_WARNING_REGRESSION');
 return {pass:reasons.length===0,reasons};
}

/** Q15/Q16: a pure gate over server-verified private PM sign-off evidence.
 * The caller must resolve accountable PM ownership, frozen candidate, and signed receipt
 * from authoritative sources. Browser-supplied booleans or identifiers are not authority.
 * This validator neither signs evidence nor records approval or promotes a deployment.
 */
export const REQUIRED_PM_UAT_DIMENSIONS=[
 'FULL_FUNCTIONAL','DESKTOP','MOBILE','TH','EN','REGRESSION','SECURITY',
] as const;
export type PmUatDimension=typeof REQUIRED_PM_UAT_DIMENSIONS[number];
export interface PmUatSignedEvidence {
 candidateSha:string;
 pmMemberId:string;
 signedAt:string;
 signedEvidenceReference:string;
 checks:Array<{dimension:PmUatDimension;result:'PASS'|'FAIL';evidenceReference:string}>;
}
export interface TrustedPmUatContext {
 frozenCandidateSha:string;
 accountablePmMemberIds:readonly string[];
 /** True only after the application verifies the immutable signed receipt itself. */
 signedEvidenceVerified:boolean;
}
const proof=(value:unknown)=>typeof value==='string'&&value.trim().length>0&&value.length<=2000;
const validSha=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{40}$/i.test(value);
export const signedTimestamp=(value:unknown)=>{
 if(typeof value!=='string')return false;
 const match=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
 if(!match)return false;
 const [,y,m,d,h,min,s,tz]=match;
 const year=Number(y),month=Number(m),day=Number(d);
 const leap=year%4===0&&(year%100!==0||year%400===0);
 const daysInMonth=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 const tzHour=tz==='Z'?0:Number(tz.slice(1,3)),tzMinute=tz==='Z'?0:Number(tz.slice(4,6));
 return year>=1&&month>=1&&month<=12&&day>=1&&day<=daysInMonth[month-1]
  &&Number(h)<=23&&Number(min)<=59&&Number(s)<=59
  &&tzHour<=23&&tzMinute<=59&&Number.isFinite(Date.parse(value));
};
export function evaluatePmUatGate(
 evidence:PmUatSignedEvidence|null,context:TrustedPmUatContext,
):ReleaseLintDecision {
 const reasons:string[]=[];
 if(!validSha(context?.frozenCandidateSha))reasons.push('CANDIDATE_NOT_FROZEN');
 if(!Array.isArray(context?.accountablePmMemberIds)||context.accountablePmMemberIds.length!==1
  ||!proof(context.accountablePmMemberIds[0]))reasons.push('ACCOUNTABLE_PM_NOT_UNIQUE');
 if(context?.signedEvidenceVerified!==true)reasons.push('SIGNED_UAT_NOT_VERIFIED');
 if(!evidence)return {pass:false,reasons:[...reasons,'PM_UAT_MISSING']};
 if(!validSha(evidence.candidateSha)||evidence.candidateSha.toLowerCase()!==context.frozenCandidateSha?.toLowerCase())
  reasons.push('UAT_CANDIDATE_MISMATCH');
 if(!proof(evidence.pmMemberId)||context.accountablePmMemberIds?.[0]!==evidence.pmMemberId)
  reasons.push('PM_SIGNER_MISMATCH');
 if(!signedTimestamp(evidence.signedAt))reasons.push('SIGNED_AT_INVALID');
 if(!proof(evidence.signedEvidenceReference))reasons.push('SIGNED_EVIDENCE_REFERENCE_MISSING');
 const checks=Array.isArray(evidence.checks)?evidence.checks:[];
 const valid=new Set<string>(REQUIRED_PM_UAT_DIMENSIONS);
 if(checks.length!==REQUIRED_PM_UAT_DIMENSIONS.length
  ||checks.some(check=>!check||!valid.has(check.dimension)))
  reasons.push('UAT_CHECKLIST_INVALID');
 for(const dimension of REQUIRED_PM_UAT_DIMENSIONS){
  const rows=checks.filter(check=>check?.dimension===dimension);
  if(rows.length!==1||rows[0].result!=='PASS'||!proof(rows[0].evidenceReference))
   reasons.push('UAT_'+dimension+'_NOT_ACCEPTED');
 }
 return {pass:reasons.length===0,reasons};
}

export const SMARTKPI_RELEASE_POLICY={
 cloudExecutionRequired:false,
 pmUatRequired:false,
 automatedAcceptanceRequired:true,
 dependencyRemediationRequired:true,
 productionAliasEvidenceRequired:true,
} as const;
/** REL-01: compare independently observed Git objects and raw selected-file hashes.
 * Git hashes identify committed objects; the 64-character aggregate is SHA-256 of selected raw file bytes.
 * A dirty snapshot is never called an immutable candidate. Historical receipts are not direct observations.
 */
export interface ReleaseProvenanceEvidence {
 candidateCommitSha:string;
 candidateTreeSha:string;
 selectedSourceSha256:string;
 actualCommitSha:string;
 actualTreeSha:string;
 actualSourceSha256:string;
 selectedExpected:number;
 selectedVerified:number;
 excludedExpected:number;
 excludedInTree:number;
 gitWorktreeDirty:boolean;
}
export function evaluateReleaseProvenance(input:ReleaseProvenanceEvidence):ReleaseLintDecision {
 const reasons:string[]=[];
 const gitSha=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{40}$/i.test(s);
 const sourceSha=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/i.test(s);
 if(!gitSha(input.candidateCommitSha)||!gitSha(input.actualCommitSha)
  ||input.candidateCommitSha.toLowerCase()!==input.actualCommitSha.toLowerCase())
  reasons.push('GIT_COMMIT_IDENTITY_MISMATCH');
 if(!gitSha(input.candidateTreeSha)||!gitSha(input.actualTreeSha)
  ||input.candidateTreeSha.toLowerCase()!==input.actualTreeSha.toLowerCase())
  reasons.push('GIT_TREE_IDENTITY_MISMATCH');
 if(!sourceSha(input.selectedSourceSha256)||!sourceSha(input.actualSourceSha256)
  ||input.selectedSourceSha256.toLowerCase()!==input.actualSourceSha256.toLowerCase())
  reasons.push('SELECTED_SOURCE_HASH_MISMATCH');
 if(!Number.isSafeInteger(input.selectedExpected)||input.selectedExpected<=0
  ||!Number.isSafeInteger(input.selectedVerified)||input.selectedVerified!==input.selectedExpected)
  reasons.push('SELECTED_FILE_COUNT_MISMATCH');
 if(!Number.isSafeInteger(input.excludedExpected)||input.excludedExpected<0
  ||!Number.isSafeInteger(input.excludedInTree)||input.excludedInTree!==0)
  reasons.push('EXCLUDED_FILES_PRESENT');
 if(input.gitWorktreeDirty!==false)reasons.push('GIT_CANDIDATE_WORKTREE_DIRTY');
 return {pass:reasons.length===0,reasons};
}

/** REL-02: exact-candidate, stage-separated evidence; only independently validated references are trusted. */
export type ReleaseEvidenceStage='LOCAL'|'HOSTED_CI'|'ACCEPTANCE'|'PM_UAT'|'PRODUCTION'|'RESOURCE';
export type ReleaseEvidenceStatus='PASS'|'FAIL'|'SKIPPED'|'NOT_RUN'|'UNVERIFIED';
export interface ReleaseEvidenceRow {
 stage:ReleaseEvidenceStage;
 check:string;
 candidateSha:string;
 status:ReleaseEvidenceStatus;
 /** Set only by the trusted server-side verifier after validating the receipt. */
 verified:boolean;
 evidenceReference?:string;
}

export type ReleaseGate='G1'|'G2'|'G3'|'G4'|'G5'|'G6';
type MandatoryCheck=Readonly<{gate:ReleaseGate;stage:ReleaseEvidenceStage;check:string}>;
const checks=(gate:ReleaseGate,stage:ReleaseEvidenceStage,names:readonly string[]):MandatoryCheck[]=>
 names.map(check=>Object.freeze({gate,stage,check}));

/** The host enforces every preflight check before a promotion. */
export const PREFLIGHT_RELEASE_EVIDENCE:readonly MandatoryCheck[]=Object.freeze([
 ...checks('G1','LOCAL',['G1_SCOPE']),
 ...checks('G1','ACCEPTANCE',['BUSINESS_WORKFLOWS']),
 ...checks('G2','LOCAL',['G2_MANUAL_PREVIEW_CONFIRM','UNIT','KPI','LINT','TYPECHECK','BUILD','POSTGRES','CSV_REPEAT','E2E']),
 ...checks('G3','LOCAL',['G3_UTF8_CSV','DEPENDENCIES']),
 ...checks('G3','ACCEPTANCE',['AUTHORIZATION_RLS','SECRETS_DATA_INTEGRITY']),
 ...checks('G4','ACCEPTANCE',['DESKTOP','MOBILE','TH','EN','ACCESSIBILITY','PERFORMANCE']),
 ...checks('G5','LOCAL',['PROVENANCE']),
 ...checks('G5','HOSTED_CI',['VERIFY']),
 ...checks('G5','PRODUCTION',['PROTECTED_PREVIEW','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE','EXACT_APPROVAL']),
 ...checks('G6','RESOURCE',['GITHUB_FREE_ACTIONS','VERCEL_HOBBY','SUPABASE_FREE','ARSA_API','ZERO_ADDITIONAL_COST']),
]);

// Build, database, fallback and exact approval observations join the matrix after Production staging.
const observedAfterStaging=new Set(['BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE','EXACT_APPROVAL']);
export const STAGE_PREFLIGHT_RELEASE_EVIDENCE:readonly MandatoryCheck[]=Object.freeze(
 PREFLIGHT_RELEASE_EVIDENCE.filter(row=>row.stage!=='PRODUCTION'||!observedAfterStaging.has(row.check)),
);

/** A completed release adds evidence from the canonical domain after promotion. */
export const MANDATORY_RELEASE_EVIDENCE:readonly MandatoryCheck[]=Object.freeze([
 ...PREFLIGHT_RELEASE_EVIDENCE,
 ...checks('G5','PRODUCTION',['ALIAS','LIVE_SOURCE','PRODUCTION_SMOKE']),
]);

export function evaluateReleaseEvidenceMatrix(
 candidateSha:string,
 provided:readonly ReleaseEvidenceRow[],
 required:readonly {stage:ReleaseEvidenceStage;check:string}[],
):{pass:boolean;reasons:string[];rows:ReleaseEvidenceRow[]} {
 const reasons:string[]=[],rows:ReleaseEvidenceRow[]=[],seen=new Set<string>();
 if(!Array.isArray(required)||required.length===0)return {pass:false,reasons:['MANDATORY_EVIDENCE_SET_EMPTY'],rows};
 if(!Array.isArray(provided))return {pass:false,reasons:['EVIDENCE_ROWS_INVALID'],rows};
 const sha=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{40}$/i.test(s);
 if(!sha(candidateSha))reasons.push('EVIDENCE_CANDIDATE_NOT_FROZEN');
 for(const requirement of required){
  const key=requirement.stage+'/'+requirement.check;
  if(seen.has(key)){reasons.push('DUPLICATE_REQUIRED_CHECK:'+key);continue;}
  seen.add(key);
  const matches=provided.filter(row=>row.stage===requirement.stage&&row.check===requirement.check);
  if(matches.length>1)reasons.push('DUPLICATE_EVIDENCE:'+key);
  if(!matches.length){rows.push({...requirement,candidateSha,status:'NOT_RUN',verified:false});reasons.push('MISSING_EVIDENCE:'+key);continue;}
  const row=matches[0];
  const trusted=matches.length===1&&sha(row.candidateSha)&&sha(candidateSha)
   &&row.candidateSha.toLowerCase()===candidateSha.toLowerCase()
   &&row.verified===true&&proof(row.evidenceReference);
  const status:ReleaseEvidenceStatus=row.status==='PASS'&&!trusted?'UNVERIFIED':row.status;
  rows.push({...row,status});
  if(status!=='PASS')reasons.push('EVIDENCE_NOT_PASS:'+key+':'+status);
 }
 for(const row of provided){if(!seen.has(row.stage+'/'+row.check))reasons.push('UNEXPECTED_EVIDENCE:'+row.stage+'/'+row.check);}
 return {pass:reasons.length===0,reasons,rows};
}
