import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {DomainError,fail,record} from '../src/domain/validation.ts';
import {validateKpiRows,type KpiRow,type KpiStore,type KpiTeam,type KpiWorkstream} from './kpi-store.ts';
import {holdCutover,type KpiWriteIntent} from './write-cutover.ts';

export type KpiActor={id:string;name:string;role:string;admin?:boolean};
const kpiAdmin=(actor:KpiActor)=>actor.admin??actor.role==='PM';
export type JsonDoc=Record<string,unknown>;
type VersionedKpiRow=KpiRow & {revision:string};
type ArchiveDocument=JsonDoc & {id:number;row:KpiRow;expiresAt:string;restored:boolean};
type AuditDocument=JsonDoc & {action:string;before:KpiRow|null;after:KpiRow|null};
type ImportRowStatus='ready'|'created'|'updated'|'skipped'|'failed';
type ValidImportRow={
 line:number;id:number;status:ImportRowStatus;operation:'create'|'update';
 before:VersionedKpiRow|null;after:KpiRow;expected:string|null;clear:string[];
 reason?:string;saved?:VersionedKpiRow;undone?:boolean;undoStatus?:'skipped'|'undone';undoReason?:string;
};
type InvalidImportRow={line:number;status:'invalid';reason:string;input:unknown;after?:never;saved?:never;undoStatus?:never};
type ImportRow=ValidImportRow|InvalidImportRow;
type ImportDocument<Row extends ImportRow=ImportRow>=JsonDoc & {id:string;actorId:string;createdAt:string;rows:Row[]};
type UndoPreview=ImportDocument<ImportRow & {undoEligible:boolean}>;
type KpiCommandResults={
 save:VersionedKpiRow[];delete:{ok:true};restore:VersionedKpiRow;previewImport:ImportDocument;
 applyImportRow:ImportRow;undoImportRow:ImportRow;previewUndo:UndoPreview;
};
type KpiCommandResult=KpiCommandResults[keyof KpiCommandResults];
type KpiReceipt=JsonDoc & {hash:string;result:KpiCommandResult};
export interface KpiTransaction {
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
 claimWrite?(intent:KpiWriteIntent):Promise<void>;
 audit(event:JsonDoc):Promise<void>;
 events(limit:number,offset:number):Promise<JsonDoc[]>;
}
const DAY=86400000;
export function digest(value:unknown):string {
 const stable=(value:unknown):unknown=>{
  if(!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(stable);
  const fields=value as JsonDoc;
  return Object.fromEntries(Object.keys(fields).sort().map(key=>[key,stable(fields[key])]));
 };
 return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}
export function versioned(row:KpiRow):VersionedKpiRow {
 const {revision,...value}=row;
 void revision;
 return {...row,revision:digest(value)};
}
function business(row:JsonDoc):JsonDoc {
 const {revision,created_at,updated_at,pm_revision,...value}=row;
 void revision;
 void created_at;
 void updated_at;
 void pm_revision;
 return value;
}
function canonicalRow(value:JsonDoc,teams:KpiTeam[]):KpiRow {const row={...business(value)};if((typeof row.team_id!=='string'||!row.team_id.trim())&&typeof row.team==='string'){const team=teams.find(t=>t.team_name===row.team);if(team)row.team_id=team.team_id;}if(row.workstream_id===undefined||row.workstream_id==='')row.workstream_id=null;return validateKpiRows([row])[0];}
function assertClassification(row:KpiRow,teams:KpiTeam[],workstreams:KpiWorkstream[]):void {if(!teams.some(t=>t.team_id===row.team_id&&t.team_name===row.team&&t.is_active))fail('VALIDATION','Choose an active KPI team.',400);if(row.workstream_id&&!workstreams.some(w=>w.id===row.workstream_id&&w.team_id===row.team_id&&w.is_active))fail('VALIDATION','Choose an active Workstream from the same Team.',400);}
async function canonicalBusiness(tx:KpiTransaction,value:KpiRow|JsonDoc):Promise<KpiRow>{const teams=await tx.teams(),workstreams=await tx.workstreams(),row=canonicalRow(value,teams);assertClassification(row,teams,workstreams);return row;}
function id(value:unknown):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)fail('VALIDATION','Invalid KPI ID.',400);return value;}
function requestId(value:unknown):string {if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{8,120}$/.test(value))fail('VALIDATION','A stable request ID is required.',400);return value;}
function conflict(current:KpiRow|undefined):never {const error=new DomainError('KPI_CONFLICT','This KPI changed. Your draft is preserved; compare it with the latest record.',409);Object.assign(error,{details:{current:current?versioned(current):null}});throw error;}
function checkVersion(current:KpiRow|undefined,expected:unknown){if(current?versioned(current).revision!==expected:expected!==null)conflict(current);}
async function event(tx:KpiTransaction,actor:KpiActor,action:string,request:string,before:KpiRow|null,after:KpiRow|null,importId?:string){await tx.audit({id:randomUUID(),actorId:actor.id,actorName:actor.name,action,requestId:request,importId:importId??null,kpiId:after?.id??before?.id??null,before,after,createdAt:new Date().toISOString()});}
async function archive(tx:KpiTransaction,row:KpiRow,actor:KpiActor,request:string,importId?:string){
 const now=Date.now();await tx.writeDocument('archive',String(row.id),{id:row.id,row:versioned(row),deletedAt:new Date(now).toISOString(),expiresAt:new Date(now+30*DAY).toISOString(),restored:false});
 await tx.drop([row.id]);await event(tx,actor,importId?'UNDO_IMPORT_CREATE':'DELETE',request,row,null,importId);
}

// Every acknowledged result is committed in the same transaction as its data and audit.
export class KpiService {
 private store:KpiStore;constructor(store:KpiStore){this.store=store;}
 async read(kind:'audit',limit?:number,offset?:number):Promise<AuditDocument[]>;
 async read(kind:'archives',limit?:number,offset?:number):Promise<ArchiveDocument[]>;
 async read(kind:'imports',limit?:number,offset?:number):Promise<ImportDocument[]>;
 async read(kind:string,limit?:number,offset?:number):Promise<JsonDoc[]>;
 async read(kind:string,limit=100,offset=0):Promise<JsonDoc[]>{return this.store.transaction(async tx=>{
  if(kind==='audit')return tx.events(limit,offset);
  if(kind==='archives')return (await tx.documents('archive') as ArchiveDocument[]).filter(d=>!d.restored&&Date.parse(d.expiresAt)>Date.now());
  if(kind==='imports')return (await tx.documents('import') as ImportDocument[]).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  fail('NOT_FOUND','Unknown KPI collection.',404);
 });}
 async execute<Operation extends keyof KpiCommandResults>(actor:KpiActor,input:{requestId:string;command:JsonDoc & {type:Operation}},
  onValidated?:(requestId:string,operation:unknown)=>void):Promise<KpiCommandResults[Operation]>;
 async execute(actor:KpiActor,input:unknown,onValidated?:(requestId:string,operation:unknown)=>void):Promise<KpiCommandResult>;
 async execute(actor:KpiActor,input:unknown,onValidated?:(requestId:string,operation:unknown)=>void):Promise<KpiCommandResult>{
  const envelope=record(input),rid=requestId(envelope.requestId),command=record(envelope.command),hash=digest(command),key=actor.id+':'+rid;
  onValidated?.(rid,command.type);
  const cutover=this.store.cutover;
  const intent:KpiWriteIntent={lane:'classic',actorId:actor.id,requestId:rid,digest:hash};
  const readReceipt=async(tx:KpiTransaction)=>{
   const receipt=await tx.receipt(key) as KpiReceipt|null;
   if(receipt&&receipt.hash!==hash)fail('IDEMPOTENCY_CONFLICT','Request ID already used for different data.',409);
   return receipt;
  };
  if(cutover){
   const prior=await this.store.transaction(readReceipt);
   if(prior)return prior.result;
   const decision=await cutover.reserve(intent);
   if(decision==='committed'){
    const receipt=await this.store.transaction(readReceipt);
    if(!receipt)holdCutover();
    return receipt.result;
   }
   if(decision==='conflict')fail('IDEMPOTENCY_CONFLICT','Request ID already used for different data.',409);
   if(decision!=='reserved')holdCutover();
  }
  return this.store.transaction(async tx=>{
   const receipt=await readReceipt(tx);
   if(receipt)return receipt.result;
   const gate=await tx.document('system','writes');if(gate?.readOnly!==false)fail('READ_ONLY','Workspace is temporarily read-only for maintenance.',503);
   if(cutover){
    if(!tx.claimWrite)holdCutover();
    await tx.claimWrite(intent);
   }
   const result=await this.apply(tx,actor,command,rid);
   await tx.writeReceipt(key,{hash,result,createdAt:new Date().toISOString()});return result;
  },cutover?intent:undefined);
 }
 async outcome(actor:KpiActor,rid:string){
  const id=requestId(rid),key=actor.id+':'+id;
  const receipt=await this.store.transaction(tx=>tx.receipt(key));
  if(receipt)return {status:'completed' as const,result:receipt.result};
  if(await this.store.cutover?.missingOutcomeHeld('classic',actor.id,id))holdCutover();
  return {status:'unfinished' as const};
 }
 private async apply(tx:KpiTransaction,actor:KpiActor,c:JsonDoc,rid:string):Promise<KpiCommandResult>{
  if(c.type==='save'){
   const rows=validateKpiRows(c.rows),expected=record(c.expected),current=await tx.get(rows.map(r=>r.id));
   for(const row of rows){const before=current.find(r=>r.id===row.id);checkVersion(before,expected[row.id]);if(!before&&await tx.document('archive',String(row.id)))fail('ARCHIVED','This KPI ID is reserved for a deleted record. Restore it instead.',409);}
   const saved=(await tx.put(rows)).map(versioned);
   for(const after of saved)await event(tx,actor,current.some(r=>r.id===after.id)?'UPDATE':'CREATE',rid,current.find(r=>r.id===after.id)??null,after);
   return saved;
  }
  if(c.type==='delete'){
   if(!Array.isArray(c.ids)||!c.ids.length||c.ids.length>200)fail('VALIDATION','Send 1–200 IDs.',400);
   const ids=[...new Set(c.ids.map(id))],expected=record(c.expected),rows=await tx.get(ids);
   for(const key of ids){const row=rows.find(r=>r.id===key);checkVersion(row,expected[key]);if(!row)fail('NOT_FOUND','KPI no longer exists.',404);await archive(tx,row,actor,rid);}
   return {ok:true};
  }
  if(c.type==='restore'){
   if(!kpiAdmin(actor))fail('FORBIDDEN','Only a Workspace Admin can restore KPIs.',403);
   const key=id(c.id),doc=await tx.document('archive',String(key)) as ArchiveDocument|null;
   if(!doc||doc.restored||Date.parse(doc.expiresAt)<=Date.now())fail('EXPIRED','Restore window has expired or record was already restored.',409);
   if((await tx.get([key])).length)conflict((await tx.get([key]))[0]);
   const restored=await canonicalBusiness(tx,doc.row),[saved]=await tx.put([restored]);doc.restored=true;await tx.writeDocument('archive',String(key),doc);await event(tx,actor,'RESTORE',rid,null,versioned(saved));return versioned(saved);
  }
  if(c.type==='previewImport'){
   if(!Array.isArray(c.rows)||!c.rows.length||c.rows.length>2000)fail('VALIDATION','Import 1–2,000 rows at a time.',400);
   const inputs=c.rows as ({id?:unknown}|null|undefined)[];
   const importId=rid,counts=new Map<number,number>();for(const r of inputs){const value=Number(r?.id);if(r?.id!=null&&r.id!=='')counts.set(value,(counts.get(value)??0)+1);}
   const candidates=new Map<number,number>(),reserved=new Set(counts.keys());
   inputs.forEach((r,index)=>{if(r?.id==null||r.id===''){let key:number;do{key=Number(BigInt('0x'+randomBytes(6).toString('hex')))+1;}while(reserved.has(key));reserved.add(key);candidates.set(index,key);}});
   const existing=await tx.get([...reserved].filter(n=>Number.isSafeInteger(n)&&n>0)),archived=new Set((await tx.documents('archive')).map(d=>d.id)),teams=await tx.teams(),workstreams=await tx.workstreams();
   const rows:ImportRow[]=[];
   for(let index=0;index<inputs.length;index++){
    const raw=inputs[index];let before:KpiRow|null=null;
    try{
     const r=record(raw);let key:number;
     if(r.id!=null&&r.id!==''){key=id(Number(r.id));if(counts.get(key)!==1)fail('VALIDATION','Duplicate KPI ID in file.',400);before=existing.find(v=>v.id===key)??null;if(!before)fail('VALIDATION','Unknown KPI ID. Leave ID blank to create.',400);}
     else {key=candidates.get(index)!;if(existing.some(r=>r.id===key)||archived.has(key))fail('CONFLICT','Generated ID is already reserved. Validate a new preview.',409);}
     const patch=record(r.fields),clearInput=r.clear??[];
     const clearable:readonly unknown[]=['workstream_id','department','remark','last_year_result','midyear_comment','yearend_comment','rating_justification'];
     if(!Array.isArray(clearInput)||clearInput.some((field:unknown)=>!clearable.includes(field)))fail('VALIDATION','Only optional fields can be cleared.',400);
     const clear=clearInput as string[];
     const value:JsonDoc=before?business(before):{actual:0,rating_grade:3,sort_order:0,smart:{},rating_criteria:{rating2Min:70,rating3Min:100,rating4Min:110,rating5Min:125}};
     for(const [field,v] of Object.entries(patch)){if(['id','created_at','updated_at','revision'].includes(field))fail('VALIDATION','Invalid import field.',400);if(v!==null&&v!==undefined&&v!==''){if(['smart','rating_criteria'].includes(field))value[field]={...value[field] as JsonDoc,...record(v)};else value[field]=v;}}
     for(const field of clear)value[field]=['workstream_id','department','remark','last_year_result'].includes(field)?null:'';
     const after=canonicalRow({...value,id:key},teams);assertClassification(after,teams,workstreams);
     rows.push({line:index+2,id:key,status:'ready',operation:before?'update':'create',before:before?versioned(before):null,after,expected:before?versioned(before).revision:null,clear});
    }catch(e){if(!(e instanceof DomainError))throw e;rows.push({line:index+2,status:'invalid',reason:e.message,input:raw});}
   }
   const doc={id:importId,actorId:actor.id,createdAt:new Date().toISOString(),rows};await tx.writeDocument('import',importId,doc);await event(tx,actor,'IMPORT_PREVIEW',rid,null,null,importId);return doc;
  }
  if(c.type==='applyImportRow'||c.type==='undoImportRow'||c.type==='previewUndo'){
   const importId=requestId(c.importId),doc=await tx.document('import',importId) as ImportDocument|null;if(!doc)fail('NOT_FOUND','Import not found.',404);
   const undo=c.type!=='applyImportRow';if(undo&&!kpiAdmin(actor))fail('FORBIDDEN','Only a Workspace Admin can undo imports.',403);
   if(Date.parse(doc.createdAt)+30*DAY<=Date.now())fail('EXPIRED','Import recovery window has expired.',409);
   if(!undo&&doc.actorId!==actor.id&&!kpiAdmin(actor))fail('FORBIDDEN','Only the importing member or a Workspace Admin can resume this import.',403);
   if(c.type==='previewUndo'){
    const savedRows=doc.rows.filter((row):row is ValidImportRow=>!!row.saved);
    const current=await tx.get(savedRows.map(row=>row.id));
    return {...doc,rows:doc.rows.map(row=>{
     if(!row.saved)return {...row,undoEligible:false};
     const {id,saved,undone}=row;
     return {...row,undoEligible:!undone&&current.some(value=>value.id===id&&versioned(value).revision===saved.revision)};
    })};
   }
   const index=c.index as number;
   if(!Number.isInteger(index)||index<0||index>=doc.rows.length)fail('VALIDATION','Invalid import row.',400);
   const row=doc.rows[index];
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
