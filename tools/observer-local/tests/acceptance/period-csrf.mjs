const SCENARIO='AUTH03-PERIOD-CSRF-01';
const result=status=>({scenario:SCENARIO,status,releaseEvidence:false});
const fail=()=>result('FAIL_DIAGNOSTIC');
const keys=['version','measurementCount','auditCount','requestStatus','aggregateState','aggregateActual'];
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value);
const count=value=>Number.isSafeInteger(value)&&value>=0;
const exact=(value,names)=>object(value)&&Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));

function validSnapshot(value){
 return exact(value,keys)&&count(value.version)&&count(value.measurementCount)&&count(value.auditCount)&&
  ['unfinished','completed'].includes(value.requestStatus)&&['MISSING','RECORDED'].includes(value.aggregateState)&&
  (value.aggregateActual===null||(typeof value.aggregateActual==='number'&&Number.isFinite(value.aggregateActual)));
}
function unchanged(before,after){return validSnapshot(after)&&keys.every(key=>after[key]===before[key]);}

/**
 * Partial AUTH-03 / PERIOD-02 scenario with injected synthetic transport and
 * observation. The adapter must eventually send the described HTTP request
 * using a separately established Member session, and independently observe
 * version, measurement, audit and request outcome in the disposable test DB.
 * A fake adapter, candidate-owned observation, or in-process run is not proof.
 * Login nonce, other writes, real DB, and complete outcome coverage are out of
 * scope. No output from this local scenario is release evidence.
 */
export async function runPeriodCsrfDiagnostic(transport,fixture){
 try{
  const config=structuredClone(fixture);
  if(!exact(config,['cycleId','kpiId','requestId','version'])||!identifier(config.cycleId)||
   !identifier(config.requestId)||!Number.isSafeInteger(config.kpiId)||config.kpiId<1||
   !Number.isSafeInteger(config.version)||config.version<1||config.version>=Number.MAX_SAFE_INTEGER||
   !transport||typeof transport.send!=='function'||typeof transport.observe!=='function')return fail();
  const send=transport.send.bind(transport),observe=transport.observe.bind(transport);
  const baseline=structuredClone(await observe());
  if(!validSnapshot(baseline)||baseline.version!==config.version||baseline.measurementCount!==0||
   baseline.requestStatus!=='unfinished'||baseline.aggregateState!=='MISSING'||baseline.aggregateActual!==null)return fail();
  const body={requestId:config.requestId,cycleId:config.cycleId,command:{type:'SAVE_KPI_MEASUREMENT',
   version:config.version,kpiId:config.kpiId,
   observation:{inputKey:'monthly',sourceKey:'synthetic-acceptance-source',numerator:'0',denominator:'100'},
   evidence:{reference:'fixture:acceptance-quality',contentHash:'a'.repeat(64)},attested:true,reason:''}};
  const request=(csrf,origin)=>({method:'POST',path:'/api/kpi-periods/commands',csrf,origin,body:structuredClone(body)});
  for(const [csrf,origin] of [['OMIT','SAME'],['VALID','FOREIGN']]){
   const response=await send(request(csrf,origin));
   if(!object(response)||response.status!==403||!unchanged(baseline,structuredClone(await observe())))return fail();
  }
  const response=await send(request('VALID','SAME'));
  if(!object(response)||response.status!==200)return fail();
  const after=structuredClone(await observe());
  if(!validSnapshot(after)||after.version!==baseline.version+1||after.measurementCount!==1||
   after.auditCount!==baseline.auditCount+1||after.requestStatus!=='completed'||
   after.aggregateState!=='RECORDED'||after.aggregateActual!==0)return fail();
  return result('PASS_DIAGNOSTIC');
 }catch{return fail();}
}
