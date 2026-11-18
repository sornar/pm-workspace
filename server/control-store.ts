import {memoryActivityPage,type ActivityQuery,type ActivityPage} from './activity-query.ts';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {State,Activity} from '../src/domain/model.ts';
import {fail} from '../src/domain/validation.ts';
import type {StateStore} from './store.ts';
import {rejectedWrite} from './upstream-error.ts';
import {authenticationOnlyChange} from './maintenance-auth.ts';

export interface PendingWrite {id:string;expectedFingerprint:string;events:Activity[];authenticationOnly?:boolean;}
export interface RequestReceipt {requestHash:string;result:{id:string;version:number};}
export interface ControlSession {
 receipt?(actor:string,request:string):Promise<RequestReceipt|null>;
 archive?(events:Activity[]):Promise<void>;
 pending():Promise<PendingWrite|null>;
 prepare(write:PendingWrite):Promise<void>;
 complete(write:PendingWrite):Promise<void>;
 reject(id:string):Promise<void>;
 assertOwned():Promise<void>;
}
export interface WriterControl { activityPage?(q:ActivityQuery):Promise<ActivityPage>;exclusive<T>(work:(session:ControlSession)=>Promise<T>):Promise<T>;}

/** Order-independent fingerprint. Row sorting must not change recovery evidence. */
export function stateFingerprint(state:State):string {
 const canonical=(value:unknown):unknown=>{
  if(Array.isArray(value)){const rows=value.map(canonical);return rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));}
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
  return value;
 };
 return createHash('sha256').update(JSON.stringify(canonical(state))).digest('hex');
}

/** The durable pending row is a non-expiring barrier. A lock alone cannot fence a
 * Google request dispatched by a process whose database session was lost. */
export class ControlledStore implements StateStore {
 private inner:StateStore;private control:WriterControl;private session:ControlSession|null=null;
 constructor(inner:StateStore,control:WriterControl){this.inner=inner;this.control=control;}
 async activityPage(q:ActivityQuery):Promise<ActivityPage>{return this.control.activityPage?this.control.activityPage(q):memoryActivityPage(await this.load(),q);}
 async receipt(actor:string,request:string):Promise<RequestReceipt|null>{return this.session?.receipt?this.session.receipt(actor,request):null;}
 async withWriter<T>(work:()=>Promise<T>):Promise<T>{
  return this.control.exclusive(async session=>{this.session=session;try{return await work();}finally{this.session=null;}});
 }
 async load():Promise<State>{
  const state=await this.inner.load();
  if(this.session){
   const pending=await this.session.pending();
   if(pending){
    // No timed takeover, absence-based retry, or re-dispatch of an ambiguous batch.
    if(stateFingerprint(state)!==pending.expectedFingerprint)fail('WRITE_UNCERTAIN','คำขอก่อนหน้ายังไม่ทราบผล ระบบหยุดการเขียนจนกว่าจะตรวจสอบผลได้',503);
    await this.session.complete(pending);
   }
  }
  return state;
 }
 async save(before:State,after:State):Promise<void>{
  const session=this.session;if(!session)fail('WRITER_REQUIRED','ต้องถือสิทธิ์การเขียนก่อนบันทึก',503);
  const authenticationOnly=authenticationOnlyChange(before,after);
  let removed:Activity[]=[];
  if(after.current&&after.activity.length>1500){
   if(!session.archive)fail('ARCHIVE_REQUIRED','Durable audit archive is required before rotation.',503);
   // IDs must identify exactly one entry on each side. In particular, a
   // removed event must be an unchanged entry already committed in before.
   const old=new Map<string,Activity>();
   for(const event of before.activity){
    if(typeof event.id!=='string'||!event.id||old.has(event.id))fail('ARCHIVE_INVALID','Activity IDs must be unique and nonempty before rotation.',503);
    old.set(event.id,event);
   }
   const seen=new Set<string>();
   for(const event of after.activity){
    if(typeof event.id!=='string'||!event.id||seen.has(event.id))fail('ARCHIVE_INVALID','Activity IDs must be unique and nonempty before rotation.',503);
    seen.add(event.id);
   }
   removed=after.activity.slice(0,-1000);
   for(const event of removed){
    const prior=old.get(event.id);
    if(!prior||!isDeepStrictEqual(prior,event))fail('ARCHIVE_INVALID','Only unchanged committed activity can be archived.',503);
   }
   after={...after,activity:after.activity.slice(-1000)};
  }
  const known=new Set(before.activity.map(event=>event.id));
  const write:PendingWrite={id:randomUUID(),expectedFingerprint:stateFingerprint(after),events:after.activity.filter(event=>!known.has(event.id)),authenticationOnly};
  await session.prepare(write);
  // Archive errors, including uncertain outcomes, retain the barrier and must
  // never be treated as a downstream rejection or successful dispatch.
  if(removed.length){
   const archive=session.archive!;
   for(let i=0;i<removed.length;i+=100)await archive.call(session,removed.slice(i,i+100));
  }
  // If preparation succeeded but the connection is lost here, keep the barrier.
  await session.assertOwned();
  try{await this.inner.save(before,after);}catch(error){
   if(rejectedWrite(error))await session.reject(write.id);
   throw error;
  }
  await session.complete(write);
 }
}
