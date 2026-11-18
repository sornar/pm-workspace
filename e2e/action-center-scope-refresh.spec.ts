import path from 'node:path';
import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type {ActionItem,ActionPage} from '../src/domain/action-center';

declare global {interface Window {__syntheticScopeTrace:string[]}}
const item:ActionItem={id:'old-action',kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:'Synthetic previous action',summary:'Synthetic review',entityId:'old-action',ownerId:'synthetic-owner',href:'/reviews'};
const result=(visible:boolean,title:string):ActionPage=>({items:visible?[{...item,title}]:[],nextCursor:null,counts:{all:visible?1:0,task:visible?1:0,fte:0,governance:0,access:0}});

async function fixture(page:Page,ignoreAbort=false){
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo URL required');
 const base=new URL(baseURL);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
 const denied:string[]=[];let visible=true,actionReads=0,sessionRejected=false,title='Synthetic previous action',member='Synthetic previous name';
 let next:{reached:()=>void;wait:Promise<void>;status:200|401|403|503;tag?:string}|null=null;
 let nextAction:{reached:()=>void;wait:Promise<void>;tag?:string}|null=null;
 let nextNames:{reached:()=>void;wait:Promise<void>;tag?:string}|null=null;
 if(ignoreAbort)await page.addInitScript(()=>{
  window.__syntheticScopeTrace=[];const original=window.fetch.bind(window);
  window.fetch=async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
   if((url.pathname==='/api/bootstrap'||url.pathname==='/api/actions'||url.pathname==='/api/task-context')&&init?.signal){
    const options={...init};delete options.signal;const response=await original(input,options),parse=response.json.bind(response);
    response.json=async()=>{const body=await parse();if(body&&typeof body.__syntheticScopeTag==='string')window.__syntheticScopeTrace.push(body.__syntheticScopeTag);return body;};
    return response;
   }
   return original(input,init);
  };
 });
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  const allowed=url.origin===base.origin&&(request.method()==='GET'||['/api/auth/demo','/api/auth/logout'].includes(url.pathname)&&request.method()==='POST');
  if(allowed)return route.fallback();denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();
 });
 await page.route('**/api/bootstrap',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected bootstrap request');await route.abort();return;}
  const response=await route.fetch({maxRedirects:0});const current=next;next=null;
  if(current){current.reached();await current.wait;if(current.status!==200){if(current.status===401||current.status===403)sessionRejected=true;await route.fulfill({status:current.status,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic scope refresh failed'}}});return;}}
  if(current?.tag){const body=await response.json();body.__syntheticScopeTag=current.tag;if(current.tag==='old-bootstrap')body.session.actor.name='Synthetic stale actor';if(current.tag==='limited-scope')body.actorScope.capabilities=[];await route.fulfill({response,json:body});return;}
  await route.fulfill({response});
 });
 await page.route('**/api/auth/status',route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected auth status request');return route.abort();}
  return sessionRejected?route.fulfill({status:401,json:{error:{code:'SYNTHETIC_UNAUTHENTICATED',message:'Synthetic session ended'}}}):route.fallback();
 });
 await page.route('**/api/task-context',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected context request');return route.abort();}
  const body={members:[{id:'synthetic-owner',name:member}],projects:[]},current=nextNames;nextNames=null;if(current){current.reached();await current.wait;}
  return route.fulfill({status:200,json:current?.tag?{...body,__syntheticScopeTag:current.tag}:body});
 });
 await page.route('**/api/actions?*',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected actions request');return route.abort();}
  actionReads++;const response=result(visible,title),current=nextAction;nextAction=null;if(current){current.reached();await current.wait;}
  return route.fulfill({status:200,json:current?.tag?{...response,__syntheticScopeTag:current.tag}:response});
 });
 function hold(status:200|401|403|503=200,tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});next={reached,wait,status,tag};return {request,release};}
 function holdActions(tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});nextAction={reached,wait,tag};return {request,release};}
 function holdNames(tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});nextNames={reached,wait,tag};return {request,release};}
 return {hold,holdActions,holdNames,remove:()=>{visible=false;},fresh:()=>{visible=true;title='Synthetic fresh action';member='Synthetic fresh name';},reads:()=>actionReads,denied};
}
async function login(page:Page,language:'en'|'th'='en'){
 await page.addInitScript(value=>localStorage.setItem('pm-language',value),language);await page.goto('/actions?category=task');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toBeVisible();
 await expect(page.getByRole('button',{name:language==='th'?'รีเฟรช':'Refresh',exact:true})).toBeEnabled();
}
async function checkScopeA11y(page:Page){const result=await new AxeBuilder({page}).include('[data-testid="action-scope-state"]').analyze();expect(result.violations.filter(row=>row.impact==='critical'||row.impact==='serious')).toEqual([]);}

test('old actions are hidden while the shell refreshes scope',async({page})=>{
 const f=await fixture(page);await login(page);const old=page.getByRole('heading',{name:'Synthetic previous action'});
 const gate=f.hold(),next=f.holdActions();f.remove();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 try{
  await expect(old).not.toBeVisible();await expect(page.getByRole('link',{name:'Open',exact:true})).not.toBeVisible();
  const bounds=await page.getByTestId('action-scope-state').boundingBox();expect(bounds).not.toBeNull();expect(bounds!.height).toBeLessThan(400);
  await checkScopeA11y(page);
  if(process.env.ACTION_SCOPE_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.ACTION_SCOPE_SCREENSHOT_DIR,'action-scope-pending.png'),animations:'disabled'});
 }finally{gate.release();}
 try{await next.request;await expect(old).not.toBeVisible();}finally{next.release();}
 await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();expect(new URL(page.url()).searchParams.get('category')).toBe('task');expect(f.denied).toEqual([]);
});

test('mobile Thai scope status remains visible without horizontal overflow',async({page})=>{
 await page.setViewportSize({width:320,height:800});const f=await fixture(page);await login(page,'th');const gate=f.hold();f.remove();
 await page.getByRole('button',{name:'รีเฟรช',exact:true}).click();await gate.request;
 try{
  const status=page.getByTestId('action-scope-state');await expect(status).toContainText('กำลังตรวจสอบรายการที่คุณเข้าถึงได้');
  const bounds=await status.boundingBox();expect(bounds).not.toBeNull();expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(800);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await checkScopeA11y(page);
  if(process.env.ACTION_SCOPE_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.ACTION_SCOPE_SCREENSHOT_DIR,'action-scope-pending-320-th.png'),animations:'disabled'});
 }finally{gate.release();}
 await expect(page.getByRole('heading',{name:'ไม่มีรายการในหมวดนี้'})).toBeVisible();expect(f.denied).toEqual([]);
});

test('a changed capability snapshot does not retain old controls',async({page})=>{
 const f=await fixture(page);await login(page);await expect(page.getByRole('button',{name:/^Access/})).toBeVisible();
 const gate=f.hold(200,'limited-scope');f.remove();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 try{await expect(page.getByRole('heading',{name:'Synthetic previous action'})).not.toBeVisible();}finally{gate.release();}
 await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();await expect(page.getByRole('button',{name:/^Access/})).toHaveCount(0);await expect(page.getByRole('button',{name:/^Governance/})).toHaveCount(0);
});

test('a failed scope refresh does not redisplay old actions and can be retried',async({page})=>{
 const f=await fixture(page);await login(page);const old=page.getByRole('heading',{name:'Synthetic previous action'});
 const gate=f.hold(503);f.remove();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;gate.release();
 await expect(page.locator('.global-error')).toContainText('Synthetic scope refresh failed');await expect(old).not.toBeVisible();await checkScopeA11y(page);
 await page.getByTestId('action-scope-state').getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();expect(f.denied).toEqual([]);
});

for(const status of [401,403] as const)test(`scope refresh ${status} retains existing authentication handling`,async({page})=>{
 const f=await fixture(page);await login(page);const gate=f.hold(status);await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;gate.release();
 await expect(page.getByRole('heading',{name:'Synthetic previous action'})).not.toBeVisible();await expect(page.getByRole('button',{name:/Pakkad · Demo PM/})).toBeVisible();expect(f.denied).toEqual([]);
});

test('focus moves from a removed action to scope status and then the fresh action status',async({page})=>{
 const f=await fixture(page);await login(page);const open=page.getByRole('link',{name:'Open',exact:true});await open.focus();
 const gate=f.hold(),next=f.holdActions();f.remove();await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate((button:HTMLButtonElement)=>button.click());await gate.request;
 try{await expect(page.getByTestId('action-scope-state')).toBeFocused();}finally{gate.release();}
 try{await next.request;await expect(page.locator('.action-center > p[role="status"]')).toBeFocused();}finally{next.release();}
 await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();
});

test('scope completion does not move focus after the user moves elsewhere',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('link',{name:'Open',exact:true}).focus();
 const gate=f.hold();f.remove();await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate((button:HTMLButtonElement)=>button.click());await gate.request;
 try{await expect(page.getByTestId('action-scope-state')).toBeFocused();await page.getByRole('button',{name:'English',exact:true}).focus();}finally{gate.release();}
 await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();await expect(page.getByRole('button',{name:'English',exact:true})).toBeFocused();
});

test('navigation after a failed refresh obtains a new scope instead of reusing old actions',async({page})=>{
 const f=await fixture(page);await login(page);const gate=f.hold(503);f.remove();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;gate.release();
 await expect(page.locator('.global-error')).toContainText('Synthetic scope refresh failed');await expect(page.getByTestId('action-scope-state')).toBeVisible();
 await page.getByTestId('desktop-sidebar').locator('a[href="/portfolio"]').evaluate((link:HTMLAnchorElement)=>link.click());await expect(page).toHaveURL(/\/portfolio/);
 await page.getByTestId('desktop-sidebar').locator('a[href="/actions"]').evaluate((link:HTMLAnchorElement)=>link.click());
 await expect(page.getByRole('heading',{name:'No actions need attention'})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toHaveCount(0);
});

test('two successful refreshes in the same timestamp still reread actions',async({page})=>{
 const f=await fixture(page);await login(page);await page.evaluate(()=>{Date.prototype.toISOString=function(){return '2026-11-15T00:00:00.000Z';};});
 let before=f.reads();await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect.poll(f.reads).toBeGreaterThan(before);
 await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toBeVisible();
 before=f.reads();await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect.poll(f.reads).toBeGreaterThan(before);
 await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toBeVisible();
});

for(const order of ['old-first','new-first'] as const)test(`overlapping bootstrap ignores the old response: ${order}`,async({page})=>{
 const f=await fixture(page,true);await login(page);const old=f.hold(200,'old-bootstrap');await page.getByRole('button',{name:'Refresh',exact:true}).click();await old.request;
 const fresh=f.hold();f.remove();await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await fresh.request;
 try{
  if(order==='old-first'){
   old.release();await expect.poll(()=>page.evaluate(()=>window.__syntheticScopeTrace)).toContain('old-bootstrap');
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await expect(page.getByTestId('action-scope-state')).toBeVisible();
   await expect(page.getByRole('heading',{name:'Synthetic previous action'})).not.toBeVisible();
  }
  fresh.release();await expect(page.getByRole('heading',{name:'ไม่มีรายการในหมวดนี้'})).toBeVisible();
  if(order==='new-first'){old.release();await expect.poll(()=>page.evaluate(()=>window.__syntheticScopeTrace)).toContain('old-bootstrap');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
  await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');await expect(page.locator('.sidebar-identity')).not.toContainText('Synthetic stale actor');
  await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();fresh.release();}
});

test('an old action read that ignores abort cannot restore rows after refresh',async({page})=>{
 const f=await fixture(page,true);await login(page);const old=f.holdActions('old-actions');await page.getByRole('button',{name:/^FTE/}).click();await old.request;
 f.remove();await page.getByRole('button',{name:'Refresh',exact:true}).click();
 try{
  await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();old.release();
  await expect.poll(()=>page.evaluate(()=>window.__syntheticScopeTrace)).toContain('old-actions');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('an old name read that ignores abort cannot replace the fresh scoped name',async({page})=>{
 const f=await fixture(page,true),old=f.holdNames('old-names');await login(page);await old.request;f.fresh();
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 try{
  await expect(page.getByRole('heading',{name:'Synthetic fresh action'})).toBeVisible();await expect(page.getByText('Synthetic fresh name',{exact:true})).toBeVisible();
  old.release();await expect.poll(()=>page.evaluate(()=>window.__syntheticScopeTrace)).toContain('old-names');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.getByText('Synthetic fresh name',{exact:true})).toBeVisible();await expect(page.getByText('Synthetic previous name',{exact:true})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('an old bootstrap cannot restore a previous actor after sign-out and account switch',async({page})=>{
 const f=await fixture(page,true);await login(page);const old=f.hold(200,'old-bootstrap');await page.getByRole('button',{name:'Refresh',exact:true}).click();await old.request;
 try{
  await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();f.fresh();await page.getByRole('button',{name:/Mali · Demo/}).click();
  await expect(page.locator('.sidebar-identity')).toContainText('Mali');await expect(page.getByRole('heading',{name:'Synthetic fresh action'})).toBeVisible();
  old.release();await expect.poll(()=>page.evaluate(()=>window.__syntheticScopeTrace)).toContain('old-bootstrap');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.locator('.sidebar-identity')).toContainText('Mali');await expect(page.locator('.sidebar-identity')).not.toContainText('Synthetic stale actor');
  await expect(page.getByRole('heading',{name:'Synthetic previous action'})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();}
});
