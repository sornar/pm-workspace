import {checkClockWindow,checkEvidenceTime,parseFreshnessPolicy,PRODUCTION_OBSERVATION_CHECKS,type FreshnessPolicy} from './release-freshness.ts';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=2000
 &&value===value.trim()&&!/[\r\n\0]/.test(value);
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{40}$/i.test(value);
const keys=(value:Record<string,unknown>,expected:readonly string[])=>Object.keys(value).length===expected.length
 &&expected.every(name=>Object.hasOwn(value,name));
const identityFields=['candidateSha','environment','projectId','alias','buildRoot','deploymentId'] as const;

/** Pure contract check only: this cannot authenticate a source or mint verified evidence. */
export function validateProductionSnapshot(
 candidateSha:string,policy:FreshnessPolicy,snapshot:unknown,startMs:number,endMs:number,
):{pass:boolean;reasons:string[]} {
 const reject=(reason:string)=>({pass:false,reasons:[reason]});
 const freshness=parseFreshnessPolicy(policy);
 if(!freshness||!sha(candidateSha)||!record(snapshot)||!keys(snapshot,['initial','final','observations']))
  return reject('PRODUCTION_SNAPSHOT_INVALID');
 if(!checkClockWindow(startMs,endMs))return reject('PRODUCTION_CLOCK_INVALID');
 const identity=(value:unknown):value is Record<string,unknown>=>record(value)&&keys(value,identityFields)
  &&sha(value.candidateSha)&&value.candidateSha.toLowerCase()===candidateSha.toLowerCase()
  &&value.environment===freshness.target.environment&&value.projectId===freshness.target.projectId
  &&value.alias===freshness.target.alias&&value.buildRoot===freshness.target.buildRoot&&text(value.deploymentId);
 const sameIdentity=(a:Record<string,unknown>,b:Record<string,unknown>)=>identityFields.every(field=>
  field==='candidateSha'?(a[field] as string).toLowerCase()===(b[field] as string).toLowerCase():a[field]===b[field]);
 if(!identity(snapshot.initial)||!identity(snapshot.final)||!sameIdentity(snapshot.initial,snapshot.final))
  return reject('PRODUCTION_IDENTITY_MISMATCH');
 if(!Array.isArray(snapshot.observations)||snapshot.observations.length!==PRODUCTION_OBSERVATION_CHECKS.length)
  return reject('PRODUCTION_OBSERVATIONS_INVALID');
 const seen=new Set<string>();
 for(const row of snapshot.observations){
  if(!record(row)||typeof row.check!=='string'||!PRODUCTION_OBSERVATION_CHECKS.includes(row.check as typeof PRODUCTION_OBSERVATION_CHECKS[number])
   ||seen.has(row.check)||row.status!=='PASS'||!text(row.evidenceReference)
   ||!keys(row,row.check==='ROLLBACK_SMOKE'?['check','status','observedAt','identity','evidenceReference','method']:
    ['check','status','observedAt','identity','evidenceReference']))return reject('PRODUCTION_OBSERVATION_INVALID');
  if(!identity(row.identity)||!sameIdentity(snapshot.initial,row.identity))return reject('PRODUCTION_IDENTITY_MISMATCH');
  if(row.check==='ROLLBACK_SMOKE'&&row.method!==freshness.rollbackMethod)return reject('PRODUCTION_ROLLBACK_METHOD_MISMATCH');
  const maxAge=freshness.g5CheckMaxAgeSeconds[row.check];
  const atStart=checkEvidenceTime(row.observedAt,row.observedAt,startMs,maxAge,freshness.clockSkewSeconds);
  const atEnd=checkEvidenceTime(row.observedAt,row.observedAt,endMs,maxAge,freshness.clockSkewSeconds);
  if(atStart||atEnd)return reject(atStart||atEnd||'PRODUCTION_TIME_INVALID');
  seen.add(row.check);
 }
 return {pass:true,reasons:[]};
}

/** The protected production adapter is not provisioned in FRESH-01. */
export async function collectProductionObservation():Promise<{pass:false;reasons:string[]}> {
 return {pass:false,reasons:['PRODUCTION_OBSERVER_UNAVAILABLE']};
}
