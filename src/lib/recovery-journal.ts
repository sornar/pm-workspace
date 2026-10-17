export interface RecoveryStorage {getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void;}

/** Shared persistence mechanics only. Each channel supplies its own strict envelope parser. */
export function createRecoveryJournal<T extends {requestId:string}>(storage:RecoveryStorage,key:string,parse:(value:unknown)=>T) {
 const read=():T|null=>{const raw=storage.getItem(key);return raw===null?null:parse(JSON.parse(raw));};
 const persist=(value:T):void=>{
  parse(value);
  const previous=read(),json=JSON.stringify(value);
  if(previous&&JSON.stringify(previous)!==json)throw Error('Resolve the previous pending request before saving another change.');
  storage.setItem(key,json);
  if(storage.getItem(key)!==json)throw Error('Unable to persist the recovery request. Nothing was sent.');
 };
 const clear=(requestId:string):void=>{
  if(read()?.requestId!==requestId)return;
  storage.removeItem(key);
  if(storage.getItem(key)!==null)throw Error('Unable to clear the completed recovery request. Resolve the pending journal before another write.');
 };
 return {read,persist,clear};
}
