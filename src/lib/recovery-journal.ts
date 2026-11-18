export interface RecoveryStorage {getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void;}
export type RecoveryResolution='shape-acknowledged'|'first-rejected';
export const recoverySidecarKey=(key:string)=>`pm-journal-sidecar:v2:${encodeURIComponent(key)}`;

/** Inspect the saved Classic KPI journal for the sign-out warning without changing it. */
export function hasUnresolvedClassicKpiRecovery(storage:Pick<RecoveryStorage,'getItem'>,key:string):boolean {
 try {
  if(storage.getItem(key)!==null)return true;
  const raw=storage.getItem(recoverySidecarKey(key));
  if(raw===null)return false;
  const value:unknown=JSON.parse(raw);
  if(!value||typeof value!=='object'||Array.isArray(value))return true;
  const marker=value as Record<string,unknown>;
  return !(marker.version===3&&marker.state==='settled'&&Object.keys(marker).length===4&&
   typeof marker.requestId==='string'&&/^[a-zA-Z0-9_-]{8,120}$/.test(marker.requestId)&&
   typeof marker.commandHash==='string'&&/^[a-f0-9]{64}$/.test(marker.commandHash));
 }catch {
  return true;
 }
}

type Sidecar<T>={version:2;state:'pending';envelope:T}|{version:2;state:RecoveryResolution;requestId:string};

/** Callers coordinate writes with the owner-scoped Web Lock. */
export function createRecoveryJournal<T extends {requestId:string}>(storage:RecoveryStorage,key:string,parse:(value:unknown)=>T) {
 const sideKey=recoverySidecarKey(key);
 const envelope=(value:unknown):T=>{parse(value);return value as T;};
 const decode=(raw:string):Sidecar<T>=>{
  const value:unknown=JSON.parse(raw);
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid recovery sidecar. Reconciliation is required.');
  const row=value as Record<string,unknown>;
  if(row.version!==2)throw Error('Invalid recovery sidecar. Reconciliation is required.');
  if(row.state==='pending'&&Object.keys(row).length===3&&Object.hasOwn(row,'envelope'))
   return {version:2,state:'pending',envelope:envelope(row.envelope)};
  if((row.state==='shape-acknowledged'||row.state==='first-rejected')&&Object.keys(row).length===3&&
    typeof row.requestId==='string'&&row.requestId.trim()&&row.requestId.length<=128)
   return {version:2,state:row.state,requestId:row.requestId};
  throw Error('Invalid recovery sidecar. Reconciliation is required.');
 };
 const inspect=()=>{
  const primaryRaw=storage.getItem(key),sideRaw=storage.getItem(sideKey);
  const primary=primaryRaw===null?null:envelope(JSON.parse(primaryRaw)),side=sideRaw===null?null:decode(sideRaw);
  if(primary&&side&&(side.state!=='pending'||JSON.stringify(primary)!==JSON.stringify(side.envelope)))
   throw Error('Pending request changed; reconciliation is required.');
  return {primary,side,pending:side?.state==='pending'?side.envelope:primary};
 };
 const read=():T|null=>inspect().pending;
 const marker=():{state:RecoveryResolution;requestId:string}|null=>{
  const {pending,side}=inspect();
  return !pending&&side&&side.state!=='pending'?{state:side.state,requestId:side.requestId}:null;
 };
 const writeChecked=(name:string,value:string)=>{
  storage.setItem(name,value);
  if(storage.getItem(name)!==value)throw Error('Unable to verify recovery storage. Keep the original request.');
 };
 const persist=(value:T):void=>{
  envelope(value);
  const {pending}=inspect(),json=JSON.stringify(value);
  if(pending&&JSON.stringify(pending)!==json)throw Error('Resolve the previous pending request before saving another change.');
  writeChecked(sideKey,JSON.stringify({version:2,state:'pending',envelope:value}));
  writeChecked(key,json);
 };
 const clear=(requestId:string,state:RecoveryResolution='shape-acknowledged'):void=>{
  const {primary,side,pending}=inspect();
  if(pending?.requestId!==requestId)throw Error('Pending request changed or is missing; reconciliation is required.');
  if(!side)writeChecked(sideKey,JSON.stringify({version:2,state:'pending',envelope:pending}));
  if(primary)storage.removeItem(key);
  if(storage.getItem(key)!==null)throw Error('Unable to clear the completed recovery request. Resolve the pending journal before another write.');
  writeChecked(sideKey,JSON.stringify({version:2,state,requestId}));
 };
 return {read,persist,clear,marker};
}
