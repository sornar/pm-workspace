const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function adapter(capabilities){
 const session={actor:{id:'alice',name:'Synthetic',role:'MEMBER'},workspaceId:'fixture',csrf:'fixture-csrf',...(capabilities===undefined?{}:{kpiCapabilities:capabilities})};
 let denied=false;
 const fetch=async()=>denied?{status:403,ok:false,json:async()=>({error:{code:'FORBIDDEN'}})}:{status:200,ok:true,json:async()=>session};
 const sandbox={fetch};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-auth.js'),'utf8'),sandbox);
 return {auth:sandbox.SmartKpiAuth,deny:()=>{denied=true;}};
}
const flags=context=>({create:context.canCreateKpis,edit:context.canEditKpis,remove:context.canDeleteKpis,readRecovery:context.canReadKpiRecovery,manageRecovery:context.canManageKpiRecovery,manageUsers:context.canManageUsers});
test('KPI adapter uses server-derived capabilities independent of legacy role',async()=>{
 const h=adapter({version:1,canMutate:true,canReadRecovery:true,canManageRecovery:true});const context=await h.auth.initialize();
 assert.deepEqual(flags(context),{create:true,edit:true,remove:true,readRecovery:true,manageRecovery:true,manageUsers:false});assert.equal(context.authority,'MEMBER');
});
test('missing, malformed or inconsistent capability objects fail closed',async()=>{
 for(const value of [undefined,null,{},[],{version:2,canMutate:true,canReadRecovery:true,canManageRecovery:true},
  {version:1,canMutate:'true',canReadRecovery:true,canManageRecovery:true},
  {version:1,canMutate:true,canReadRecovery:false,canManageRecovery:false},
  {version:1,canMutate:false,canReadRecovery:false,canManageRecovery:true}]){
  const context=await adapter(value).auth.initialize();
  assert.deepEqual(flags(context),{create:false,edit:false,remove:false,readRecovery:false,manageRecovery:false,manageUsers:false});
 }
});
test('FORBIDDEN still invalidates the local KPI context',async()=>{
 const h=adapter({version:1,canMutate:true,canReadRecovery:true,canManageRecovery:true});await h.auth.initialize();h.deny();
 await assert.rejects(h.auth.request('/api/kpi/records'),/AUTH_REQUIRED/);assert.equal(h.auth.getContext(),null);
});

test('refresh updates server-derived capabilities and notifies only when the session changes',async()=>{
 let value={actor:{id:'alice',name:'Synthetic',role:'MEMBER'},workspaceId:'fixture',csrf:'fixture-csrf',kpiScopeStamp:'a'.repeat(64),kpiCapabilities:{version:1,canMutate:true,canReadRecovery:true,canManageRecovery:true}};
 const sandbox={fetch:async()=>({status:200,ok:true,json:async()=>value})};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-auth.js'),'utf8'),sandbox);
 const auth=sandbox.SmartKpiAuth,seen=[];auth.onChange(event=>seen.push(event));await auth.initialize();const first=auth.getGeneration();
 await auth.refresh();assert.equal(auth.getGeneration(),first);assert.equal(seen.length,1);
 value={...value,kpiCapabilities:{version:1,canMutate:false,canReadRecovery:false,canManageRecovery:false}};
 await auth.refresh();assert.equal(auth.getGeneration(),first+1);assert.equal(seen.length,2);
 assert.equal(auth.getContext().canReadKpiRecovery,false);assert.equal(auth.getContext().canCreateKpis,false);
});

test('refresh notifies on a changed read scope even when mutation flags are unchanged',async()=>{
 let value={actor:{id:'alice',name:'Synthetic',role:'MEMBER'},workspaceId:'fixture',csrf:'fixture-csrf',kpiScopeStamp:'a'.repeat(64),kpiCapabilities:{version:1,canMutate:false,canReadRecovery:false,canManageRecovery:false}};
 const sandbox={fetch:async()=>({status:200,ok:true,json:async()=>value})};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-auth.js'),'utf8'),sandbox);
 const auth=sandbox.SmartKpiAuth;await auth.initialize();const previous=auth.getGeneration();
 value={...value,kpiScopeStamp:'b'.repeat(64)};await auth.refresh();
 assert.equal(auth.getGeneration(),previous+1);
});

test('missing read-scope stamps force a refresh event instead of trusting stale visibility',async()=>{
 const value={actor:{id:'alice',name:'Synthetic',role:'MEMBER'},workspaceId:'fixture',csrf:'fixture-csrf',kpiCapabilities:{version:1,canMutate:false,canReadRecovery:false,canManageRecovery:false}};
 const sandbox={fetch:async()=>({status:200,ok:true,json:async()=>value})};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-auth.js'),'utf8'),sandbox);
 const auth=sandbox.SmartKpiAuth;await auth.initialize();const previous=auth.getGeneration();await auth.refresh();
 assert.equal(auth.getGeneration(),previous+1);
});

test('a delayed session refresh cannot restore a context that was invalidated while it waited',async()=>{
 const session={actor:{id:'alice',name:'Synthetic',role:'MEMBER'},workspaceId:'fixture',csrf:'fixture-csrf',kpiCapabilities:{version:1,canMutate:true,canReadRecovery:true,canManageRecovery:true}};
 let release,call=0;const delayed=new Promise(resolve=>{release=resolve;});
 const sandbox={fetch:async()=>({status:200,ok:true,json:async()=>++call===1?session:delayed})};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','pm-auth.js'),'utf8'),sandbox);
 const auth=sandbox.SmartKpiAuth;await auth.initialize();const refresh=auth.refresh();auth.invalidate();release(session);
 await assert.rejects(refresh,/changed/i);assert.equal(auth.getContext(),null);
});
