import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {authenticateGoogle} from '../server/auth.ts';
import {recordLogin} from '../server/login-history.ts';
import {fixture,envelope,NOW} from './fixtures.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {encodeState,decodeState,planWrites,SCHEMAS} from '../server/sheets.ts';
import {FileStore,Repository,MemoryStore} from '../server/store.ts';
import {ControlledStore,type PendingWrite,type WriterControl} from '../server/control-store.ts';
import {MemoryLoginLimiter,loginBucket,callerAddress} from '../server/login-limiter.ts';
import {memoryActivityPage} from '../server/activity-query.ts';
import type {Activity,State} from '../src/domain/model.ts';
import type {IncomingMessage} from 'node:http';
const event=(i:number):Activity=>({id:'a'+i,actorId:'pm',action:'UPDATE_TASK',entityId:'task1',detail:'History '+i,createdAt:NOW,requestId:'r'+i,requestHash:'h'+i,result:{id:'task1',version:1},changes:{}});

for(const corrupt of [
 (s:State)=>{s.tasks[0].dueDate='2026-02-30';},
 (s:State)=>{s.tasks[0].createdAt='not-a-time';},
 (s:State)=>{s.tasks[0].title='x'.repeat(181);},
 (s:State)=>{s.links=[{id:'l1',sourceId:'task1',targetId:'task2',active:true,createdAt:NOW},{id:'l2',sourceId:'task2',targetId:'task1',active:false,createdAt:NOW}];},
 (s:State)=>{s.activity=[{...event(1),entityId:'missing'}];},
 (s:State)=>{s.activity=[{...event(1),createdAt:'2026-02-30T00:00:00Z'}];}
])test('both persistence adapters reject semantic corruption '+corrupt.toString().slice(0,80),async()=>{
 const state=fixture();corrupt(state);assert.throws(()=>decodeState(encodeState(state)));
 const dir=await mkdtemp(join(tmpdir(),'pm-invalid-'));try{const path=join(dir,'state.json');await writeFile(path,JSON.stringify(state));await assert.rejects(new FileStore(path,fixture).load());}finally{await rm(dir,{recursive:true,force:true});}
});

test('materialized projections survive complete removal of historical events',()=>{
 let s=applyCommand(fixture(),'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name:'Supply'}),NOW).state;
 const project=applyCommand(s,'pm',envelope({type:'CREATE_PROJECT',fields:{title:'Delivery',ownerId:'pm'}}),NOW);s=project.state;
 s=applyCommand(s,'pm',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{projectId:project.result.id}}),NOW).state;
 s=applyCommand(s,'pm',envelope({type:'CREATE_SUBTASK',parentId:'task1',parentVersion:2,fields:{title:'Child',workstream:'ORDERING',workType:'BAU',estimatedHours:4}}),NOW).state;
 s=applyCommand(s,'pm',envelope({type:'CREATE_GOVERNANCE',fields:{kind:'RISK',projectId:project.result.id,title:'Risk',ownerId:'pm',description:'Risk description',mitigation:'Contingency plan',likelihood:2,impact:2,dueDate:'2026-09-20',status:'OPEN'}}),NOW).state;
 s=authenticateGoogle(s,{sub:'new-sub',email:'new@gmail.com',email_verified:true,name:'Applicant'},'signup').state;
 s=recordLogin(s,s.members[0],NOW).state;
 const migrated=materializeCurrent(s);migrated.activity=[];validateState(migrated);
 const projection=(value:State)=>{const {activity,capacity,...data}=publicData(value);return data;};
 assert.deepEqual(projection(decodeState(encodeState(migrated))),projection(s));
});

for(const size of [19999,20000,20001])test('audit boundary '+size+' archives before rotating and preserves projections',async()=>{
 const before=materializeCurrent(fixture());before.activity=Array.from({length:size},(_,i)=>event(i));
 const memory=new MemoryStore(before),archived:Activity[]=[];let pending:PendingWrite|null=null;
 const control:WriterControl={exclusive:work=>work({pending:async()=>pending,prepare:async w=>{pending=w;},assertOwned:async()=>{},archive:async events=>{archived.push(...events);},reject:async()=>{pending=null;},complete:async w=>{archived.push(...w.events);pending=null;}})};
 const repo=new Repository(new ControlledStore(memory,control));
 await repo.transact(s=>applyCommand(s,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Still writable'}}),NOW));
 const after=await memory.load();assert.equal(after.activity.length,1000);assert.equal(after.tasks[0].title,'Still writable');assert.deepEqual(after.current,before.current);
 assert.equal(new Set([...archived,...after.activity].map(e=>e.id)).size,size+1);
 const metadata=Object.fromEntries(Object.keys(SCHEMAS).map((name,i)=>[name,{sheetId:i,rowCount:20002}]));assert.ok(planWrites(before,after,metadata).length>0);assert.doesNotThrow(()=>decodeState(encodeState(after)));assert.equal(pending,null);
});

test('archive failure retains the prepared barrier and never dispatches a rotation',async()=>{
 const before=materializeCurrent(fixture());before.activity=Array.from({length:1501},(_,i)=>event(i));let writes=0;let pending:PendingWrite|null=null;
 const control:WriterControl={exclusive:work=>work({pending:async()=>pending,prepare:async w=>{pending=structuredClone(w);},assertOwned:async()=>{},archive:async()=>{throw Error('archive unavailable');},reject:async()=>{pending=null;},complete:async()=>{pending=null;}})};
 const repo=new Repository(new ControlledStore({load:async()=>before,save:async()=>{writes++;}},control));
 const change=(s:State)=>applyCommand(s,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Change'}}),NOW);
 await assert.rejects(repo.transact(change),/archive unavailable/);assert.ok(pending);assert.equal(writes,0);assert.equal(before.activity.length,1501);
 await assert.rejects(repo.transact(change),/WRITE_UNCERTAIN/);assert.ok(pending);assert.equal(writes,0);
});

test('keyed login buckets isolate callers and expire without trusting direct-host forwarded headers',async()=>{
 let now=0;const limiter=new MemoryLoginLimiter(()=>now);const a=loginBucket('secret','ip','127.0.0.1',2),b=loginBucket('secret','ip','127.0.0.2',2);
 await limiter.consume([a]);await limiter.consume([a]);await assert.rejects(limiter.consume([a]),/RATE_LIMIT/);await limiter.consume([b]);now=60000;await limiter.consume([a]);assert.ok(!a.key.includes('127.0.0.1'));
 const req={headers:{'x-forwarded-for':'8.8.8.8'},socket:{remoteAddress:'127.0.0.1'}} as unknown as IncomingMessage;assert.equal(callerAddress(req),'127.0.0.1');assert.equal(callerAddress(req,true),'8.8.8.8');
});

test('activity paging is bounded and excludes hidden registration and login rows',()=>{
 const s=fixture();s.activity=Array.from({length:151},(_,i)=>event(i));s.activity.push({...event(200),action:'LOGIN_SUCCESS'}, {...event(201),entityId:'hidden'}, {...event(202),action:'SAVE_VIEW',entityId:'alice'}, {...event(203),action:'DELETE_VIEW',entityId:'alice'});
 const q={actor:'',action:'',entity:'',search:'',since:'',offset:0,limit:50,hidden:['hidden'],matchingIds:[]};
 assert.equal(s.activity.length,155);
 const first=memoryActivityPage(s,q),second=memoryActivityPage(s,{...q,offset:50});assert.equal(first.total,151);assert.equal(first.items.length,50);assert.equal(new Set([...first.items,...second.items].map(e=>e.id)).size,100);assert.equal(publicData(s).activity.length,100);
 assert.equal(first.actions.includes('SAVE_VIEW'),false);assert.equal(first.actions.includes('DELETE_VIEW'),false);
 assert.equal(memoryActivityPage(s,{...q,search:'History 150'}).total,1);
});
