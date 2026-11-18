import type {Command,CommandResult} from '../domain/model.ts';
import {parseEnvelope} from '../domain/validation.ts';

export function isProjectReplan(command:Command):boolean{
 return command.type==='CREATE_PROJECT_PLAN'&&typeof command.projectId==='string'&&command.projectId.length>0;
}

function sortedJson(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(sortedJson).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+sortedJson((value as Record<string,unknown>)[key])).join(',')+'}';
 const result=JSON.stringify(value);if(result===undefined)throw Error('Invalid command value.');return result;
}

export async function replanCommandDigest(input:unknown):Promise<string>{
 const envelope=parseEnvelope(input);
 if(!isProjectReplan(envelope.command))throw Error('A Project Replan request is required.');
 if(!globalThis.crypto?.subtle)throw Error('Request verification is unavailable.');
 const bytes=new TextEncoder().encode(sortedJson(envelope.command));
 const digest=await globalThis.crypto.subtle.digest('SHA-256',bytes);
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function exactObject(value:unknown,keys:string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid receipt.');
 const prototype=Object.getPrototypeOf(value);if(prototype!==Object.prototype&&prototype!==null)throw Error('Invalid receipt.');
 const actual=Reflect.ownKeys(value);if(actual.length!==keys.length||actual.some(key=>typeof key!=='string'||!keys.includes(key)))throw Error('Invalid receipt.');
 const result:Record<string,unknown>=Object.create(null);
 for(const key of keys){const descriptor=Object.getOwnPropertyDescriptor(value,key);if(!descriptor||!descriptor.enumerable||!('value' in descriptor))throw Error('Invalid receipt.');result[key]=descriptor.value;}
 return result;
}

/** A pending response is never proof of non-commit. */
export async function verifyReplanReceipt(owner:{workspaceId:string;actorId:string},input:unknown,value:unknown):Promise<CommandResult|null>{
 const envelope=parseEnvelope(input);
 if(!isProjectReplan(envelope.command)||!owner.workspaceId||!owner.actorId)throw Error('Invalid request owner.');
 const status=value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,'status'):undefined;
 if(!status||!('value' in status))throw Error('Invalid receipt.');
 if(status.value==='pending'){
  exactObject(value,['status']);return null;
 }
 const receipt=exactObject(value,['status','workspaceId','actorId','requestId','commandHash','result']);
 if(receipt.status!=='completed'||receipt.workspaceId!==owner.workspaceId||receipt.actorId!==owner.actorId||receipt.requestId!==envelope.requestId||receipt.commandHash!==await replanCommandDigest(envelope))throw Error('Request receipt does not match the original.');
 const result=exactObject(receipt.result,['id','version']);
 if(typeof result.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(result.id)||typeof result.version!=='number'||!Number.isSafeInteger(result.version)||result.version<1)throw Error('Invalid request result.');
 return {id:result.id,version:result.version};
}
