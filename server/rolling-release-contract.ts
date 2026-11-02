import {signedTimestamp} from '../src/domain/release-acceptance.ts';
import {checkClockWindow,checkEvidenceTime} from './release-freshness.ts';

/** These are synthetic contract inputs, not release-evidence registry rows. */
export const SYNTHETIC_ROLLOUT_CHECKS=Object.freeze([
 'BASE_SOURCE','CANARY_SOURCE','BASE_BUILD_ROOT','CANARY_BUILD_ROOT',
 'CROSS_VERSION_COMPATIBILITY','DB_COMPATIBILITY','ROLLBACK_SMOKE','LOCAL_GATES',
 'LINT','HOSTED_CI','PM_UAT','EXACT_APPROVAL','APPROVAL_REVOCATION',
] as const);

type RecordValue=Record<string,unknown>;
type Deployment={deploymentId:string;sourceSha:string;buildRoot:string};
type Scope={
 teamId:string;projectId:string;environment:string;alias:string;action:string;
 base:Deployment;canary:Deployment;rolloutId:string;stageIndex:number;
 targetBasisPoints:number;minCurrentBasisPoints:number;maxCurrentBasisPoints:number;substate:string;
};
type Context={scope:Scope;currentBasisPoints:number;startedAt:string;stageStartedAt:string};
type MetricPolicy={
 name:string;baseMinSamples:number;canaryMinSamples:number;baseMaxErrorBasisPoints:number;
 canaryMaxErrorBasisPoints:number;minWindowSeconds:number;maxWindowSeconds:number;maxAgeSeconds:number;
};
type Policy={
 scope:Scope;clockSkewSeconds:number;observationMaxAgeSeconds:number;maxRolloutAgeSeconds:number;
 maxVerificationSeconds:number;checkMaxAgeSeconds:Record<string,number>;metricPolicy:MetricPolicy;
};

const record=(value:unknown):value is RecordValue=>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const prototype=Object.getPrototypeOf(value);return prototype===Object.prototype||prototype===null;
};
const exact=(value:RecordValue,keys:readonly string[])=>{
 const own=Reflect.ownKeys(value);
 return own.length===keys.length&&keys.every(key=>{
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  return !!descriptor&&'value' in descriptor;
 });
};
const exactArray=(value:unknown,length:number):value is unknown[]=>Array.isArray(value)
 &&value.length===length&&Reflect.ownKeys(value).length===length+1
 &&Array.from({length},(_,index)=>Object.getOwnPropertyDescriptor(value,String(index)))
  .every(descriptor=>!!descriptor&&'value' in descriptor);
const text=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=512
 &&value===value.trim()&&Array.from(value).every(character=>{const code=character.charCodeAt(0);return code>31&&code!==127;});
const whole=(value:unknown,min=0,max=Number.MAX_SAFE_INTEGER):value is number=>typeof value==='number'
 &&Number.isSafeInteger(value)&&value>=min&&value<=max;
const bps=(value:unknown):value is number=>whole(value,0,10000);
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{40}$/i.test(value);
const timestamp=(value:unknown):value is string=>signedTimestamp(value);

function deployment(value:unknown):Deployment|null {
 if(!record(value)||!exact(value,['deploymentId','sourceSha','buildRoot'])
  ||!text(value.deploymentId)||!sha(value.sourceSha)||!text(value.buildRoot))return null;
 return {deploymentId:value.deploymentId,sourceSha:value.sourceSha.toLowerCase(),buildRoot:value.buildRoot};
}
function scope(value:unknown):Scope|null {
 if(!record(value)||!exact(value,['teamId','projectId','environment','alias','action','base','canary',
  'rolloutId','stageIndex','targetBasisPoints','minCurrentBasisPoints','maxCurrentBasisPoints','substate'])
  ||!text(value.teamId)||!text(value.projectId)||!text(value.environment)||!text(value.alias)||!text(value.action)
  ||!text(value.rolloutId)||!whole(value.stageIndex)||!bps(value.targetBasisPoints)
  ||!bps(value.minCurrentBasisPoints)||!bps(value.maxCurrentBasisPoints)
  ||value.minCurrentBasisPoints>value.maxCurrentBasisPoints||!text(value.substate))return null;
 const base=deployment(value.base),canary=deployment(value.canary);
 if(!base||!canary||base.deploymentId===canary.deploymentId)return null;
 return {teamId:value.teamId,projectId:value.projectId,environment:value.environment,alias:value.alias,action:value.action,
  base,canary,rolloutId:value.rolloutId,stageIndex:value.stageIndex,targetBasisPoints:value.targetBasisPoints,
  minCurrentBasisPoints:value.minCurrentBasisPoints,maxCurrentBasisPoints:value.maxCurrentBasisPoints,substate:value.substate};
}
function sameScope(a:Scope,b:Scope):boolean {
 return a.teamId===b.teamId&&a.projectId===b.projectId&&a.environment===b.environment&&a.alias===b.alias
  &&a.action===b.action&&a.rolloutId===b.rolloutId&&a.stageIndex===b.stageIndex&&a.substate===b.substate
  &&a.targetBasisPoints===b.targetBasisPoints&&a.minCurrentBasisPoints===b.minCurrentBasisPoints
  &&a.maxCurrentBasisPoints===b.maxCurrentBasisPoints
  &&(['base','canary'] as const).every(role=>a[role].deploymentId===b[role].deploymentId
   &&a[role].sourceSha===b[role].sourceSha&&a[role].buildRoot===b[role].buildRoot);
}
function context(value:unknown,expected:Scope):Context|null {
 if(!record(value)||!exact(value,['scope','currentBasisPoints','startedAt','stageStartedAt'])||!bps(value.currentBasisPoints)
  ||!timestamp(value.startedAt)||!timestamp(value.stageStartedAt)
  ||Date.parse(value.stageStartedAt)<Date.parse(value.startedAt))return null;
 const actual=scope(value.scope);
 if(!actual||!sameScope(actual,expected)||value.currentBasisPoints<actual.minCurrentBasisPoints
  ||value.currentBasisPoints>actual.maxCurrentBasisPoints)return null;
 return {scope:actual,currentBasisPoints:value.currentBasisPoints,startedAt:value.startedAt,stageStartedAt:value.stageStartedAt};
}
const sameContext=(a:Context,b:Context)=>sameScope(a.scope,b.scope)&&a.currentBasisPoints===b.currentBasisPoints
 &&Date.parse(a.startedAt)===Date.parse(b.startedAt)&&Date.parse(a.stageStartedAt)===Date.parse(b.stageStartedAt);

function metricPolicy(value:unknown):MetricPolicy|null {
 if(!record(value)||!exact(value,['name','baseMinSamples','canaryMinSamples','baseMaxErrorBasisPoints',
  'canaryMaxErrorBasisPoints','minWindowSeconds','maxWindowSeconds','maxAgeSeconds'])
  ||value.name!=='request-error-rate'||!whole(value.baseMinSamples,1)||!whole(value.canaryMinSamples,1)
  ||!bps(value.baseMaxErrorBasisPoints)||!bps(value.canaryMaxErrorBasisPoints)
  ||!whole(value.minWindowSeconds,1)||!whole(value.maxWindowSeconds,1)||!whole(value.maxAgeSeconds,1)
  ||value.minWindowSeconds>value.maxWindowSeconds)return null;
 return {name:value.name,baseMinSamples:value.baseMinSamples,canaryMinSamples:value.canaryMinSamples,
  baseMaxErrorBasisPoints:value.baseMaxErrorBasisPoints,canaryMaxErrorBasisPoints:value.canaryMaxErrorBasisPoints,
  minWindowSeconds:value.minWindowSeconds,maxWindowSeconds:value.maxWindowSeconds,maxAgeSeconds:value.maxAgeSeconds};
}
function policy(value:unknown):Policy|null {
 if(!record(value)||!exact(value,['schema','scope','clockSkewSeconds','observationMaxAgeSeconds',
  'maxRolloutAgeSeconds','maxVerificationSeconds','checkMaxAgeSeconds','metricPolicy'])
  ||value.schema!=='smartkpi.rollout-contract-policy.v1'||!whole(value.clockSkewSeconds)
  ||!whole(value.observationMaxAgeSeconds,1)||!whole(value.maxRolloutAgeSeconds,1)
  ||!whole(value.maxVerificationSeconds,1))return null;
 const target=scope(value.scope),metric=metricPolicy(value.metricPolicy),ages=value.checkMaxAgeSeconds;
 if(!target||!metric||!record(ages)||!exact(ages,SYNTHETIC_ROLLOUT_CHECKS)
  ||SYNTHETIC_ROLLOUT_CHECKS.some(name=>!whole(ages[name],1)))return null;
 return {scope:target,metricPolicy:metric,clockSkewSeconds:value.clockSkewSeconds,
  observationMaxAgeSeconds:value.observationMaxAgeSeconds,maxRolloutAgeSeconds:value.maxRolloutAgeSeconds,
  maxVerificationSeconds:value.maxVerificationSeconds,
  checkMaxAgeSeconds:Object.fromEntries(SYNTHETIC_ROLLOUT_CHECKS.map(name=>[name,ages[name] as number]))};
}
/** A fact observed during the window may be later than the start; all facts must be fresh at the end. */
function fresh(value:unknown,start:number,end:number,maxAge:number,skew:number):boolean {
 if(!timestamp(value))return false;
 const instant=Date.parse(value);
 if(instant<=start&&checkEvidenceTime(value,value,start,maxAge,skew))return false;
 return !checkEvidenceTime(value,value,end,maxAge,skew);
}
function observation(value:unknown,p:Policy,start:number,end:number):{context:Context;time:number}|null {
 if(!record(value)||!exact(value,['state','linearShift','context','observedAt'])
  ||value.state!=='ACTIVE'||value.linearShift!==false||!fresh(value.observedAt,start,end,p.observationMaxAgeSeconds,p.clockSkewSeconds))return null;
 const actual=context(value.context,p.scope);
 if(!actual||!timestamp(value.observedAt))return null;
 const time=Date.parse(value.observedAt),skew=BigInt(p.clockSkewSeconds)*1000n;
 if(BigInt(time)<BigInt(start)-skew||BigInt(time)>BigInt(end)+skew)return null;
 return {context:actual,time};
}
function checks(value:unknown,p:Policy,expected:Context,start:number,end:number):boolean {
 if(!exactArray(value,SYNTHETIC_ROLLOUT_CHECKS.length))return false;
 const seen=new Set<string>();
 for(const row of value){
  if(!record(row)||!exact(row,['check','status','observedAt','evidenceReference','context'])
   ||typeof row.check!=='string'||!SYNTHETIC_ROLLOUT_CHECKS.includes(row.check as typeof SYNTHETIC_ROLLOUT_CHECKS[number])
   ||seen.has(row.check)||row.status!=='PASS'||!text(row.evidenceReference)
   ||!fresh(row.observedAt,start,end,p.checkMaxAgeSeconds[row.check],p.clockSkewSeconds))return false;
  const actual=context(row.context,p.scope);if(!actual||!sameContext(actual,expected))return false;
  seen.add(row.check);
 }
 return seen.size===SYNTHETIC_ROLLOUT_CHECKS.length;
}
function metrics(value:unknown,p:Policy,expected:Context,start:number,end:number):boolean {
 if(!exactArray(value,2))return false;
 const seen=new Set<string>(),m=p.metricPolicy,skew=BigInt(p.clockSkewSeconds)*1000n;
 for(const row of value){
  if(!record(row)||!exact(row,['role','name','deploymentId','observedAt','windowStart','windowEnd',
   'sampleCount','errorCount','evidenceReference','context'])
   ||(row.role!=='base'&&row.role!=='canary')||seen.has(row.role)||row.name!==m.name
   ||row.deploymentId!==p.scope[row.role].deploymentId||!text(row.evidenceReference)
   ||!whole(row.sampleCount,1)||!whole(row.errorCount)||row.errorCount>row.sampleCount
   ||!timestamp(row.windowStart)||!timestamp(row.windowEnd)||!timestamp(row.observedAt)
   ||!fresh(row.observedAt,start,end,m.maxAgeSeconds,p.clockSkewSeconds))return false;
  const actual=context(row.context,p.scope);if(!actual||!sameContext(actual,expected))return false;
  const windowStart=BigInt(Date.parse(row.windowStart)),windowEnd=BigInt(Date.parse(row.windowEnd));
  const observed=BigInt(Date.parse(row.observedAt)),duration=windowEnd-windowStart;
  if(windowStart<BigInt(Date.parse(expected.stageStartedAt))||duration<BigInt(m.minWindowSeconds)*1000n
   ||duration>BigInt(m.maxWindowSeconds)*1000n||windowEnd>observed+skew||windowEnd>BigInt(end)+skew)return false;
  const minimum=row.role==='base'?m.baseMinSamples:m.canaryMinSamples;
  const maximum=row.role==='base'?m.baseMaxErrorBasisPoints:m.canaryMaxErrorBasisPoints;
  if(row.sampleCount<minimum||BigInt(row.errorCount)*10000n>BigInt(row.sampleCount)*BigInt(maximum))return false;
  seen.add(row.role);
 }
 return seen.size===2;
}

/** Synthetic consistency only: never authenticates inputs, creates evidence rows or establishes release readiness. */
export function evaluateSyntheticRolloutContract(
 policyInput:unknown,snapshotInput:unknown,startMs:number,endMs:number,
):{contractValid:boolean;reasons:string[]} {
 const reject=(reason:string)=>({contractValid:false,reasons:[reason]});
 try{
  const p=policy(policyInput);
  if(!p||!record(snapshotInput)||!exact(snapshotInput,['initial','final','checks','metrics']))return reject('ROLLOUT_CONTRACT_INVALID');
  if(!checkClockWindow(startMs,endMs)||BigInt(endMs)-BigInt(startMs)>BigInt(p.maxVerificationSeconds)*1000n)
   return reject('ROLLOUT_CLOCK_INVALID');
  const first=observation(snapshotInput.initial,p,startMs,endMs),last=observation(snapshotInput.final,p,startMs,endMs);
  if(!first||!last||first.time>last.time||!sameContext(first.context,last.context)
   ||!fresh(first.context.startedAt,startMs,endMs,p.maxRolloutAgeSeconds,p.clockSkewSeconds)
   ||BigInt(Date.parse(first.context.stageStartedAt))>BigInt(first.time)+BigInt(p.clockSkewSeconds)*1000n)
   return reject('ROLLOUT_OBSERVATION_INVALID');
  if(!checks(snapshotInput.checks,p,first.context,startMs,endMs))return reject('ROLLOUT_CHECKS_INVALID');
  if(!metrics(snapshotInput.metrics,p,first.context,startMs,endMs))return reject('ROLLOUT_METRICS_INVALID');
  return {contractValid:true,reasons:[]};
 }catch{return reject('ROLLOUT_CONTRACT_INVALID');}
}
