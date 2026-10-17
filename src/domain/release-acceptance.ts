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
const signedTimestamp=(value:unknown)=>{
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
 pmUatRequired:true,
 dependencyRemediationRequired:true,
 productionAliasEvidenceRequired:true,
} as const;
