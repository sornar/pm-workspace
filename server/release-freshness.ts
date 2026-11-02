import {MANDATORY_RELEASE_EVIDENCE,signedTimestamp} from '../src/domain/release-acceptance.ts';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=512
 &&value===value.trim()&&!/[\r\n\0]/.test(value);
const seconds=(value:unknown,zero=false):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&(zero?value>=0:value>0);
const exactKeys=(value:Record<string,unknown>,expected:readonly string[])=>{
 const keys=Object.keys(value);return keys.length===expected.length&&expected.every(key=>Object.hasOwn(value,key));
};
const localChecks=MANDATORY_RELEASE_EVIDENCE.filter(row=>row.stage==='LOCAL'&&!['PROVENANCE','LINT'].includes(row.check)).map(row=>row.check);
export const PRODUCTION_OBSERVATION_CHECKS=Object.freeze(['ALIAS','LIVE_SOURCE','BUILD_ROOT','DB_COMPATIBILITY','ROLLBACK_SMOKE'] as const);

export interface ReleaseTarget {
 readonly environment:string;readonly projectId:string;readonly alias:string;readonly buildRoot:string;readonly action:string;
}
export interface FreshnessPolicy {
 readonly schema:'smartkpi.release-freshness-policy.v1';
 readonly clockSkewSeconds:number;readonly uatMaxAgeSeconds:number;readonly approvalMaxAgeSeconds:number;readonly lintMaxAgeSeconds:number;
 readonly uatEnvironment:string;readonly localCheckMaxAgeSeconds:Readonly<Record<string,number>>;
 readonly g5CheckMaxAgeSeconds:Readonly<Record<string,number>>;readonly target:Readonly<ReleaseTarget>;readonly rollbackMethod:string;
}

/** A protected host must provide every limit and exact target; there are no production defaults. */
export function parseFreshnessPolicy(value:unknown):FreshnessPolicy|null {
 if(!record(value)||!exactKeys(value,['schema','clockSkewSeconds','uatMaxAgeSeconds','approvalMaxAgeSeconds','lintMaxAgeSeconds',
  'uatEnvironment','localCheckMaxAgeSeconds','g5CheckMaxAgeSeconds','target','rollbackMethod'])
  ||value.schema!=='smartkpi.release-freshness-policy.v1'||!seconds(value.clockSkewSeconds,true)
  ||!seconds(value.uatMaxAgeSeconds)||!seconds(value.approvalMaxAgeSeconds)||!seconds(value.lintMaxAgeSeconds)
  ||!text(value.uatEnvironment)||!text(value.rollbackMethod))return null;
 const local=value.localCheckMaxAgeSeconds,g5=value.g5CheckMaxAgeSeconds,target=value.target;
 if(!record(local)||!exactKeys(local,localChecks)||localChecks.some(check=>!seconds(local[check]))
  ||!record(g5)||!exactKeys(g5,PRODUCTION_OBSERVATION_CHECKS)||PRODUCTION_OBSERVATION_CHECKS.some(check=>!seconds(g5[check]))
  ||!record(target)||!exactKeys(target,['environment','projectId','alias','buildRoot','action'])
  ||!text(target.environment)||!text(target.projectId)||!text(target.alias)||!text(target.buildRoot)||!text(target.action))return null;
 return Object.freeze({schema:'smartkpi.release-freshness-policy.v1',clockSkewSeconds:value.clockSkewSeconds,
  uatMaxAgeSeconds:value.uatMaxAgeSeconds,approvalMaxAgeSeconds:value.approvalMaxAgeSeconds,lintMaxAgeSeconds:value.lintMaxAgeSeconds,
  uatEnvironment:value.uatEnvironment,localCheckMaxAgeSeconds:Object.freeze(Object.fromEntries(localChecks.map(key=>[key,local[key] as number]))),
  g5CheckMaxAgeSeconds:Object.freeze(Object.fromEntries(PRODUCTION_OBSERVATION_CHECKS.map(key=>[key,g5[key] as number]))),
  target:Object.freeze({environment:target.environment,projectId:target.projectId,alias:target.alias,buildRoot:target.buildRoot,action:target.action}),
  rollbackMethod:value.rollbackMethod});
}

/** Ages use signed observation time, not the time a receipt was reissued. */
export function checkEvidenceTime(observedAt:unknown,issuedAt:unknown,nowMs:number,maxAgeSeconds:number,skewSeconds:number):string|null {
 if(!signedTimestamp(observedAt)||!signedTimestamp(issuedAt)||!Number.isSafeInteger(nowMs)
  ||!seconds(maxAgeSeconds)||!seconds(skewSeconds,true))return 'EVIDENCE_TIME_INVALID';
 const observed=BigInt(Date.parse(observedAt as string)),issued=BigInt(Date.parse(issuedAt as string)),now=BigInt(nowMs);
 const skew=BigInt(skewSeconds)*1000n,maxAge=BigInt(maxAgeSeconds)*1000n;
 if(observed>now+skew||issued>now+skew)return 'EVIDENCE_TIME_FUTURE';
 if(observed>issued+skew)return 'EVIDENCE_TIME_ORDER';
 if(now-observed>maxAge)return 'EVIDENCE_EXPIRED';
 return null;
}

export function checkClockWindow(startMs:number,endMs:number):boolean {
 return Number.isSafeInteger(startMs)&&Number.isSafeInteger(endMs)&&endMs>=startMs;
}
