'use client';

export type DraftKind='task'|'project'|'task-effort';
export type DraftOwner={scope:string;actorId:string};
export type DraftIdentity=DraftOwner&{kind:DraftKind;draftId:string};
export type DraftLease={readonly identity:Readonly<DraftIdentity>;readonly epoch:number};
export type DraftStatus='empty'|'ready'|'volatile'|'conflict'|'unavailable'|'forbidden';
export type DraftResult={status:DraftStatus;value?:unknown;storedAvailable?:boolean;memoryAvailable?:boolean;safeWithoutPersistence?:boolean;protected?:boolean;opaqueRetained?:boolean;kind?:DraftKind;partial?:boolean};
export const isUnsubmittedDraft=(value:unknown)=>!value||typeof value!=='object'||!('attempt' in value)||!(value as {attempt?:unknown}).attempt;
type StorageLike=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
type Entry={identity:DraftIdentity;known:string|null|undefined;value?:unknown;encoded?:string;hasValue:boolean;persisted:boolean;readable:boolean;claimed:boolean;rejected:boolean;memoryOnly?:boolean;pendingWrite?:string;pendingDelete?:boolean;conflictRaw?:string|null};

const FORMAT='smartkpi.owner-draft.v2';
const PREFIX='pm-owned-draft:v2:';
const validOwner=(value:DraftOwner|null):value is DraftOwner=>!!value&&typeof value.scope==='string'&&value.scope.length>0&&typeof value.actorId==='string'&&value.actorId.length>0;
const sameOwner=(a:DraftOwner|null,b:DraftOwner|null)=>a===b||!!a&&!!b&&a.scope===b.scope&&a.actorId===b.actorId;
const validIdentity=(id:DraftIdentity)=>validOwner(id)&&typeof id.draftId==='string'&&id.draftId.length>0&&['task','project','task-effort'].includes(id.kind);
const sameIdentity=(a:DraftIdentity,b:DraftIdentity)=>sameOwner(a,b)&&a.kind===b.kind&&a.draftId===b.draftId;
const storageKey=(id:DraftIdentity)=>PREFIX+[id.scope,id.actorId,id.kind,id.draftId].map(encodeURIComponent).join(':');
const legacyKey=(id:DraftIdentity)=>id.kind==='task'?`pm-draft:${id.scope}:${id.actorId}:${id.draftId}`:id.kind==='project'?`pm-project-draft:${id.scope}:${id.actorId}:${id.draftId}`:null;

function copyValue(value:unknown):unknown{
 return structuredClone(value);
}

function canStore(value:unknown,parents=new Set<object>()):boolean{
 if(value===null||typeof value==='string'||typeof value==='boolean')return true;
 if(typeof value==='number')return Number.isFinite(value);
 if(typeof value!=='object'||parents.has(value))return false;
 if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)return false;
 parents.add(value);
 try{
  if(Array.isArray(value)){for(let i=0;i<value.length;i++)if(!(i in value)||!canStore(value[i],parents))return false;return true;}
  return Reflect.ownKeys(value).every(key=>typeof key==='string'&&canStore((value as Record<string,unknown>)[key],parents));
 }finally{parents.delete(value);}
}

function encode(id:DraftIdentity,value:unknown):string{
 if(!canStore(value))throw Error('Draft value cannot be stored without loss.');
 return JSON.stringify({format:FORMAT,identity:id,payload:copyValue(value)});
}

function decode(raw:string,id:DraftIdentity):{value:unknown}|null{
 try{
  const row=JSON.parse(raw) as {format?:unknown;identity?:Partial<DraftIdentity>;payload?:unknown};
  const identity=row?.identity;
  if(!row||row.format!==FORMAT||!identity||typeof identity.scope!=='string'||typeof identity.actorId!=='string'||typeof identity.kind!=='string'||typeof identity.draftId!=='string'||!sameIdentity(identity as DraftIdentity,id)||!Object.prototype.hasOwnProperty.call(row,'payload'))return null;
  return {value:copyValue(row.payload)};
 }catch{return null;}
}

export function createDraftOwnerVault(storage:()=>StorageLike){
 let owner:DraftOwner|null=null,epoch=0;
 const entries=new Map<string,Entry>(),issued=new WeakSet<object>(),listeners=new Set<()=>void>();
 const notify=()=>{for(const listener of listeners)listener();};
 const validLease=(lease:DraftLease)=>!!lease&&issued.has(lease)&&lease.epoch===epoch&&sameOwner(owner,lease.identity);
 const entryFor=(id:DraftIdentity)=>{
  const key=storageKey(id);let entry=entries.get(key);
  if(!entry){entry={identity:{...id},known:undefined,hasValue:false,persisted:false,readable:false,claimed:false,rejected:false};entries.set(key,entry);}
  return entry;
 };
 const result=(status:DraftStatus,entry?:Entry,storedAvailable?:boolean):DraftResult=>({status,...(entry?.hasValue?{value:copyValue(entry.value)}:{}),...(storedAvailable!==undefined?{storedAvailable}:{}),...(status==='conflict'?{memoryAvailable:!!entry?.hasValue&&entry.encoded!==undefined&&!entry.rejected&&entry.conflictRaw!==undefined}:{}),...(status==='volatile'?{safeWithoutPersistence:!!entry&&entry.known===null&&entry.readable&&entry.pendingWrite===undefined&&entry.conflictRaw===undefined}:{})});
 function observe(entry:Entry):DraftResult{
  let raw:string|null;
  try{raw=storage().getItem(storageKey(entry.identity));entry.readable=true;}catch{entry.readable=false;if(entry.hasValue&&entry.persisted){entry.persisted=false;notify();}return result(entry.hasValue?'volatile':'unavailable',entry);}
  if(entry.pendingDelete){
   if(raw===null){entry.known=null;entry.pendingDelete=false;entry.persisted=false;entry.conflictRaw=undefined;notify();return result(entry.hasValue?'volatile':'empty',entry);}
   if(raw!==entry.known){entry.conflictRaw=raw;return result('conflict',entry,!!decode(raw,entry.identity));}
   entry.pendingDelete=false;
  }
  if(entry.rejected&&entry.memoryOnly){
   if(raw===null){entry.rejected=false;entry.memoryOnly=false;entry.conflictRaw=undefined;entry.known=null;entry.claimed=true;if(entry.hasValue&&entry.encoded!==undefined)return write(entry,entry.encoded);return result('volatile',entry);}
   if(raw!==entry.conflictRaw){entry.rejected=false;entry.memoryOnly=false;entry.conflictRaw=raw;return result('conflict',entry,!!decode(raw,entry.identity));}
   return result('volatile',entry);
  }
  if(entry.rejected){entry.conflictRaw=raw;return result('conflict',entry,false);}
  if(entry.pendingWrite!==undefined&&raw===entry.pendingWrite){
   entry.known=raw;entry.persisted=entry.encoded===raw;entry.pendingWrite=undefined;entry.conflictRaw=undefined;notify();return result(entry.persisted?'ready':'volatile',entry);
  }
  if(entry.known===undefined){
   if(entry.hasValue){
    if(raw===null){entry.known=null;return result('volatile',entry);}
    if(raw===entry.encoded){entry.known=raw;entry.persisted=true;entry.conflictRaw=undefined;notify();return result('ready',entry);}
    entry.conflictRaw=raw;return result('conflict',entry,!!decode(raw,entry.identity));
   }
   if(raw===null){entry.known=null;return result('empty');}
   const parsed=decode(raw,entry.identity);
   if(!parsed){entry.conflictRaw=raw;return result('conflict',undefined,false);}
   entry.known=raw;entry.value=parsed.value;entry.encoded=raw;entry.hasValue=true;entry.persisted=true;return result('ready',entry);
  }
  if(raw!==entry.known){entry.conflictRaw=raw;return result('conflict',entry,raw!==null&&!!decode(raw,entry.identity));}
  if(entry.conflictRaw!==undefined){entry.conflictRaw=undefined;notify();}
  if(entry.hasValue&&entry.encoded===raw&&!entry.persisted){entry.persisted=true;notify();}
  if(!entry.hasValue)return result('empty');
  return result(entry.persisted?'ready':'volatile',entry);
 }
 function write(entry:Entry,encoded:string):DraftResult{
  try{
   storage().setItem(storageKey(entry.identity),encoded);entry.pendingWrite=encoded;
   const actual=storage().getItem(storageKey(entry.identity));
   if(actual!==encoded){entry.conflictRaw=actual;notify();return result('conflict',entry,actual!==null&&!!decode(actual,entry.identity));}
   entry.known=encoded;entry.pendingWrite=undefined;entry.conflictRaw=undefined;entry.persisted=true;notify();return result('ready',entry);
  }catch{notify();return result('volatile',entry);}
 }
 function setOwner(next:DraftOwner|null){
  const safe=validOwner(next)?{scope:next.scope,actorId:next.actorId}:null;
  if(!sameOwner(owner,safe)){owner=safe;epoch++;notify();}
 }
 function bind(identity:DraftIdentity):DraftLease|null{
  if(!validIdentity(identity)||!sameOwner(owner,identity))return null;
  const lease=Object.freeze({identity:Object.freeze({...identity}),epoch});issued.add(lease);return lease;
 }
 function read(lease:DraftLease):DraftResult{
  if(!validLease(lease))return result('forbidden');const entry=entryFor(lease.identity),current=observe(entry);if(current.status==='ready'||current.status==='empty')entry.claimed=true;return current;
 }
 function capture(lease:DraftLease,value:unknown):DraftResult{
  if(!validLease(lease))return result('forbidden');
  const entry=entryFor(lease.identity),prior=observe(entry),unseen=!entry.claimed&&prior.status==='ready',snapshot=copyValue(value);let encoded:string|undefined;
  try{encoded=encode(entry.identity,snapshot);}catch{/* Retain values that JSON cannot represent without loss in page memory. */}
  entry.value=snapshot;entry.encoded=encoded;entry.hasValue=true;entry.persisted=false;
  if(entry.memoryOnly){notify();return result('volatile',entry);}
  if(unseen){entry.conflictRaw=entry.known;notify();return result('conflict',entry,true);}
  if(prior.status==='conflict'){notify();return result('conflict',entry,prior.storedAvailable);}
  if(prior.status==='unavailable'||!entry.readable||encoded===undefined){notify();return result('volatile',entry);}
  if(prior.status==='empty')entry.claimed=true;
  return write(entry,encoded);
 }
 // Retain the currently displayed value after an unverified cleanup without
 // overwriting an older or independently changed stored copy.
 function retainVolatile(lease:DraftLease,value:unknown):DraftResult{
  if(!validLease(lease))return result('forbidden');const entry=entryFor(lease.identity),snapshot=copyValue(value);let encoded:string|undefined;
  try{encoded=encode(entry.identity,snapshot);}catch{/* Keep non-serializable values in document memory only. */}
  entry.value=snapshot;entry.encoded=encoded;entry.hasValue=true;entry.persisted=false;notify();
  return validLease(lease)?result('volatile',entry):result('forbidden');
 }
 function discard(lease:DraftLease):DraftResult{
  if(!validLease(lease))return result('forbidden');
  const entry=entryFor(lease.identity);if(entry.memoryOnly){entries.delete(storageKey(entry.identity));notify();return result('empty');}const current=observe(entry);
  if(current.status==='conflict'||current.status==='unavailable'||!entry.readable)return current;
  if(!entry.claimed&&current.status==='ready'){entry.conflictRaw=entry.known;return result('conflict',entry,true);}
  try{
   if(entry.known!==null){storage().removeItem(storageKey(entry.identity));if(storage().getItem(storageKey(entry.identity))!==null){entry.persisted=false;notify();return result('volatile',entry);}}
   entries.delete(storageKey(entry.identity));notify();return result('empty');
  }catch{entry.persisted=false;notify();return result(entry.hasValue?'volatile':'unavailable',entry);}
 }
 // A Task editor can own more than one draft. Keep all page snapshots until
 // every deletion has been verified; browser storage itself is not atomic.
 function discardMany(leases:DraftLease[],canDiscard?:(value:unknown)=>boolean):DraftResult{
  if(leases.some(lease=>!validLease(lease)))return result('forbidden');
  const keys=leases.map(lease=>storageKey(lease.identity));
  if(new Set(keys).size!==keys.length)return result('forbidden');
  const group=leases.map(lease=>entryFor(lease.identity));let removed=0;
  const stillOwned=()=>leases.every(validLease),ownerChanged=():DraftResult=>({...result('forbidden'),partial:removed>0});
  const check=(entry:Entry):DraftResult=>{
   let current:DraftResult;
   if(entry.memoryOnly){
    try{if(storage().getItem(storageKey(entry.identity))!==null)return {...result('conflict',entry,false),kind:entry.identity.kind,opaqueRetained:true};}
    catch{return {...result(entry.hasValue?'volatile':'unavailable',entry),kind:entry.identity.kind};}
    current=result('empty');
   }else current=observe(entry);
   if(current.status==='conflict'||current.status==='unavailable'||!entry.memoryOnly&&!entry.readable)return {...current,kind:entry.identity.kind};
   if(!entry.memoryOnly&&!entry.claimed&&current.status==='ready'){entry.conflictRaw=entry.known;return {...result('conflict',entry,true),kind:entry.identity.kind};}
   if(entry.hasValue&&canDiscard&&!canDiscard(copyValue(entry.value)))return {...result('conflict',entry),kind:entry.identity.kind,protected:true};
   return result('empty');
  };
  for(const entry of group){const checked=check(entry);if(!stillOwned())return ownerChanged();if(checked.status!=='empty')return checked;}
  for(const entry of group){
   if(!stillOwned())return ownerChanged();const checked=check(entry);if(!stillOwned())return ownerChanged();if(checked.status!=='empty')return {...checked,partial:removed>0};
   try{
    if(!entry.memoryOnly&&entry.known!==null){entry.pendingDelete=true;storage().removeItem(storageKey(entry.identity));removed++;if(storage().getItem(storageKey(entry.identity))!==null){entry.persisted=false;notify();return stillOwned()?{...result('volatile',entry),kind:entry.identity.kind,partial:true}:ownerChanged();}}
    entry.known=null;entry.readable=true;entry.persisted=false;entry.claimed=true;entry.rejected=false;entry.memoryOnly=false;entry.conflictRaw=undefined;entry.pendingWrite=undefined;entry.pendingDelete=false;
    if(!stillOwned()){notify();return ownerChanged();}
   }catch{entry.persisted=false;notify();return stillOwned()?{...result(entry.hasValue?'volatile':'unavailable',entry),kind:entry.identity.kind,partial:removed>0}:ownerChanged();}
  }
  if(!stillOwned())return ownerChanged();for(const key of keys)entries.delete(key);notify();return result('empty');
 }
 function resolve(lease:DraftLease,choice:'memory'|'stored',accepts?:(value:unknown)=>boolean,canSelectStored?:(value:unknown)=>boolean):DraftResult{
  if(!validLease(lease))return result('forbidden');
  const entry=entryFor(lease.identity),expected=entry.conflictRaw;
  if(entry.rejected)return result('conflict',entry,false);
  if(expected===undefined)return observe(entry);
  let raw:string|null;try{raw=storage().getItem(storageKey(entry.identity));}catch{return result(entry.hasValue?'volatile':'unavailable',entry);}
  if(raw!==expected){entry.conflictRaw=raw;return result('conflict',entry,raw!==null&&!!decode(raw,entry.identity));}
  const parsed=raw===null?null:decode(raw,entry.identity);
  if(raw!==null&&!parsed){if(choice==='memory'&&entry.hasValue&&entry.encoded!==undefined){entry.rejected=true;entry.memoryOnly=true;entry.persisted=false;notify();return result('volatile',entry);}return result('conflict',entry,false);}
  if(parsed&&accepts&&!accepts(parsed.value)){if(choice==='memory'&&entry.hasValue&&entry.encoded!==undefined){entry.rejected=true;entry.memoryOnly=true;entry.persisted=false;notify();return result('volatile',entry);}return result('conflict',entry,false);}
  if(choice==='stored'){
   if(!parsed)return result('conflict',entry,false);
   if(canSelectStored&&!canSelectStored(parsed.value))return result('conflict',entry,false);
   entry.value=parsed.value;entry.encoded=raw!;entry.hasValue=true;entry.persisted=true;entry.claimed=true;entry.known=raw;entry.conflictRaw=undefined;entry.pendingWrite=undefined;notify();return result('ready',entry);
  }
  if(!entry.hasValue||entry.encoded===undefined)return result('conflict',entry,!!parsed);
  entry.known=raw;entry.claimed=true;entry.conflictRaw=undefined;return write(entry,entry.encoded);
 }
 function legacyPresence(lease:DraftLease):{status:'held'|'none'|'unavailable'|'forbidden'}{
  if(!validLease(lease))return {status:'forbidden'};const key=legacyKey(lease.identity);if(!key)return {status:'none'};
  try{return {status:storage().getItem(key)===null?'none':'held'};}catch{return {status:'unavailable'};}
 }
 function rejectStored(lease:DraftLease):DraftResult{
  if(!validLease(lease))return result('forbidden');const entry=entryFor(lease.identity),current=observe(entry);
  if(current.status!=='ready'||typeof entry.known!=='string'||entry.encoded!==entry.known)return current;
  entry.rejected=true;entry.conflictRaw=entry.known;entry.value=undefined;entry.encoded=undefined;entry.hasValue=false;entry.persisted=false;entry.claimed=false;notify();return result('conflict',undefined,false);
 }
 function hasVolatile(){return [...entries.values()].some(entry=>entry.hasValue&&(!entry.persisted||entry.conflictRaw!==undefined));}
 function isActive(lease:DraftLease|null):boolean{return !!lease&&validLease(lease);}
 function subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
 return {setOwner,bind,read,capture,retainVolatile,discard,discardMany,resolve,legacyPresence,rejectStored,hasVolatile,isActive,subscribe};
}

export type DraftOwnerVault=ReturnType<typeof createDraftOwnerVault>;
const PAGE_VAULT=Symbol.for('smartkpi.owner-draft.page-v2');
export function getDocumentDraftVault():DraftOwnerVault|null{
 if(typeof window==='undefined')return null;
 const host=window as unknown as Record<symbol,unknown>,existing=host[PAGE_VAULT];
 if(existing)return existing as DraftOwnerVault;
 const vault=createDraftOwnerVault(()=>window.sessionStorage);
 Object.defineProperty(host,PAGE_VAULT,{value:vault,configurable:false,enumerable:false,writable:false});
 return vault;
}
