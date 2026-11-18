'use client';

/** Document-only working drafts. This store never reads or changes request journals. */
export type PeriodDraftOwner={workspaceId:string;actorId:string};
export type PeriodDraftFields=Record<string,string|boolean>;
declare const leaseBrand:unique symbol;
export type PeriodDraftLease={readonly [leaseBrand]:true};
type Entry={period:string;binding:string;fields:PeriodDraftFields|null;revision:number;lease:PeriodDraftLease|null};
type LeaseInfo={owner:string;epoch:number;key:string;binding:string;valid:()=>boolean};

const ownerKey=(owner:PeriodDraftOwner|null)=>owner&&owner.workspaceId.trim()&&owner.actorId.trim()?JSON.stringify([owner.workspaceId,owner.actorId]):null;
const slotKey=(period:string,form:string)=>JSON.stringify([period,form]);
/** JSON punctuation prevents collision with server period identifiers. */
export const periodWorkflowKey=(kind:'create'|'backfill',teamId:string,month:string)=>JSON.stringify(['workflow-v1',kind,teamId,month]);
const copy=(fields:PeriodDraftFields):PeriodDraftFields=>({...fields});
const validFields=(fields:PeriodDraftFields)=>Object.getPrototypeOf(fields)===Object.prototype&&Object.values(fields).every(value=>typeof value==='string'||typeof value==='boolean');

export function createPeriodDraftMemory(){
 let owner:string|null=null,epoch=0;
 const entries=new Map<string,Entry>(),leases=new WeakMap<PeriodDraftLease,LeaseInfo>(),listeners=new Set<()=>void>();
 const notify=()=>{for(const listener of listeners){try{listener();}catch{/* A subscriber cannot undo an already captured input. */}}};
 const guard=(valid:()=>boolean)=>{try{return valid();}catch{return false;}};
 const sameOwner=(value:PeriodDraftOwner)=>owner!==null&&owner===ownerKey(value);
 const active=(lease:PeriodDraftLease)=>{
  const info=leases.get(lease),entry=info&&entries.get(info.key);
  return info&&entry&&info.owner===owner&&info.epoch===epoch&&entry.lease===lease&&entry.binding===info.binding&&guard(info.valid)?entry:null;
 };
 function setOwner(value:PeriodDraftOwner|null){
  const next=ownerKey(value);if(next===owner)return;
  owner=next;epoch++;entries.clear();notify();
 }
 function acquire(value:PeriodDraftOwner,period:string,form:string,binding:string,valid:()=>boolean):PeriodDraftLease|null{
  if(!sameOwner(value)||!period.trim()||!form.trim()||!binding||!guard(valid))return null;
  const key=slotKey(period,form),old=entries.get(key);
  if(old?.lease||old?.fields&&old.binding!==binding)return null;
  const entry=old??{period,binding,fields:null,revision:0,lease:null};
  entry.binding=binding;
  const lease={} as PeriodDraftLease;entry.lease=lease;entries.set(key,entry);
  leases.set(lease,{owner:owner!,epoch,key,binding,valid});notify();return lease;
 }
 function release(lease:PeriodDraftLease){
  const info=leases.get(lease),entry=info&&entries.get(info.key);
  if(!info||!entry||info.owner!==owner||info.epoch!==epoch||entry.lease!==lease)return;
  entry.lease=null;if(!entry.fields)entries.delete(info.key);notify();
 }
 function read(lease:PeriodDraftLease){const entry=active(lease);return entry?.fields?{fields:copy(entry.fields),revision:entry.revision}:null;}
 function capture(lease:PeriodDraftLease,fields:PeriodDraftFields){
  const entry=active(lease);if(!entry||!validFields(fields))return null;
  entry.fields=copy(fields);entry.revision++;notify();return entry.revision;
 }
 function isRevision(lease:PeriodDraftLease,revision:number|null){const entry=active(lease);return !!entry&&revision!==null&&entry.revision===revision;}
 function discard(lease:PeriodDraftLease,expectedRevision?:number){
  const info=leases.get(lease),entry=active(lease);
  if(!info||!entry||expectedRevision!==undefined&&entry.revision!==expectedRevision)return false;
  entries.delete(info.key);notify();return true;
 }
 function count(value:PeriodDraftOwner,period?:string){
  if(!sameOwner(value))return 0;let total=0;
  for(const entry of entries.values())if(entry.fields&&(!period||entry.period===period))total++;
  return total;
 }
 function conflicts(value:PeriodDraftOwner,period:string,binding:string,valid:()=>boolean){
  if(!sameOwner(value)||!guard(valid))return true;
  for(const entry of entries.values())if(entry.period===period&&entry.fields&&entry.binding!==binding)return true;
  return false;
 }
 function discardPeriod(value:PeriodDraftOwner,period:string,valid:()=>boolean){
  if(!sameOwner(value)||!period.trim()||!guard(valid))return false;
  for(const [key,entry] of entries)if(entry.period===period)entries.delete(key);
  notify();return true;
 }
 function discardAll(value:PeriodDraftOwner,valid:()=>boolean){
  if(!sameOwner(value)||!guard(valid))return false;
  entries.clear();notify();return true;
 }
 function subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
 return {setOwner,acquire,release,read,capture,isRevision,discard,count,conflicts,discardPeriod,discardAll,subscribe};
}

export type PeriodDraftMemory=ReturnType<typeof createPeriodDraftMemory>;
const DOCUMENT_MEMORY=Symbol.for('smartkpi.kpi-period-draft.document-v1');
export function getDocumentPeriodDraftMemory():PeriodDraftMemory|null{
 if(typeof window==='undefined')return null;
 const host=window as unknown as Record<symbol,unknown>,existing=host[DOCUMENT_MEMORY];
 if(existing)return existing as PeriodDraftMemory;
 const memory=createPeriodDraftMemory();
 Object.defineProperty(host,DOCUMENT_MEMORY,{value:memory,configurable:false,enumerable:false,writable:false});
 return memory;
}
