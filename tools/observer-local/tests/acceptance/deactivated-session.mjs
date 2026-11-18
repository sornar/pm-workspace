const SCENARIO='AUTH02-DEACTIVATED-SESSION-01';
const result=status=>({scenario:SCENARIO,status,releaseEvidence:false});
const fail=()=>result('FAIL_DIAGNOSTIC');
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const count=value=>Number.isSafeInteger(value)&&value>=0;
const fields=['applicantId','applicantActive','viewCount','viewAuditCount','stateFingerprint'];
const snapshot=value=>exact(value,fields)&&typeof value.applicantId==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.applicantId)&&
 typeof value.applicantActive==='boolean'&&count(value.viewCount)&&count(value.viewAuditCount)&&
 typeof value.stateFingerprint==='string'&&/^[a-f0-9]{64}$/.test(value.stateFingerprint);
const unchanged=(before,after)=>snapshot(after)&&fields.every(key=>before[key]===after[key]);
const status=(response,expected)=>object(response)&&response.status===200&&response.sessionIssued===false&&
 exact(response.body,['status','csrf','expiresAt'])&&response.body.status===expected&&
 typeof response.body.csrf==='string'&&response.body.csrf.length>0&&response.body.csrf.length<=512&&
 Number.isSafeInteger(response.body.expiresAt)&&response.body.expiresAt>0;
const forbidden=response=>object(response)&&response.status===403&&response.sessionIssued===false&&
 exact(response.body,['error'])&&exact(response.body.error,['code','message'])&&
 response.body.error.code==='FORBIDDEN'&&response.body.error.message==='บัญชีไม่มีสิทธิ์ใช้งาน';

/**
 * Partial AUTH-02 diagnostic after an applicant has been approved. The supplied
 * synthetic adapter must send a real valid write before deactivation, then
 * independently observe the target account and effects. No callback, local
 * store, or in-process session is a protected acceptance authority.
 */
export async function runDeactivatedSessionDiagnostic(transport){
 try{
  if(!transport||!['observeLifecycle','status','access','disable'].every(key=>typeof transport[key]==='function'))return fail();
  const observe=transport.observeLifecycle.bind(transport),getStatus=transport.status.bind(transport),
   access=transport.access.bind(transport),disable=transport.disable.bind(transport);
  const before=structuredClone(await observe());if(!snapshot(before)||before.applicantActive!==true)return fail();
  if(!status(await getStatus(),'authenticated'))return fail();
  const workspace=await access('data'),actor=workspace?.body?.session?.actor,members=workspace?.body?.data?.members;
  if(!object(workspace)||workspace.status!==200||workspace.sessionIssued!==false||!object(actor)||
   actor.id!==before.applicantId||actor.role!=='MEMBER'||actor.active!==true||Object.hasOwn(actor,'googleSub')||
   !Array.isArray(members)||!members.some(member=>object(member)&&member.id===before.applicantId))return fail();
  const write=await access('write');
  if(!object(write)||write.status!==200||write.sessionIssued!==false||!exact(write.body,['result'])||
   !exact(write.body.result,['id','version'])||write.body.result.id!==before.applicantId||write.body.result.version!==1)return fail();
  const written=structuredClone(await observe());
  if(!snapshot(written)||written.applicantId!==before.applicantId||written.applicantActive!==true||
   written.viewCount!==before.viewCount+1||written.viewAuditCount!==before.viewAuditCount+1||
   written.stateFingerprint===before.stateFingerprint)return fail();
  const closed=await disable();if(!object(closed)||closed.status!==200)return fail();
  const disabled=structuredClone(await observe());
  if(!snapshot(disabled)||disabled.applicantId!==before.applicantId||disabled.applicantActive!==false||
   disabled.viewCount!==written.viewCount||disabled.viewAuditCount!==written.viewAuditCount||
   disabled.stateFingerprint===written.stateFingerprint)return fail();
  for(const kind of ['data','kpi','writeReplay','writeFresh'])if(!forbidden(await access(kind)))return fail();
  if(!status(await getStatus(),'rejected')||!unchanged(disabled,structuredClone(await observe())))return fail();
  return result('PASS_DIAGNOSTIC');
 }catch{return fail();}
}
