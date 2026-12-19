import type {Envelope} from '../domain/model.ts';
import {isPrivateAction} from '../domain/private-records.ts';
import {parseEnvelope} from '../domain/validation.ts';
import {api} from './client.ts';
import {readPending,persistPending,clearPending,type RecoveryStorage} from './request-recovery.ts';

const encode=(data:Uint8Array)=>btoa(Array.from(data,byte=>String.fromCharCode(byte)).join(''));
const decode=(data:string)=>Uint8Array.from(atob(data),c=>c.charCodeAt(0));
const encoder=new TextEncoder();
async function recoveryKey(csrf:string){
 const material=await api<{key:string}>('/api/private-recovery-key',{headers:{'X-CSRF-Token':csrf}});
 return crypto.subtle.importKey('raw',decode(material.key),'AES-GCM',false,['encrypt','decrypt']);
}
const sealedKey=(key:string)=>'pm-private:v1:'+key;
function marker(storage:RecoveryStorage,key:string){
 const raw=storage.getItem(sealedKey(key));
 if(!raw)return null;
 const value=JSON.parse(raw);
 if(value?.sealed!==1||storage.getItem(key)!==null)throw Error('Pending writes need reconciliation.');
 return value as {requestId:string;nonce:string;payload:string};
}
export async function loadPending(storage:RecoveryStorage,key:string,csrf:string):Promise<Envelope|null>{
 const saved=marker(storage,key);
 if(!saved)return readPending(storage,key);
 const decrypted=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(saved.nonce),additionalData:encoder.encode(key)},await recoveryKey(csrf),decode(saved.payload));
 const parsed=parseEnvelope(JSON.parse(new TextDecoder().decode(decrypted)));
 if(parsed.requestId!==saved.requestId||!isPrivateAction(parsed.command.type))throw Error('Recovery identity mismatch.');
 return parsed;
}
export async function savePending(storage:RecoveryStorage,key:string,envelope:Envelope,csrf:string){
 if(!isPrivateAction(envelope.command.type)&&marker(storage,key))throw Error('Another request is pending.');
 if(!isPrivateAction(envelope.command.type))return persistPending(storage,key,envelope);
 const parsed=parseEnvelope(envelope);
 const previous=await loadPending(storage,key,csrf);
 if(previous){
  if(JSON.stringify(previous)!==JSON.stringify(parsed))throw Error('Resolve the pending request first.');
  return;
 }
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(key)},await recoveryKey(csrf),encoder.encode(JSON.stringify(parsed)));
 const json=JSON.stringify({sealed:1,requestId:parsed.requestId,nonce:encode(iv),payload:encode(new Uint8Array(bytes))});
 if(storage.getItem(key)!==null||marker(storage,key))throw Error('Another request is pending.');
 storage.setItem(sealedKey(key),json);
 if(storage.getItem(sealedKey(key))!==json)throw Error('Unable to save recovery information. Nothing was sent.');
}
export function removePending(storage:RecoveryStorage,key:string,requestId:string){
 const saved=marker(storage,key);
 if(!saved)return clearPending(storage,key,requestId);
 if(saved.requestId!==requestId)return;
 storage.removeItem(sealedKey(key));
 if(storage.getItem(sealedKey(key))!==null)throw Error('Unable to remove completed request.');
}
