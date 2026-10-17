import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlledStore,type WriterControl,type ControlSession,type PendingWrite} from '../server/control-store.ts';
import {Repository,MemoryStore} from '../server/store.ts';
import {SheetsError} from '../server/upstream-error.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {fixture,envelope,NOW} from './fixtures.ts';

class SharedControl implements WriterControl {
 current:PendingWrite|null=null;locked=false;lost=false;
 async exclusive<T>(work:(session:ControlSession)=>Promise<T>):Promise<T>{
  if(this.locked)throw Error('WRITER_BUSY');this.locked=true;
  try{return await work({pending:async()=>this.current,
   prepare:async w=>{assert.equal(this.current,null);this.current=structuredClone(w);},
   complete:async w=>{assert.equal(this.current?.id,w.id);this.current=null;},
   reject:async id=>{assert.equal(this.current?.id,id);this.current=null;},
   assertOwned:async()=>{if(this.lost)throw Error('WRITER_LOST');}
  });}finally{this.locked=false;}
 }
}
const change=(s:ReturnType<typeof fixture>)=>applyCommand(s,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Durable'}},'durable-request'),NOW);

test('restart retains unresolved barrier and never dispatches another write',async()=>{
 const control=new SharedControl();let calls=0;
 const inner={load:async()=>fixture(),save:async()=>{calls++;throw Error('connection lost');}};
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change));
 assert.ok(control.current);
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change),/WRITE_UNCERTAIN/);
 assert.equal(calls,1);
});
test('committed response loss is reconciled after restart without replaying the write',async()=>{
 const control=new SharedControl();let state=fixture(),calls=0;
 const inner={load:async()=>structuredClone(state),save:async(_before:typeof state,after:typeof state)=>{calls++;state=after;throw Error('reply lost');}};
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change));
 const replay=await new Repository(new ControlledStore(inner,control)).transact(change);
 assert.deepEqual(replay,{id:'task1',version:2});assert.equal(calls,1);assert.equal(control.current,null);
});
test('definite rejection clears the durable barrier, allowing the same request',async()=>{
 const control=new SharedControl();const memory=new MemoryStore(fixture());let calls=0;
 const inner={load:()=>memory.load(),save:async(before:ReturnType<typeof fixture>,after:ReturnType<typeof fixture>)=>{if(++calls===1)throw new SheetsError('GOOGLE_QUOTA','quota','not_committed');await memory.save(before,after);}};
 const repo=new Repository(new ControlledStore(inner,control));await assert.rejects(repo.transact(change),/GOOGLE_QUOTA/);
 assert.equal(control.current,null);assert.equal((await repo.transact(change)).version,2);assert.equal(calls,2);
});
test('lock loss between journal preparation and dispatch fails closed across restart',async()=>{
 const control=new SharedControl();control.lost=true;let writes=0;
 const inner={load:async()=>fixture(),save:async()=>{writes++;}};
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change),/WRITER_LOST/);
 assert.ok(control.current);assert.equal(writes,0);control.lost=false;
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change),/WRITE_UNCERTAIN/);
});
test('two repositories sharing a control store cannot overlap read-check-write',async()=>{
 const control=new SharedControl();const memory=new MemoryStore(fixture());let release!:()=>void;let entered!:()=>void;
 const started=new Promise<void>(r=>{entered=r;}),wait=new Promise<void>(r=>{release=r;});
 const inner={load:()=>memory.load(),save:async(before:ReturnType<typeof fixture>,after:ReturnType<typeof fixture>)=>{entered();await wait;await memory.save(before,after);}};
 const first=new Repository(new ControlledStore(inner,control)).transact(change);await started;
 await assert.rejects(new Repository(new ControlledStore(inner,control)).transact(change),/WRITER_BUSY/);
 release();await first;assert.equal((await memory.load()).tasks[0].version,2);
});
test('simultaneous reads coalesce without returning shared mutable state',async()=>{
 let reads=0;const repo=new Repository({load:async()=>{reads++;return fixture();},save:async()=>{}});
 const [a,b]=await Promise.all([repo.read(),repo.read()]);a.tasks[0].title='local';assert.notEqual(a.tasks[0].title,b.tasks[0].title);assert.equal(reads,1);
});

// Maintenance must permit verified login without admitting business mutations.
test('approved Google binding and login can commit during maintenance',async()=>{
 const {authenticateGoogle}=await import('../server/auth.ts');
 const {recordLogin}=await import('../server/login-history.ts');
 const state=fixture();state.members[0].googleSub='';
 const memory=new MemoryStore(state),control=new SharedControl();
 const gated:WriterControl={exclusive:work=>control.exclusive(session=>work({...session,prepare:async write=>{
  if(!write.authenticationOnly)throw Error('READ_ONLY');await session.prepare(write);
 }}))};
 const repo=new Repository(new ControlledStore(memory,gated));
 const result=await repo.transact(before=>{
  const bound=authenticateGoogle(before,{sub:'google-pm',email:'pm@gmail.com',email_verified:true},'signin');
  if(bound.result.status!=='authenticated')throw Error('Expected approved member');
  return recordLogin(bound.state,bound.result.member);
 });
 assert.equal(result.googleSub,'google-pm');assert.equal((await memory.load()).activity.length,2);
 await assert.rejects(repo.transact(change),/READ_ONLY/);
});
