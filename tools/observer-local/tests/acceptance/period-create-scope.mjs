import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

const SCENARIO='PERIOD01-CREATE-SCOPE-01';
const result=status=>({scenario:SCENARIO,status,releaseEvidence:false});
const fail=()=>result('FAIL_DIAGNOSTIC');
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>object(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
 object(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const digest=value=>createHash('sha256').update(canonical(value)).digest('hex');
const validTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const ledgerKeys=['cycles','receipts','audit','measurements','publications'];
const snapshot=value=>exact(value,['ledger','authority','auxiliaryFingerprint'])&&exact(value.ledger,ledgerKeys)&&
 object(value.ledger.cycles)&&object(value.ledger.receipts)&&Array.isArray(value.ledger.audit)&&
 Array.isArray(value.ledger.measurements)&&Array.isArray(value.ledger.publications)&&
 typeof value.auxiliaryFingerprint==='string'&&/^[a-f0-9]{64}$/.test(value.auxiliaryFingerprint);
const noSession=response=>object(response)&&response.sessionIssued===false&&Array.isArray(response.headers)&&
 response.headers.length<=128&&response.headers.every(pair=>Array.isArray(pair)&&pair.length===2&&pair.every(value=>typeof value==='string'&&value.length<=16384)&&pair[0].toLowerCase()!=='set-cookie');
const privateMarkers=['synthetic-private-source','fixture:synthetic-private-evidence','a'.repeat(64)];
const safeHeaders=(response,markers=privateMarkers)=>noSession(response)&&markers.every(marker=>
 response.headers.every(pair=>pair.every(value=>!value.toLowerCase().includes(marker.toLowerCase()))));
const noLeak=(response,markers=privateMarkers)=>safeHeaders(response,markers)&&markers.every(marker=>
 !JSON.stringify(response.body).toLowerCase().includes(marker.toLowerCase()));
function publicFieldsSafe(value){
 const blocked=new Set(['sourcekey','sourcecontract','editorids','recordedby','evidence','googlesub','email','csrf','token']);let count=0;
 const walk=(item,depth)=>{
  if(depth>100||++count>50000)return false;
  if(item===null||typeof item!=='object')return true;
  if(Array.isArray(item))return item.every(value=>walk(value,depth+1));
  return Object.entries(item).every(([key,entry])=>!blocked.has(key.toLowerCase())&&walk(entry,depth+1));
 };
 return walk(value,0);
}
const forbidden=(response,markers)=>noLeak(response,markers)&&response.status===403&&exact(response.body,['error'])&&
 exact(response.body.error,['code','message'])&&response.body.error.code==='FORBIDDEN'&&typeof response.body.error.message==='string';
const success=(response,id,version)=>noLeak(response)&&response.status===200&&exact(response.body,['id','version'])&&
 response.body.id===id&&response.body.version===version;

// This literal fixture is defined in the diagnostic, before any candidate call.
const scope='period-create-acceptance',teamA='TEAM_A',teamB='TEAM_B',cycleId='acceptance-period-a',controlId='acceptance-period-b';
const manager='manager-a',editor='alice',peer='carol',other='manager-b',kpiId=101;
const expectedAuthority={workspaceMode:'ENFORCED',periodMode:'ENFORCED',activeTeamIds:['TEAM_A','TEAM_B'],actors:[
 {id:manager,teamId:teamA,workspaceActive:true,periodActive:true,workspaceAdmin:false,periodAdmin:false,workspaceTeamRole:'TEAM_PM',periodTeamRole:'TEAM_PM',workspaceTeamActive:true,periodTeamActive:true},
 {id:editor,teamId:teamA,workspaceActive:true,periodActive:true,workspaceAdmin:false,periodAdmin:false,workspaceTeamRole:'TEAM_MEMBER',periodTeamRole:'TEAM_MEMBER',workspaceTeamActive:true,periodTeamActive:true},
 {id:peer,teamId:teamA,workspaceActive:true,periodActive:true,workspaceAdmin:false,periodAdmin:false,workspaceTeamRole:'TEAM_MEMBER',periodTeamRole:'TEAM_MEMBER',workspaceTeamActive:true,periodTeamActive:true},
 {id:other,teamId:teamB,workspaceActive:true,periodActive:true,workspaceAdmin:false,periodAdmin:false,workspaceTeamRole:'TEAM_PM',periodTeamRole:'TEAM_PM',workspaceTeamActive:true,periodTeamActive:true}]};
const manifest=[{kpiId,definitionVersion:1,title:'Synthetic quality',unit:'%',aggregation:'SUM',direction:'HIGHER_IS_BETTER',
 target:'10',weightBps:10000,editorIds:[editor],slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-contract'}]}];
const create={requestId:'acceptance-create-a-001',command:{type:'CREATE_KPI_CYCLE',id:cycleId,teamId:teamA,periodSchemeId:'synthetic-monthly',month:'2026-10',manifest}};
const save={requestId:'acceptance-save-a-001',cycleId,command:{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId,
 observation:{inputKey:'monthly',sourceKey:privateMarkers[0],value:'17'},
 evidence:{reference:privateMarkers[1],contentHash:privateMarkers[2]},attested:true,reason:''}};
const request=(method,path,body)=>({method,path,...(body===undefined?{}:{body:structuredClone(body)})});
const commands='/api/kpi-periods/commands',detail='/api/kpi-periods/'+cycleId,editorPath=detail+'/editor';

/**
 * Partial PERIOD-01 / ACCESS-02 / RECOVERY-01 diagnostic. The injected
 * transport and ledger observer are not trusted or independent in this local
 * runner. A future protected observer must supply separate authenticated actors
 * and independently observe the complete disposable persistent ledger.
 */
export async function runPeriodCreateScopeDiagnostic(transport){
 try{
  if(!transport||typeof transport.request!=='function'||typeof transport.observe!=='function')return fail();
  const observe=async()=>structuredClone(await transport.observe());
  const send=async(actor,method,path,body)=>transport.request(actor,request(method,path,body));
  const before=await observe();
  if(!snapshot(before)||!isDeepStrictEqual(before.authority,expectedAuthority)||Object.keys(before.ledger.cycles).length!==1||before.ledger.cycles[controlId]?.teamId!==teamB||
   before.ledger.cycles[controlId]?.version!==1||Object.hasOwn(before.ledger.cycles,cycleId))return fail();
  const unchanged=async previous=>isDeepStrictEqual(await observe(),previous);
  for(const [actor,id] of [['manager',manager],['editor',editor],['peer',peer],['other',other]]){
   const response=await send(actor,'GET','/api/kpi/session');
   if(!noLeak(response)||response.status!==200||response.body?.actor?.id!==id||response.body.actor.active!==true||
    Object.hasOwn(response.body.actor,'googleSub')||!await unchanged(before))return fail();
  }
  const control=await send('other','GET','/api/kpi-periods/'+controlId);
  if(!noLeak(control)||control.status!==200||control.body?.id!==controlId||control.body?.teamId!==teamB||!await unchanged(before))return fail();
  for(const [actor,id] of [['peer','acceptance-denied-peer-001'],['other','acceptance-denied-other-001']]){
   const response=await send(actor,'POST',commands,{...create,requestId:id});
   if(!forbidden(response,[cycleId,...privateMarkers])||!await unchanged(before))return fail();
  }
  if(!success(await send('manager','POST',commands,create),cycleId,1))return fail();
  const created=await observe(),at=created?.ledger?.cycles?.[cycleId]?.createdAt;
  if(!snapshot(created)||!validTime(at))return fail();
  const expectedCreate=structuredClone(before),state={id:cycleId,scope,teamId:teamA,periodSchemeId:'synthetic-monthly',
   period:{month:'2026-10',startDate:'2026-10-01',endDateExclusive:'2026-11-01',timeZone:'Asia/Bangkok'},
   manifest:structuredClone(manifest),status:'OPEN',version:1,workingRevision:1,publishedRevision:null,submission:null,
   measurements:[],reviews:[],exclusions:[],publications:[],amendments:[],
   events:[{version:1,action:'CREATE_KPI_CYCLE',actorId:manager,at,reason:''}],createdBy:manager,createdAt:at,updatedAt:at};
  expectedCreate.ledger.cycles[cycleId]=state;
  expectedCreate.ledger.audit.push({scope,cycleId,requestId:create.requestId,actorId:manager,action:'CREATE_KPI_CYCLE',beforeVersion:null,afterVersion:1,at});
  expectedCreate.ledger.receipts[JSON.stringify([manager,create.requestId])]={hash:digest({cycleId,command:create.command}),action:'CREATE_KPI_CYCLE',cycleId,
   binding:{version:1,commandHash:digest({version:1,service:'period',envelope:create})},result:{id:cycleId,version:1}};
  if(!isDeepStrictEqual(created,expectedCreate))return fail();
  if(!success(await send('manager','POST',commands,create),cycleId,1)||!await unchanged(created))return fail();
  const publicBefore=await send('peer','GET',detail);
  if(!noLeak(publicBefore)||!publicFieldsSafe(publicBefore.body)||publicBefore.status!==200||publicBefore.body?.id!==cycleId||publicBefore.body?.teamId!==teamA||
   publicBefore.body?.version!==1||!await unchanged(created))return fail();
  for(const [actor,path] of [['peer',editorPath],['other',detail],['other',editorPath]]){
   const response=await send(actor,'GET',path);
   if(!forbidden(response,actor==='other'?[cycleId,...privateMarkers]:privateMarkers)||!await unchanged(created))return fail();
  }
  for(const [actor,id] of [['peer','acceptance-denied-peer-save'],['other','acceptance-denied-other-save']]){
   const response=await send(actor,'POST',commands,{...save,requestId:id});
   if(!forbidden(response,privateMarkers)||!await unchanged(created))return fail();
  }
  if(!success(await send('editor','POST',commands,save),cycleId,2))return fail();
  const saved=await observe(),savedAt=saved?.ledger?.cycles?.[cycleId]?.updatedAt;
  if(!snapshot(saved)||!validTime(savedAt))return fail();
  const expectedSave=structuredClone(created),row={kpiId,observation:structuredClone(save.command.observation),evidence:structuredClone(save.command.evidence),
   attested:true,reason:'',revision:1,supersedesRevision:null,recordedBy:editor,recordedAt:savedAt,workingRevision:1};
  expectedSave.ledger.cycles[cycleId].version=2;expectedSave.ledger.cycles[cycleId].updatedAt=savedAt;
  expectedSave.ledger.cycles[cycleId].measurements.push(structuredClone(row));
  expectedSave.ledger.cycles[cycleId].events.push({version:2,action:'SAVE_KPI_MEASUREMENT',actorId:editor,at:savedAt,reason:''});
  expectedSave.ledger.measurements.push({cycleId,row});
  expectedSave.ledger.audit.push({scope,cycleId,requestId:save.requestId,actorId:editor,action:'SAVE_KPI_MEASUREMENT',beforeVersion:1,afterVersion:2,at:savedAt});
  expectedSave.ledger.receipts[JSON.stringify([editor,save.requestId])]={hash:digest({cycleId,command:save.command}),action:'SAVE_KPI_MEASUREMENT',cycleId,
   binding:{version:1,commandHash:digest({version:1,service:'period',envelope:save})},result:{id:cycleId,version:2}};
  if(!isDeepStrictEqual(saved,expectedSave))return fail();
  if(!success(await send('editor','POST',commands,save),cycleId,2)||!await unchanged(saved))return fail();
  const own=await send('editor','GET',editorPath),measurement=own.body?.rows?.[0]?.slots?.[0]?.measurement;
  if(!safeHeaders(own)||own.status!==200||own.body?.cycleId!==cycleId||own.body?.version!==2||
   measurement?.observation?.sourceKey!==privateMarkers[0]||measurement?.observation?.value!=='17'||
   measurement?.evidence?.reference!==privateMarkers[1]||measurement?.evidence?.contentHash!==privateMarkers[2]||!await unchanged(saved))return fail();
  const publicAfter=await send('peer','GET',detail);
  if(!noLeak(publicAfter)||!publicFieldsSafe(publicAfter.body)||publicAfter.status!==200||publicAfter.body?.id!==cycleId||publicAfter.body?.version!==2||
   publicAfter.body?.rows?.[0]?.aggregate?.actual!==17||!await unchanged(saved))return fail();
  if(!forbidden(await send('peer','GET',editorPath),privateMarkers)||!await unchanged(saved))return fail();
  return result('PASS_DIAGNOSTIC');
 }catch{return fail();}
}
