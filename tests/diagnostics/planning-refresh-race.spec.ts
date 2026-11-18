import {expect,test,type Page} from '@playwright/test';

type Outcome='visible'|'removed'|'error';
type Mode='normal'|'stale-mutant'|'loading-mutant';
type Trace={phase:string;id?:number;tag?:string;sequence?:number};
declare global {
 interface Window {
  __syntheticRefresh:{active:boolean;skipStale:boolean;skipFinally:boolean;sequence:number;events:Trace[]};
 }
}

function deferred(){
 let resolve!:()=>void;
 const promise=new Promise<void>(done=>{resolve=done;});
 return {promise,resolve};
}
async function bounded(promise:Promise<void>,label:string){
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error(`Timed out: ${label}`)),10_000);})]);}
 finally{if(timer)clearTimeout(timer);}
}

async function fixture(page:Page,mode:Mode){
 const baseURL=test.info().project.use.baseURL;
 if(typeof baseURL!=='string')throw Error('Disposable loopback URL required');
 const base=new URL(baseURL);
 if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Disposable loopback URL required');
 await page.addInitScript((variant:Mode)=>{
  const state:Window['__syntheticRefresh']=window.__syntheticRefresh={active:false,skipStale:variant==='stale-mutant',skipFinally:variant==='loading-mutant',sequence:0,events:[]};
  document.addEventListener('synthetic-refresh-trace',event=>state.events.push((event as CustomEvent<Trace>).detail));
  const original=window.fetch.bind(window);
  window.fetch=(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
   if(state.active&&url.pathname==='/api/data'&&init?.signal){
    const sequence=++state.sequence;state.events.push({phase:'requested',sequence});
    init.signal.addEventListener('abort',()=>state.events.push({phase:'aborted',sequence}),{once:true});
    const options={...init};delete options.signal;
    return original(input,options);
   }
   return original(input,init);
  };
 },mode);
 await page.routeWebSocket('**/*',socket=>socket.close());
 let loginAllowed=true;
 const denied:string[]=[];
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  const allowed=url.origin===base.origin&&(request.method()==='GET'||loginAllowed&&url.pathname==='/api/auth/demo'&&request.method()==='POST');
  if(allowed)return route.fallback();
  denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();
 });
 type Slot={tag:string;outcome:Outcome;captured:boolean;reached:ReturnType<typeof deferred>;release:ReturnType<typeof deferred>;done:ReturnType<typeof deferred>};
 const queue:Slot[]=[];
 await page.route('**/api/data',async route=>{
  const request=route.request();
  if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('unexpected aggregate request');await route.abort();return;}
  const response=await route.fetch({maxRedirects:0});
  if(!response.ok())throw Error(`Synthetic demo read failed: ${response.status()}`);
  const body=await response.json();
  const slot=queue.shift();
  const outcome=slot?.outcome??'visible';
  if(body.data){
   if(outcome==='removed')body.data.planning={templates:[],plans:[]};
   else{
    const actor=body.session.actor.id,stream=body.data.workstreams[0];
    if(!stream)throw Error('Synthetic demo requires a workstream');
    body.data.planning={templates:[],plans:[{kind:'plan',id:'race-plan',status:'DRAFT',title:'Synthetic scoped plan',version:1,startDate:'2026-11-15',dueDate:'2026-11-16',ownerId:actor,roleMembers:{},tasks:[],allocations:[],templateId:'',templateRevision:0,calendarVersion:1,projectId:'',overloadReason:'',createdBy:actor,createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z',decisionNote:'',teamId:stream.teamId,workstream:stream.id}]};
   }
  }
  if(slot)body.__syntheticTestTag=slot.tag;
  const status=outcome==='error'?503:200;
  const payload=JSON.stringify(outcome==='error'?{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic newer refresh failed'}}:body);
  if(slot){slot.captured=true;slot.reached.resolve();}
  try{
   if(slot)await bounded(slot.release.promise,`release ${slot.tag}`);
   await route.fulfill({status,contentType:'application/json',body:payload});
  }finally{slot?.done.resolve();}
 });
 function hold(tag:string,outcome:Outcome){
  const slot:Slot={tag,outcome,captured:false,reached:deferred(),release:deferred(),done:deferred()};queue.push(slot);return slot;
 }
 return {hold,denied,disableLogin:()=>{loginAllowed=false;}};
}

async function settled(page:Page,tag:string){
 await expect.poll(()=>page.evaluate(value=>{
  const events=window.__syntheticRefresh.events,entered=events.find(event=>event.phase==='entered'&&event.tag===value);
  return !!entered&&events.some(event=>event.phase==='settled'&&event.id===entered.id);
 },tag),{timeout:10_000,message:`${tag} must reach and finish the app refresh handler`}).toBe(true);
}

async function scenario(page:Page,order:'A-first'|'B-first'|'B-error',mode:Mode='normal'){
 const f=await fixture(page,mode);
 await page.goto('/projects?section=plans');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const plan=page.getByRole('heading',{name:'Synthetic scoped plan',exact:true});
 await expect(plan).toBeVisible();
 await expect(page.getByRole('button',{name:'รีเฟรช',exact:true})).toBeEnabled();
 const languageRead=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.ok());
 await page.getByRole('button',{name:'English',exact:true}).click();await languageRead;
 await expect(plan).toBeVisible();await expect(page.getByTestId('route-data-state')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
 f.disableLogin();await page.evaluate(()=>{window.__syntheticRefresh.active=true;window.__syntheticRefresh.events=[];window.__syntheticRefresh.sequence=0;});
 const a=f.hold('A','visible');let b:ReturnType<typeof f.hold>|undefined;
 try{
  await page.getByRole('button',{name:'Refresh',exact:true}).click();await bounded(a.reached.promise,'A capture');
  await expect(plan).not.toBeVisible();await expect(page.getByRole('button',{name:'New blank plan',exact:true})).not.toBeVisible();
  b=f.hold('B',order==='B-error'?'error':'removed');
  await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await bounded(b.reached.promise,'B capture');
  await expect.poll(()=>page.evaluate(()=>window.__syntheticRefresh.events.some(event=>event.phase==='aborted'&&event.sequence===1))).toBe(true);
  const loading=page.getByTestId('route-data-state');
  await expect(loading).toContainText('กำลังโหลดข้อมูล');await expect(plan).not.toBeVisible();
  if(order==='A-first'){
   a.release.resolve();await bounded(a.done.promise,'A response');await settled(page,'A');
   if(mode==='loading-mutant')await expect(loading).not.toContainText('กำลังโหลดข้อมูล');
   else await expect(loading).toContainText('กำลังโหลดข้อมูล');
   await expect(plan).not.toBeVisible();b.release.resolve();await bounded(b.done.promise,'B response');await settled(page,'B');
  }else{
   b.release.resolve();await bounded(b.done.promise,'B response');
   if(order==='B-error')await expect(loading).toContainText('Synthetic newer refresh failed');
   else{await settled(page,'B');await expect(loading).toHaveCount(0);await expect(page.getByRole('heading',{name:'ยังไม่มีแผนโปรเจกต์ในมุมมองนี้',exact:true})).toBeVisible();}
   a.release.resolve();await bounded(a.done.promise,'A response');await settled(page,'A');
  }
  if(mode==='stale-mutant')await expect(plan).toBeVisible();
  else{
   await expect(plan).not.toBeVisible();
   if(order==='B-error')await expect(loading).toContainText('Synthetic newer refresh failed');
   else{await expect(loading).toHaveCount(0);await expect(page.getByRole('heading',{name:'ยังไม่มีแผนโปรเจกต์ในมุมมองนี้',exact:true})).toBeVisible();}
  }
  expect(f.denied).toEqual([]);
 }finally{
  a.release.resolve();b?.release.resolve();
  const captured=[a,b].filter((slot):slot is NonNullable<typeof slot>=>!!slot&&slot.captured);
  await bounded(Promise.all(captured.map(slot=>slot.done.promise)).then(()=>{}),'drain captured responses');
 }
}

test('old success cannot clear loading while a newer refresh is held',async({page})=>scenario(page,'A-first'));
test('old success cannot restore a removed plan after a newer success',async({page})=>scenario(page,'B-first'));
test('old success cannot replace a newer refresh error',async({page})=>scenario(page,'B-error'));
test('negative control exposes stale data when its guard is removed in the synthetic copy',async({page})=>scenario(page,'B-first','stale-mutant'));
test('negative control clears loading when its guard is removed in the synthetic copy',async({page})=>scenario(page,'A-first','loading-mutant'));
