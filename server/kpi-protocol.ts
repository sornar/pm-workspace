import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DomainError,fail,record} from '../src/domain/validation.ts';
import {validateKpiRows,type KpiRow,type KpiStore,type KpiTeam,type KpiWorkstream} from './kpi-store.ts';
import {maintenanceWriteAllowed} from './maintenance-gate.ts';
import {assertKpiCloneIsolated} from './kpi-clone-isolation.ts';

export type KpiActor={id:string;name:string;role:string;admin?:boolean};
const kpiAdmin=(actor:KpiActor)=>actor.admin??actor.role==='PM';
export type JsonDoc=Record<string,any>;
export type KpiSavepointResult<T>={ok:true;value:T}|{ok:false;error:unknown};
export interface KpiTransaction {
 withSavepoint<T>(work:()=>Promise<T>):Promise<KpiSavepointResult<T>>;
 teams():Promise<KpiTeam[]>;
 workstreams():Promise<KpiWorkstream[]>;
 get(ids:number[]):Promise<KpiRow[]>;
 put(rows:KpiRow[]):Promise<KpiRow[]>;
 drop(ids:number[]):Promise<void>;
 document(kind:string,id:string):Promise<JsonDoc|null>;
 documents(kind:string):Promise<JsonDoc[]>;
 writeDocument(kind:string,id:string,body:JsonDoc):Promise<void>;
 receipt(id:string):Promise<JsonDoc|null>;
 writeReceipt(id:string,body:JsonDoc):Promise<void>;
 audit(event:JsonDoc):Promise<void>;
 events(limit:number,offset:number):Promise<JsonDoc[]>;
}
const DAY=86400000;
export function digest(value:unknown):string {
 const stable=(v:any):any=>v&&typeof v==='object'?(Array.isArray(v)?v.map(stable):Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])]))):v;
 return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}
export function versioned(row:KpiRow):KpiRow {const {revision:_,...value}=row;return {...row,revision:digest(value)};}
function business(row:KpiRow|JsonDoc):KpiRow {const {revision:_,created_at:__,updated_at:___,pm_revision:____,...value}=row;return value as KpiRow;}
function canonicalRow(value:KpiRow|JsonDoc,teams:KpiTeam[]):KpiRow {const row={...business(value)} as JsonDoc;if((typeof row.team_id!=='string'||!row.team_id.trim())&&typeof row.team==='string'){const team=teams.find(t=>t.team_name===row.team);if(team)row.team_id=team.team_id;}if(row.workstream_id===undefined||row.workstream_id==='')row.workstream_id=null;return validateKpiRows([row])[0];}
function assertClassification(row:KpiRow,teams:KpiTeam[],workstreams:KpiWorkstream[]):void {if(!teams.some(t=>t.team_id===row.team_id&&t.team_name===row.team&&t.is_active))fail('VALIDATION','Choose an active KPI team.',400);if(row.workstream_id&&!workstreams.some(w=>w.id===row.workstream_id&&w.team_id===row.team_id&&w.is_active))fail('VALIDATION','Choose an active Workstream from the same Team.',400);}
async function canonicalBusiness(tx:KpiTransaction,value:KpiRow|JsonDoc):Promise<KpiRow>{const teams=await tx.teams(),workstreams=await tx.workstreams(),row=canonicalRow(value,teams);assertClassification(row,teams,workstreams);return row;}
function id(value:unknown):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)fail('VALIDATION','Invalid KPI ID.',400);return value;}
function requestId(value:unknown):string {if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{8,120}$/.test(value))fail('VALIDATION','A stable request ID is required.',400);return value;}
function conflict(current:KpiRow|undefined,conflictId?:number):never {const error=new DomainError('KPI_CONFLICT','This KPI changed. Your draft is preserved; compare it with the latest record.',409);Object.assign(error,{details:{current:current?versioned(current):null},conflictId:conflictId??current?.id});throw error;}
function checkVersion(current:KpiRow|undefined,expected:unknown,conflictId:number){if(current?versioned(current).revision!==expected:expected!==null)conflict(current,conflictId);}
async function event(tx:KpiTransaction,actor:KpiActor,action:string,request:string,before:KpiRow|null,after:KpiRow|null,importId?:string){await tx.audit({id:randomUUID(),actorId:actor.id,actorName:actor.name,action,requestId:request,importId:importId??null,kpiId:after?.id??before?.id??null,before,after,createdAt:new Date().toISOString()});}
async function archive(tx:KpiTransaction,row:KpiRow,actor:KpiActor,request:string,importId?:string){
 const now=Date.now();await tx.writeDocument('archive',String(row.id),{id:row.id,row:versioned(row),deletedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*DAY).toISOString(),restored:false});
 await tx.drop([row.id]);await event(tx,actor,importId?'UNDO_IMPORT_CREATE':'DELETE',request,row,null,importId);
}

const terminalErrors={
 VALIDATION:{status:400,message:'KPI data is invalid. Review the values and try again.'},
 KPI_CONFLICT:{status:409,message:'This KPI changed. Your draft is preserved; compare it with the latest record.'},
 ARCHIVED:{status:409,message:'This KPI ID is reserved for a deleted record. Restore it instead.'},
 FORBIDDEN:{status:403,message:'You are not authorized to perform this KPI operation.'},
 NOT_FOUND:{status:404,message:'The requested KPI or import was not found.'},
 EXPIRED:{status:409,message:'The KPI recovery window has expired.'},
 CONFLICT:{status:409,message:'The KPI operation conflicted with current data.'}
} as const;
type TerminalCode=keyof typeof terminalErrors;
type TerminalRejection={code:TerminalCode;status:number;conflictId?:number};
function validStoredResult(value:unknown):boolean {
 const object=(v:unknown):v is JsonDoc=>!!v&&typeof v==='object'&&!Array.isArray(v);
 const version=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
 const row=(v:unknown)=>object(v)&&Number.isSafeInteger(v.id)&&v.id>0&&version(v.revision);
 if(Array.isArray(value))return value.length>0&&value.length<=200&&value.every(row)&&new Set(value.map(item=>item.id)).size===value.length;
 if(!object(value))return false;
 return value.ok===true||row(value)||(typeof value.id==='string'&&Array.isArray(value.rows))||(Number.isSafeInteger(value.line)&&value.line>=2);
}
function resultMatchesCommand(command:JsonDoc,value:unknown,actorId:string,rid:string):boolean {
 if(!validStoredResult(value))return false;
 const result=value as JsonDoc;
 switch(command.type){
  case 'save':{
   if(!Array.isArray(command.rows)||!Array.isArray(value)||command.rows.length!==value.length)return false;
   const ids=command.rows.map(row=>row?.id);
   return ids.every(id=>Number.isSafeInteger(id)&&id>0)&&new Set(ids).size===ids.length&&value.every(row=>ids.includes(row.id));
  }
  case 'delete':return !Array.isArray(value)&&Array.isArray(command.ids)&&command.ids.length>0&&command.ids.length<=200&&command.ids.every((id:unknown)=>Number.isSafeInteger(id)&&Number(id)>0)&&result.ok===true;
  case 'restore':return !Array.isArray(value)&&Number.isSafeInteger(command.id)&&command.id>0&&result.id===command.id&&typeof result.revision==='string'&&/^[a-f0-9]{64}$/i.test(result.revision);
  case 'previewImport':return !Array.isArray(value)&&Array.isArray(command.rows)&&result.id===rid&&result.actorId===actorId&&Array.isArray(result.rows)&&result.rows.length===command.rows.length;
  case 'previewUndo':return !Array.isArray(value)&&typeof command.importId==='string'&&result.id===command.importId&&Array.isArray(result.rows);
  case 'applyImportRow':case 'undoImportRow':return !Array.isArray(value)&&Number.isInteger(command.index)&&command.index>=0&&result.line===command.index+2;
  default:return false;
 }
}
function terminalRejection(error:unknown):TerminalRejection|null {
 if(!(error instanceof DomainError)||!Object.hasOwn(terminalErrors,error.code))return null;
 if('outcome' in error&&error.outcome!=='not_committed')return null;
 const code=error.code as TerminalCode,definition=terminalErrors[code];
 if(error.status!==definition.status)return null;
 const conflictId=(error as DomainError&{conflictId?:unknown}).conflictId;
 if(code==='KPI_CONFLICT'&&(!Number.isSafeInteger(conflictId)||Number(conflictId)<1))return null;
 return code==='KPI_CONFLICT'?{code,status:error.status,conflictId:Number(conflictId)}:{code,status:error.status};
}
function readReceipt(value:JsonDoc):{hash:string;kind:'completed';result:unknown}|{hash:string;kind:'rejected';rejection:TerminalRejection} {
 if(typeof value.hash!=='string'||!/^[a-f0-9]{64}$/.test(value.hash))fail('RECEIPT_CORRUPT','KPI receipt cannot be verified.',503);
 if(Object.hasOwn(value,'rejection')){
  const item=value.rejection;
  if(!item||typeof item!=='object'||Array.isArray(item)||!Object.hasOwn(terminalErrors,item.code)||
     item.status!==terminalErrors[item.code as TerminalCode].status||Object.keys(item).some(key=>!['code','status','conflictId'].includes(key))||
     (item.code==='KPI_CONFLICT'?(!Number.isSafeInteger(item.conflictId)||item.conflictId<1):Object.hasOwn(item,'conflictId'))||Object.hasOwn(value,'result'))
   fail('RECEIPT_CORRUPT','KPI receipt cannot be verified.',503);
  return {hash:value.hash,kind:'rejected',rejection:item as TerminalRejection};
 }
 if(!Object.hasOwn(value,'result')||!validStoredResult(value.result))fail('RECEIPT_CORRUPT','KPI receipt cannot be verified.',503);
 return {hash:value.hash,kind:'completed',result:value.result};
}
function rejectedError(rejection:TerminalRejection,transient?:{message:string;details?:unknown}):DomainError {
 const error=new DomainError(rejection.code,transient?.message??terminalErrors[rejection.code].message,rejection.status);
 Object.assign(error,{outcome:'rejected',...(transient?.details!==undefined?{details:transient.details}:{})});
 return error;
}

// Every acknowledged result is committed in the same transaction as its data and audit.
export class KpiService {
 private store:KpiStore;constructor(store:KpiStore){this.store=store;}
 async read(kind:string,limit=100,offset=0){return this.store.transaction(async tx=>{
  if(kind==='audit')return tx.events(limit,offset);
  if(kind==='archives')return (await tx.documents('archive')).filter(d=>!d.restored&&Date.parse(d.expiresAt)>Date.now());
  if(kind==='imports')return (await tx.documents('import')).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  fail('NOT_FOUND','Unknown KPI collection.',404);
 });}
 async execute(actor:KpiActor,input:unknown,onValidated?:(requestId:string,operation:unknown)=>void):Promise<any>{
  const principal:KpiActor={id:actor.id,name:actor.name,role:actor.role,admin:actor.admin};
  const envelope=record(input),rid=requestId(envelope.requestId),command=record(structuredClone(record(envelope.command)));
  assertKpiCloneIsolated(command);
  const hash=digest(command),key=principal.id+':'+rid;
  onValidated?.(rid,structuredClone(command.type));
  const settled=await this.store.transaction(async tx=>{
   const found=await tx.receipt(key);if(found){const receipt=readReceipt(found);if(receipt.hash!==hash)fail('IDEMPOTENCY_CONFLICT','Request ID already used for different data.',409);if(receipt.kind==='completed'&&!resultMatchesCommand(command,receipt.result,principal.id,rid))fail('RECEIPT_CORRUPT','KPI receipt cannot be verified.',503);return receipt;}
   const gate=await tx.document('system','writes');if(!maintenanceWriteAllowed(gate))fail('READ_ONLY','Workspace is temporarily read-only for maintenance.',503);
   if(!maintenanceWriteAllowed(await tx.document('system','kpi-writes')))fail('READ_ONLY','KPI writes are on hold.',503);
   const attempted=await tx.withSavepoint(()=>this.apply(tx,principal,command,rid));
   if(!attempted.ok){
    const rejection=terminalRejection(attempted.error);if(!rejection)throw attempted.error;
    const error=attempted.error as DomainError&{details?:unknown};
    await tx.writeReceipt(key,{hash,rejection,createdAt:new Date().toISOString()});
    return {hash,kind:'rejected' as const,rejection,transient:{message:error.message.replace(`${error.code}: `,''),details:error.details}};
   }
   if(!resultMatchesCommand(command,attempted.value,principal.id,rid))fail('RECEIPT_CORRUPT','KPI result cannot be verified.',503);
   await tx.writeReceipt(key,{hash,result:attempted.value,createdAt:new Date().toISOString()});return {hash,kind:'completed' as const,result:attempted.value};
  });
  if(settled.kind==='rejected')throw rejectedError(settled.rejection,'transient' in settled?settled.transient:undefined);
  return settled.result;
 }
 async outcome(actor:KpiActor,rid:string){return this.store.transaction(async tx=>{
  const id=requestId(rid),found=await tx.receipt(actor.id+':'+id);if(!found)return {status:'unfinished' as const,requestId:id};
  const receipt=readReceipt(found);
  return receipt.kind==='rejected'?{status:'rejected' as const,requestId:id,commandHash:receipt.hash,error:receipt.rejection}:{status:'completed' as const,requestId:id,commandHash:receipt.hash,result:receipt.result};
 });}
 private async apply(tx:KpiTransaction,actor:KpiActor,c:JsonDoc,rid:string):Promise<any>{
  if(c.type==='save'){
   const rows=validateKpiRows(c.rows),expected=record(c.expected),current=await tx.get(rows.map(r=>r.id));
   for(const row of rows){const before=current.find(r=>r.id===row.id);checkVersion(before,expected[row.id],row.id);if(!before&&await tx.document('archive',String(row.id)))fail('ARCHIVED','This KPI ID is reserved for a deleted record. Restore it instead.',409);}
   const saved=(await tx.put(rows)).map(versioned);
   for(const after of saved)await event(tx,actor,current.some(r=>r.id===after.id)?'UPDATE':'CREATE',rid,current.find(r=>r.id===after.id)??null,after);
   return saved;
  }
  if(c.type==='delete'){
   if(!Array.isArray(c.ids)||!c.ids.length||c.ids.length>200)fail('VALIDATION','Send 1–200 IDs.',400);
   const ids=[...new Set(c.ids.map(id))],expected=record(c.expected),rows=await tx.get(ids);
   for(const key of ids){const row=rows.find(r=>r.id===key);checkVersion(row,expected[key],key);if(!row)fail('NOT_FOUND','KPI no longer exists.',404);await archive(tx,row,actor,rid);}
   return {ok:true};
  }
  if(c.type==='restore'){
   if(!kpiAdmin(actor))fail('FORBIDDEN','Only a Workspace Admin can restore KPIs.',403);
   const key=id(c.id),doc=await tx.document('archive',String(key));
   if(!doc||doc.restored||Date.parse(doc.expiresAt)<=Date.now())fail('EXPIRED','Restore window has expired or record was already restored.',409);
   if((await tx.get([key])).length)conflict((await tx.get([key]))[0],key);
   const restored=await canonicalBusiness(tx,doc.row),[saved]=await tx.put([restored]);doc.restored=true;await tx.writeDocument('archive',String(key),doc);await event(tx,actor,'RESTORE',rid,null,versioned(saved));return versioned(saved);
  }
  if(c.type==='previewImport'){
   if(!Array.isArray(c.rows)||!c.rows.length||c.rows.length>2000)fail('VALIDATION','Import 1–2,000 rows at a time.',400);
   const importId=rid,counts=new Map<number,number>();for(const r of c.rows){const value=Number(r?.id);if(r?.id!=null&&r.id!=='')counts.set(value,(counts.get(value)??0)+1);}
   const candidates=new Map<number,number>(),reserved=new Set(counts.keys());
   c.rows.forEach((r:any,index:number)=>{if(r?.id==null||r.id===''){let key:number;do{key=Number(BigInt('0x'+randomBytes(6).toString('hex')))+1;}while(reserved.has(key));reserved.add(key);candidates.set(index,key);}});
   const existing=await tx.get([...reserved].filter(n=>Number.isSafeInteger(n)&&n>0)),archived=new Set((await tx.documents('archive')).map(d=>d.id)),teams=await tx.teams(),workstreams=await tx.workstreams();
   const rows=[];
   for(let index=0;index<c.rows.length;index++){
    const raw=c.rows[index];let before:KpiRow|null=null;
    try{
     const r=record(raw);let key:number;
     if(r.id!=null&&r.id!==''){key=id(Number(r.id));if(counts.get(key)!==1)fail('VALIDATION','Duplicate KPI ID in file.',400);before=existing.find(v=>v.id===key)??null;if(!before)fail('VALIDATION','Unknown KPI ID. Leave ID blank to create.',400);}
     else {key=candidates.get(index)!;if(existing.some(r=>r.id===key)||archived.has(key))fail('CONFLICT','Generated ID is already reserved. Validate a new preview.',409);}
     const patch=record(r.fields),clear=r.clear??[];
     if(!Array.isArray(clear)||clear.some(k=>!['workstream_id','department','remark','last_year_result','midyear_comment','yearend_comment','rating_justification'].includes(k)))fail('VALIDATION','Only optional fields can be cleared.',400);
     const value:any=before?business(before):{actual:0,rating_grade:3,sort_order:0,smart:{},rating_criteria:{rating2Min:70,rating3Min:100,rating4Min:110,rating5Min:125}};
     for(const [field,v] of Object.entries(patch)){if(['id','created_at','updated_at','revision'].includes(field))fail('VALIDATION','Invalid import field.',400);if(v!==null&&v!==undefined&&v!==''){if(['smart','rating_criteria'].includes(field))value[field]={...value[field],...record(v)};else value[field]=v;}}
     for(const field of clear)value[field]=['workstream_id','department','remark','last_year_result'].includes(field)?null:'';
     const after=canonicalRow({...value,id:key},teams);assertClassification(after,teams,workstreams);
     rows.push({line:index+2,id:key,status:'ready',operation:before?'update':'create',before:before?versioned(before):null,after,expected:before?versioned(before).revision:null,clear});
    }catch(e){if(!(e instanceof DomainError))throw e;rows.push({line:index+2,status:'invalid',reason:e.message,input:raw});}
   }
   const doc={id:importId,actorId:actor.id,createdAt:new Date().toISOString(),rows};await tx.writeDocument('import',importId,doc);await event(tx,actor,'IMPORT_PREVIEW',rid,null,null,importId);return doc;
  }
  if(c.type==='applyImportRow'||c.type==='undoImportRow'||c.type==='previewUndo'){
   const importId=requestId(c.importId),doc=await tx.document('import',importId);if(!doc)fail('NOT_FOUND','Import not found.',404);
   const undo=c.type!=='applyImportRow';if(undo&&!kpiAdmin(actor))fail('FORBIDDEN','Only a Workspace Admin can undo imports.',403);
   if(Date.parse(doc.createdAt)+30*DAY<=Date.now())fail('EXPIRED','Import recovery window has expired.',409);
   if(!undo&&doc.actorId!==actor.id&&!kpiAdmin(actor))fail('FORBIDDEN','Only the importing member or a Workspace Admin can resume this import.',403);
   if(c.type==='previewUndo'){
    const current=await tx.get(doc.rows.filter((r:any)=>r.saved).map((r:any)=>r.id));
    return {...doc,rows:doc.rows.map((r:any)=>({...r,undoEligible:!!r.saved&&!r.undone&&current.some(v=>v.id===r.id&&versioned(v).revision===r.saved.revision)}))};
   }
   if(!Number.isInteger(c.index)||c.index<0||c.index>=doc.rows.length)fail('VALIDATION','Invalid import row.',400);
   const row=doc.rows[c.index];
   if(undo){
    if(!row.saved||row.undone)return row;
    const current=(await tx.get([row.id]))[0];
    if(!current||versioned(current).revision!==row.saved.revision){row.undoStatus='skipped';row.undoReason='Changed since import; manual review required.';await tx.writeDocument('import',importId,doc);return row;}
    if(row.before){const restored=await canonicalBusiness(tx,row.before),[saved]=await tx.put([restored]);await event(tx,actor,'UNDO_IMPORT_UPDATE',rid,current,versioned(saved),importId);}
    else await archive(tx,current,actor,rid,importId);
    row.undone=true;row.undoStatus='undone';await tx.writeDocument('import',importId,doc);return row;
   }
   if(row.status!=='ready')return row;
   const current=(await tx.get([row.id]))[0];
   if(current?versioned(current).revision!==row.expected:row.expected!==null){row.status='skipped';row.reason='Changed since preview; review the latest record.';}
   else if(!current&&await tx.document('archive',String(row.id))){row.status='skipped';row.reason='KPI was archived since preview.';}
   else{try{const after=await canonicalBusiness(tx,row.after),[saved]=await tx.put([after]);row.saved=versioned(saved);row.status=row.operation==='create'?'created':'updated';await event(tx,actor,'IMPORT_'+row.operation.toUpperCase(),rid,current??null,row.saved,importId);}catch(e){if(!(e instanceof DomainError))throw e;row.status='failed';row.reason=e.message;await event(tx,actor,'IMPORT_ROW_FAILED',rid,current??null,null,importId);}}
   await tx.writeDocument('import',importId,doc);return row;
  }
  fail('VALIDATION','Unknown KPI command.',400);
 }
}
