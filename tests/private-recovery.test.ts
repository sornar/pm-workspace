import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadPending,removePending,savePending} from '../src/lib/private-recovery.ts';
import {readPending} from '../src/lib/request-recovery.ts';

test('private journal survives retry, is unreadable across actors and invisible to old readers',async t=>{
 const items=new Map<string,string>(),key='pm-request:v1:scope:actor';
 const storage={getItem:(k:string)=>items.get(k)??null,setItem:(k:string,v:string)=>{items.set(k,v);},removeItem:(k:string)=>{items.delete(k);}};
 const input={requestId:'retry1',command:{type:'issue.create',issueType:'BUG',title:'Hidden discussion',description:'Private detail',severity:'MAJOR'}} as const;
 let material=Buffer.alloc(32,7).toString('base64');
 t.mock.method(globalThis,'fetch',async()=>Response.json({key:material}));
 await savePending(storage,key,input,'test');
 assert.equal(readPending(storage,key),null);
 assert.doesNotMatch([...items.values()].join(),/Hidden discussion|Private detail|issue.create/);
 const pending=await loadPending(storage,key,'test');
 assert.equal(pending?.requestId,input.requestId);
 await savePending(storage,key,pending!,'test');
 assert.equal(items.size,1);
 storage.setItem(key,'{}');
 await assert.rejects(loadPending(storage,key,'test'));
 storage.removeItem(key);
 material=Buffer.alloc(32,8).toString('base64');
 await assert.rejects(loadPending(storage,key,'test'));
 removePending(storage,key,'wrong');
 assert.equal(items.size,1);
 removePending(storage,key,input.requestId);
 assert.equal(items.size,0);
});
