const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function harness(sharedMap){
 const map=sharedMap??new Map(),calls=[];let listener,context=null,generation=0,handler=async()=>{throw Error('unexpected request');};
 let lock=async(_key,fn)=>fn(),removeMode='',readFails=false,readOnce=false,markerReadFailure=false,failPendingWrite=false,requestNumber=0;
 const element=()=>({dataset:{},textContent:'',children:[],handlers:{},classList:{contains:()=>false,toggle:()=>{},add:()=>{}},append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},setAttribute:()=>{},addEventListener(name,fn){this.handlers[name]=fn;},querySelector:()=>null,querySelectorAll:()=>[],remove:()=>{},close:()=>{},showModal:()=>{},style:{setProperty:()=>{},removeProperty:()=>{}}});
 let readOnly=false;const status=element(),body=element();body.classList.toggle=(name,value)=>{if(name==='kpi-readonly')readOnly=value;};
 const document={body,createElement:element,getElementById:id=>id==='kpiRecoveryStatus'?status:null,querySelector:()=>element(),querySelectorAll:()=>[],addEventListener:()=>{}};
 const localStorage={getItem:key=>{if(readOnce){readOnce=false;throw Error('read blocked after removal');}if(readFails)throw Error('read blocked');return map.get(key)??null;},setItem:(key,value)=>{if(failPendingWrite&&key.startsWith('pm-journal-sidecar:v2:')&&JSON.parse(value).state==='pending'){failPendingWrite=false;throw Error('Synthetic sidecar write failure');}map.set(key,value);if(markerReadFailure&&key.startsWith('pm-journal-sidecar:v2:')&&JSON.parse(value).state==='shape-acknowledged'){markerReadFailure=false;readFails=true;}},removeItem:key=>{if(removeMode==='throw')throw Error('remove blocked');if(removeMode!=='ignore')map.delete(key);if(removeMode==='readOnce'){readOnce=true;removeMode='';}else if(removeMode==='readUntilReset'){readFails=true;removeMode='';}}};
 const auth={onChange:fn=>{listener=fn;},getContext:()=>context,getGeneration:()=>generation,request:async(url,options)=>{calls.push({url,options});return handler(url,options);}};
 const sandbox={document,localStorage,location:{origin:'http://local'},navigator:{onLine:true,locks:{request:(...args)=>lock(...args)}},SmartKpiAuth:auth,crypto:{randomUUID:()=> 'request-'+String(++requestNumber).padStart(4,'0')},window:{addEventListener:()=>{}},loadKpiData:async()=>{},refreshUi:()=>{},closeModal:()=>{},closeDeleteModal:()=>{},structuredClone,Blob,URL,setTimeout,console};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-operations.js'),'utf8'),sandbox);
 const setActor=(id,workspaceId='workspace')=>{context=id?{id,workspaceId}:null;generation++;listener({context,generation});};
 setActor('alice');
 const key=id=>`pm:kpi:pending:http://local:workspace:${id}`;
 return {api:sandbox.SmartKpiOperations,map,calls,key,setActor,readOnly:()=>readOnly,statusText:()=>status.children[0]?.textContent,clickRecovery:()=>status.children.find(node=>node.textContent==='Check outcome').handlers.click(),setHandler:fn=>{handler=fn;},setLock:fn=>{lock=fn;},setRemoveMode:mode=>{removeMode=mode;},setReadFails:value=>{readFails=value;},failMarkerRead:()=>{markerReadFailure=true;},failNextPending:()=>{failPendingWrite=true;}};
}
const revision='a'.repeat(64);
const cases=[
 {name:'save',command:{type:'save',rows:[{id:2},{id:1}]},valid:[{id:1,revision},{id:2,revision}],invalid:[{id:1,revision},{id:3,revision}]},
 {name:'delete',command:{type:'delete',ids:[1]},valid:{ok:true},invalid:{ok:false}},
 {name:'restore',command:{type:'restore',id:1},valid:{id:1,revision},invalid:{id:2,revision}},
 {name:'previewImport',command:{type:'previewImport',rows:[{},{}]},valid:{id:'request-0001',actorId:'alice',rows:[{status:'invalid'},{status:'ready'}]},invalid:{id:'other',actorId:'alice',rows:[{},{}]}},
 {name:'applyImportRow',command:{type:'applyImportRow',importId:'import-001',index:1},valid:{line:3,status:'skipped'},invalid:{line:2,status:'skipped'}},
 {name:'previewUndo',command:{type:'previewUndo',importId:'import-001'},valid:{id:'import-001',actorId:'another',rows:[{undoEligible:false}]},invalid:{id:'wrong',rows:[]}},
 {name:'undoImportRow',command:{type:'undoImportRow',importId:'import-001',index:0},valid:{line:2,undone:true,undoStatus:'undone'},invalid:{line:3,undone:true}}
];
for(const item of cases){
 test(`${item.name}: valid result succeeds; mismatched result preserves its journal`,async()=>{
  const good=harness();good.setHandler(async()=>item.valid);
  assert.deepEqual(JSON.parse(JSON.stringify(await good.api.command(item.command))),item.valid);assert.equal(good.map.has(good.key('alice')),false);
  const bad=harness();bad.setHandler(async()=>item.invalid);
  await assert.rejects(bad.api.command(item.command));assert.equal(JSON.parse(bad.map.get(bad.key('alice'))).requestId,'request-0001');
 });
 test(`${item.name}: completed outcome requires a matching result and never reposts`,async()=>{
  for(const [result,shouldClear] of [[item.valid,true],[item.invalid,false]]){
   const h=harness(),envelope={requestId:'request-0001',command:item.command};h.map.set(h.key('alice'),JSON.stringify(envelope));h.setActor('alice');h.setHandler(async()=>({status:'completed',result}));
   await h.api.recover();assert.equal(h.map.has(h.key('alice')),!shouldClear);assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/outcome/);
  }
 });
}

test('malformed acknowledgements and outcome status stay pending without replay',async()=>{
 for(const value of [null,{},[]]){const h=harness();h.setHandler(async()=>value);await assert.rejects(h.api.command({type:'delete',ids:[1]}));assert.ok(h.map.has(h.key('alice')));}
 for(const value of [null,{},[],{status:'unknown'},{status:'completed'}]){
  const h=harness();h.map.set(h.key('alice'),JSON.stringify({requestId:'request-0001',command:{type:'delete',ids:[1]}}));h.setActor('alice');h.setHandler(async()=>value);await h.api.recover();assert.ok(h.map.has(h.key('alice')));assert.equal(h.calls.length,1);
 }
});

test('forbidden outcome holds the original KPI request until access is restored',async()=>{
 const h=harness(),entry={requestId:'request-0001',command:{type:'delete',ids:[1]}};
 h.map.set(h.key('alice'),JSON.stringify(entry));h.setActor('alice');
 h.setHandler(async()=>{const error=Error('Forbidden');error.status=403;error.code='FORBIDDEN';throw error;});
 await h.api.recover();
 assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))),entry);assert.equal(h.readOnly(),true);
 assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/outcome.*request-0001/);
 assert.equal(h.calls.some(call=>call.url.includes('/commands')),false);
 h.setHandler(async url=>{assert.match(url,/outcome.*request-0001/);return {status:'completed',result:{ok:true}};});
 await h.api.recover();
 assert.equal(h.calls.length,2);assert.match(h.calls[1].url,/outcome.*request-0001/);
 assert.equal(h.calls.some(call=>call.url.includes('/commands')),false);
 assert.equal(h.map.has(h.key('alice')),false);assert.equal(h.readOnly(),false);
});

test('unfinished retries the original ID; a definite later rejection retains an uncertain journal',async()=>{
 const h=harness(),entry={requestId:'request-0001',command:{type:'delete',ids:[1]}};h.map.set(h.key('alice'),JSON.stringify(entry));h.setActor('alice');
 h.setHandler(async url=>{if(url.includes('/outcome'))return {status:'unfinished'};const error=Error('rejected');error.status=409;error.outcome='not_committed';throw error;});
 await h.api.recover();assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))),entry);assert.equal(JSON.parse(h.calls[1].options.body).requestId,entry.requestId);
 const good=harness();good.map.set(good.key('alice'),JSON.stringify(entry));good.setActor('alice');good.setHandler(async url=>url.includes('/outcome')?{status:'unfinished'}:{ok:true});await good.api.recover();assert.equal(good.map.has(good.key('alice')),false);assert.equal(JSON.parse(good.calls[1].options.body).requestId,entry.requestId);
 const first=harness();first.setHandler(async()=>{const error=Error('rejected');error.status=409;error.outcome='not_committed';throw error;});await assert.rejects(first.api.command(entry.command));assert.equal(first.map.has(first.key('alice')),false);assert.equal(first.readOnly(),false);
});

test('KPI adopts a legacy pending envelope before retrying, or refuses to dispatch if adoption fails',async()=>{
 for(const mode of ['available','blocked']){
  const h=harness(),entry={requestId:'legacy-request-0001',command:{type:'delete',ids:[1]}},side='pm-journal-sidecar:v2:'+encodeURIComponent(h.key('alice'));
  h.map.set(h.key('alice'),JSON.stringify(entry));h.setActor('alice');if(mode==='blocked')h.failNextPending();
  h.setHandler(async(url,options)=>{if(url.includes('/outcome'))return {status:'unfinished'};
   assert.deepEqual(JSON.parse(options.body),entry);assert.deepEqual(JSON.parse(h.map.get(side)),{version:2,state:'pending',envelope:entry});return {ok:true};});
  await h.api.recover();
  if(mode==='blocked'){assert.equal(h.calls.length,1);assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))),entry);assert.equal(h.readOnly(),true);}
  else{assert.equal(h.calls.length,2);assert.equal(h.readOnly(),false);}
 }
});

test('throwing and silent storage removal failures preserve read-only recovery',async()=>{
 for(const mode of ['throw','ignore']){const h=harness();h.setRemoveMode(mode);h.setHandler(async()=>({ok:true}));await assert.rejects(h.api.command({type:'delete',ids:[1]}));assert.ok(h.map.has(h.key('alice')));await assert.rejects(h.api.command({type:'delete',ids:[2]}));assert.equal(h.calls.length,1);}
});

test('actor changed while a lock is queued never dispatches for the new actor',async()=>{
 const h=harness();let release;const gate=new Promise(resolve=>{release=resolve;});h.setLock(async(_key,fn)=>{await gate;return fn();});
 const writing=h.api.command({type:'delete',ids:[1]});h.setActor('bob');release();await assert.rejects(writing);assert.equal(h.calls.length,0);assert.equal(h.map.size,0);
});

test('actor changed during POST or outcome cannot clear either journal',async()=>{
 for(const kind of ['post','outcome']){
  const h=harness(),alice={requestId:'request-0001',command:{type:'delete',ids:[1]}},bob={requestId:'bob-request',command:{type:'delete',ids:[2]}};
  if(kind==='outcome'){h.map.set(h.key('alice'),JSON.stringify(alice));h.setActor('alice');}
  let release;const gate=new Promise(resolve=>{release=resolve;});h.setHandler(async()=>gate);
  const work=kind==='post'?h.api.command(alice.command):h.api.recover();await Promise.resolve();await Promise.resolve();
  h.map.set(h.key('bob'),JSON.stringify(bob));h.setActor('bob');release(kind==='post'?{ok:true}:{status:'completed',result:{ok:true}});
  if(kind==='post')await assert.rejects(work);else await work;
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))),alice);assert.deepEqual(JSON.parse(h.map.get(h.key('bob'))),bob);
 }
});

test('storage read failure blocks writes before dispatch',async()=>{
 const h=harness();h.setReadFails(true);await assert.rejects(h.api.command({type:'delete',ids:[1]}),/read blocked/);assert.equal(h.calls.length,0);assert.equal(h.readOnly(),true);
});

test('result checks reject missing revisions, duplicate IDs, and the wrong import owner or row count',async()=>{
 const invalid=[
  {command:{type:'save',rows:[{}]},result:[{revision}]},
  {command:{type:'save',rows:[]},result:[]},
  {command:{type:'save',rows:[{id:1},{id:2}]},result:[{id:1,revision},{id:2,revision:'bad'}]},
  {command:{type:'save',rows:[{id:1},{id:2}]},result:[{id:1,revision},{id:1,revision}]},
  {command:{type:'restore',id:1},result:{id:1,revision:null}},
  {command:{type:'restore'},result:{revision}},
  {command:{type:'previewUndo'},result:{rows:[]}},
  {command:{type:'applyImportRow',index:-1},result:{line:1}},
  {command:{type:'previewImport',rows:[{},{}]},result:{id:'request-0001',actorId:'bob',rows:[{},{}]}},
  {command:{type:'previewImport',rows:[{},{}]},result:{id:'request-0001',actorId:'alice',rows:[{}]}}
 ];
 for(const item of invalid){const h=harness();h.setHandler(async()=>item.result);await assert.rejects(h.api.command(item.command));assert.ok(h.map.has(h.key('alice')));}
});

test('a replacement journal is not removed by an older in-flight response',async()=>{
 const h=harness();let release;const gate=new Promise(resolve=>{release=resolve;});h.setHandler(async()=>gate);
 const work=h.api.command({type:'delete',ids:[1]});await Promise.resolve();await Promise.resolve();
 const replacement={requestId:'replacement-0001',command:{type:'delete',ids:[2]}};h.map.set(h.key('alice'),JSON.stringify(replacement));release({ok:true});
 await assert.rejects(work);assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))),replacement);assert.equal(h.readOnly(),true);
});

test('an old recovery button cannot replace the new account status after a queued lock',async()=>{
 const h=harness();h.map.set(h.key('alice'),JSON.stringify({requestId:'request-0001',command:{type:'delete',ids:[1]}}));h.setActor('alice');
 let release;const gate=new Promise(resolve=>{release=resolve;});h.setLock(async(_key,fn)=>{await gate;return fn();});
 const work=h.clickRecovery();h.setActor('bob');const before=h.statusText();release();await work;assert.equal(h.statusText(),before);assert.equal(h.calls.length,0);assert.ok(h.map.has(h.key('alice')));
});

for(const mode of ['readOnce','readUntilReset'])test(`post-removal ${mode} retains the original KPI request for recovery`,async()=>{
 const h=harness();h.setRemoveMode(mode);h.setHandler(async url=>url.includes('/outcome')?{status:'completed',result:{ok:true}}:{ok:true});
 await assert.rejects(h.api.command({type:'delete',ids:[1]}));assert.equal(h.readOnly(),true);
 if(mode==='readOnce')assert.equal(JSON.parse(h.map.get(h.key('alice'))).requestId,'request-0001');
 else{assert.equal(h.map.has(h.key('alice')),false);h.setReadFails(false);}
 await h.api.recover();assert.equal(h.map.has(h.key('alice')),false);assert.equal(h.calls.length,2);assert.match(h.calls[1].url,/outcome.*request-0001/);assert.equal(h.readOnly(),false);
});

test('a stale KPI recovery control checks the original ID after another tab removes the journal',async()=>{
 const h=harness(),entry={requestId:'original-0001',command:{type:'delete',ids:[1]}};h.map.set(h.key('alice'),JSON.stringify(entry));h.setActor('alice');h.map.delete(h.key('alice'));
 h.setHandler(async url=>url.includes('/outcome')?{status:'completed',result:{ok:true}}:{ok:true});await h.api.recover();
 assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/outcome.*original-0001/);assert.equal(h.map.has(h.key('alice')),false);
});

test('a volatile KPI request stays scoped to its original actor through a session switch',async()=>{
 const h=harness();h.setRemoveMode('readUntilReset');h.setHandler(async url=>url.includes('/outcome')?{status:'completed',result:{ok:true}}:{ok:true});
 await assert.rejects(h.api.command({type:'delete',ids:[1]}));h.setActor('bob');h.setReadFails(false);h.setActor('alice');await h.api.recover();
 assert.equal(h.calls.length,2);assert.match(h.calls[1].url,/outcome.*request-0001/);assert.equal(h.map.has(h.key('bob')),false);
});

test('KPI reload retains the original request after primary deletion and failed readback',async()=>{
 const shared=new Map(),first=harness(shared);first.setRemoveMode('readUntilReset');
 first.setHandler(async()=>({ok:true}));await assert.rejects(first.api.command({type:'delete',ids:[1]}));
 assert.equal(shared.has(first.key('alice')),false);
 const reloaded=harness(shared);reloaded.setHandler(async url=>url.includes('/outcome')?{status:'completed',result:{ok:true}}:{ok:true});
 assert.equal(reloaded.readOnly(),true);
 await assert.rejects(reloaded.api.command({type:'delete',ids:[2]}),/previous|pending|outcome/i);
 assert.equal(reloaded.calls.length,0);
 await reloaded.api.recover();assert.equal(reloaded.calls.length,1);assert.match(reloaded.calls[0].url,/outcome.*request-0001/);
 assert.equal(reloaded.readOnly(),false);
});

test('KPI does not repost or reclassify a marker whose readback failed',async()=>{
 const h=harness();h.failMarkerRead();h.setHandler(async()=>({ok:true}));
 await assert.rejects(h.api.command({type:'delete',ids:[1]}));assert.equal(h.readOnly(),true);
 h.setReadFails(false);await h.api.recover();
 assert.equal(h.calls.filter(call=>call.url.includes('/commands')).length,1);
 assert.equal(h.calls.filter(call=>call.url.includes('/outcome')).length,0);assert.equal(h.readOnly(),false);
 const marker=JSON.parse(h.map.get('pm-journal-sidecar:v2:'+encodeURIComponent(h.key('alice'))));
 assert.deepEqual(marker,{version:2,state:'shape-acknowledged',requestId:'request-0001'});
});

test('KPI corrupt sidecar blocks writes rather than clearing it',async()=>{
 const h=harness(),side='pm-journal-sidecar:v2:'+encodeURIComponent(h.key('alice'));h.map.set(side,'{broken');h.setActor('alice');
 assert.equal(h.readOnly(),true);await assert.rejects(h.api.command({type:'delete',ids:[1]}));
 assert.equal(h.calls.length,0);assert.equal(h.map.get(side),'{broken');
});

test('KPI can recover an unsent request when a previous marker remains',async()=>{
 const h=harness();h.setHandler(async url=>url.includes('/outcome')?{status:'unfinished'}:{ok:true});
 await h.api.command({type:'delete',ids:[1]});h.failNextPending();
 await assert.rejects(h.api.command({type:'delete',ids:[2]}),/Synthetic sidecar write failure/);assert.equal(h.calls.length,1);
 await h.api.recover();assert.equal(h.calls.length,3);assert.match(h.calls[1].url,/outcome.*request-0002/);
 assert.equal(JSON.parse(h.calls[2].options.body).requestId,'request-0002');assert.equal(h.readOnly(),false);
});
