import {test,expect,type Page} from '@playwright/test';

declare global {interface Window {__exportScopeTrace:string[];__invalidateAtObjectURL?:boolean}}

async function fixture(page:Page){
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo URL required');
 const base=new URL(baseURL);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
 let exportReads=0,more=false,failNext=false;const exportQueries:string[]=[];
 let nextScope:{reached:()=>void;wait:Promise<void>}|null=null,nextExport:{reached:()=>void;wait:Promise<void>}|null=null;
 const denied:string[]=[];
 await page.addInitScript(()=>{
  window.__exportScopeTrace=[];const original=window.fetch.bind(window),objectURL=URL.createObjectURL.bind(URL),revokeURL=URL.revokeObjectURL.bind(URL),anchorClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){if(this.download)window.__exportScopeTrace.push('download-click');return anchorClick.call(this);};
  URL.revokeObjectURL=url=>{window.__exportScopeTrace.push('url-revoked');revokeURL(url);};
  URL.createObjectURL=object=>{window.__exportScopeTrace.push('object-url');const result=objectURL(object);if(window.__invalidateAtObjectURL)(document.querySelector('.page-actions button') as HTMLButtonElement|null)?.click();return result;};
  window.fetch=async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
   if(['/api/activity','/api/kpi/audit','/api/tasks','/api/fte/actual-detail','/api/data'].includes(url.pathname)){
    const options={...init};delete options.signal;const response=await original(input,options),parse=response.json.bind(response);
    response.json=async()=>{const body=await parse(),tag=response.headers.get('x-synthetic-export');if(body?.__syntheticExportTag)window.__exportScopeTrace.push(body.__syntheticExportTag);if(tag)window.__exportScopeTrace.push(tag);return body;};
    return response;
   }
   return original(input,init);
  };
 });
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  const allowed=url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname));
  if(allowed)return route.fallback();denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();
 });
 await page.route('**/api/bootstrap',async route=>{
  if(new URL(route.request().url()).origin!==base.origin||route.request().method()!=='GET'){denied.push('Unexpected bootstrap');await route.abort();return;}
  const response=await route.fetch({maxRedirects:0}),current=nextScope;nextScope=null;if(current){current.reached();await current.wait;}await route.fulfill({response});
 });
 await page.route('**/api/activity?*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected activity');await route.abort();return;}
  const exportPage=url.searchParams.get('limit')==='100';if(!exportPage){await route.fulfill({json:{items:[],total:0,actors:[],actions:[]}});return;}
  exportReads++;exportQueries.push(url.search);const offset=Number(url.searchParams.get('offset')),current=nextExport,fail=failNext;nextExport=null;failNext=false;
  const item={id:'synthetic-activity',actorId:'demo_pm',action:'SYNTHETIC',entityId:'synthetic-entity',detail:'Synthetic previous activity',createdAt:'2026-11-15T00:00:00.000Z'};
  const body={items:offset===0?[item]:[],total:more?2:1,actors:[],actions:[],__syntheticExportTag:offset===0?'old-export-page':'later-export-page'};
  if(current){current.reached();await current.wait;}if(fail)await route.fulfill({status:500,json:{error:{code:'SYNTHETIC',message:'Synthetic export failure'},__syntheticExportTag:'old-export-page'}});else await route.fulfill({json:body});
 });
 function hold(kind:'scope'|'export'){
  let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});
  if(kind==='scope')nextScope={reached,wait};else nextExport={reached,wait};return {request,release};
 }
 return {hold,reads:()=>exportReads,queries:()=>exportQueries,enableMore:()=>{more=true;},failNext:()=>{failNext=true;},denied};
}
async function login(page:Page){
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));await page.goto('/activity');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('button',{name:'Export',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
}
async function parsedOld(page:Page){
 await expect.poll(()=>page.evaluate(()=>window.__exportScopeTrace)).toContain('old-export-page');
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}
async function heldRead(page:Page,pattern:string,tag:string,body:unknown,filter:(url:URL)=>boolean=()=>true){
 let calls=0,arrived!:()=>void,release!:()=>void;
 const request=new Promise<void>(resolve=>{arrived=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});
 const base=new URL(test.info().project.use.baseURL as string);
 await page.route(pattern,async route=>{
  const url=new URL(route.request().url());if(url.origin!==base.origin||route.request().method()!=='GET')throw Error('Unexpected synthetic read');
  if(!filter(url))return route.fallback();calls++;if(calls===1){arrived();await wait;}
  await route.fulfill({status:200,headers:{'content-type':'application/json','x-synthetic-export':tag},body:JSON.stringify(body)});
 });
 return {request,release,calls:()=>calls};
}
async function expectHeldReadCanceled(page:Page,hold:{request:Promise<void>;release:()=>void;calls:()=>number},scope:{request:Promise<void>;release:()=>void},tag:string){
 await hold.request;await page.locator('.page-actions').getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;
 try{hold.release();await expect.poll(()=>page.evaluate(()=>window.__exportScopeTrace)).toContain(tag);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  expect(hold.calls()).toBe(1);expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('object-url');
 }finally{hold.release();scope.release();}
}

test('an export cannot start while the shell is revalidating access',async({page})=>{
 const f=await fixture(page);await login(page);const scope=f.hold('scope');await page.getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;
 try{
  await page.getByRole('button',{name:'Export',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  expect(f.reads()).toBe(0);expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('object-url');
 }finally{scope.release();}
 expect(f.denied).toEqual([]);
});

test('an old export cannot download after sign-out even if its read ignores abort',async({page})=>{
 const f=await fixture(page);await login(page);const old=f.hold('export');await page.getByRole('button',{name:'Export',exact:true}).click();await old.request;
 try{
  await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();old.release();await parsedOld(page);
  expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('object-url');expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('a stale first export page cannot start the next page after refresh begins',async({page})=>{
 const f=await fixture(page);await login(page);f.enableMore();const old=f.hold('export');await page.getByRole('button',{name:'Export',exact:true}).click();await old.request;
 const scope=f.hold('scope');await page.getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;
 try{old.release();await parsedOld(page);expect(f.reads()).toBe(1);expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('object-url');}
 finally{old.release();scope.release();}
 expect(f.denied).toEqual([]);
});

test('a current activity export downloads once',async({page})=>{
 const f=await fixture(page);await login(page);const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export',exact:true}).click();
 expect((await download).suggestedFilename()).toBe('activity.csv');expect(f.reads()).toBe(1);expect(await page.evaluate(()=>window.__exportScopeTrace.filter(value=>value==='object-url').length)).toBe(1);expect(f.denied).toEqual([]);
});

test('scope invalidation during download preparation prevents the download click',async({page})=>{
 const f=await fixture(page);await login(page);const scope=f.hold('scope');await page.evaluate(()=>{window.__invalidateAtObjectURL=true;});
 try{await page.getByRole('button',{name:'Export',exact:true}).click();await scope.request;
  expect(await page.evaluate(()=>window.__exportScopeTrace)).toContain('object-url');expect(await page.evaluate(()=>window.__exportScopeTrace)).toContain('url-revoked');expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('download-click');
 }finally{scope.release();}expect(f.denied).toEqual([]);
});

test('the current dashboard summary remains exportable',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/');
 const button=page.locator('.dashboard-transfer').getByRole('button',{name:'Export',exact:true});await expect(button).toBeEnabled();
 const download=page.waitForEvent('download');await button.click();expect((await download).suggestedFilename()).toBe('dashboard-summary.csv');expect(f.denied).toEqual([]);
});

test('a project template cannot start downloading after synchronous sign-out',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/projects');await expect(page.getByRole('button',{name:'Import',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Import',exact:true}).click();const button=page.getByRole('dialog',{name:'Import data'}).getByRole('button',{name:'Download CSV template'});await expect(button).toBeEnabled();
 await button.evaluate((element:HTMLButtonElement)=>{element.click();(document.querySelector('[data-testid="desktop-sidebar"] .logout-button') as HTMLButtonElement).click();});
 await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('download-click');expect(f.denied).toEqual([]);
});

test('a current dashboard template can load its workspace and download',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/');await page.locator('.dashboard-transfer').getByRole('button',{name:'Import',exact:true}).click();
 const download=page.waitForEvent('download');await page.getByRole('dialog',{name:'Import data'}).getByRole('button',{name:'Download CSV template'}).click();
 expect((await download).suggestedFilename()).toBe('tasks-template.csv');expect(f.denied).toEqual([]);
});

test('a dashboard template does not download after sign-out during its workspace read',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/');await page.locator('.dashboard-transfer').getByRole('button',{name:'Import',exact:true}).click();
 let arrived!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{arrived=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/data',async route=>{const url=new URL(route.request().url()),base=new URL(test.info().project.use.baseURL as string);if(url.origin!==base.origin||route.request().method()!=='GET')throw Error('Unexpected workspace read');
  const response=await route.fetch({maxRedirects:0});arrived();await wait;await route.fulfill({response,headers:{...response.headers(),'x-synthetic-export':'held-workspace'}});
 });
 await page.getByRole('dialog',{name:'Import data'}).getByRole('button',{name:'Download CSV template'}).click();await request;
 try{await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();release();await expect.poll(()=>page.evaluate(()=>window.__exportScopeTrace)).toContain('held-workspace');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('download-click');
 }finally{release();}expect(f.denied).toEqual([]);
});

test('import results cannot start downloading after scope changes during file preparation',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/projects');await page.getByRole('button',{name:'Import',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Import data'});await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title\nSynthetic project')});
 const button=dialog.getByRole('button',{name:'Download results'});await expect(button).toBeEnabled();const scope=f.hold('scope');await page.evaluate(()=>{window.__invalidateAtObjectURL=true;});
 try{await button.click();await scope.request;const trace=await page.evaluate(()=>window.__exportScopeTrace);expect(trace).toContain('url-revoked');expect(trace).not.toContain('download-click');}
 finally{scope.release();}expect(f.denied).toEqual([]);
});

test('two synchronous export clicks start just one read',async({page})=>{
 const f=await fixture(page);await login(page);const old=f.hold('export');
 await page.getByRole('button',{name:'Export',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
 await old.request;expect(f.reads()).toBe(1);const download=page.waitForEvent('download');old.release();
 expect((await download).suggestedFilename()).toBe('activity.csv');expect(f.reads()).toBe(1);expect(f.denied).toEqual([]);
});

test('a canceled old error cannot end or overwrite a newer export',async({page})=>{
 const f=await fixture(page);await login(page);f.failNext();const old=f.hold('export');await page.getByRole('button',{name:'Export',exact:true}).click();await old.request;
 const scope=f.hold('scope');await page.getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;scope.release();
 await expect(page.getByRole('button',{name:'Export',exact:true})).toBeEnabled();const fresh=f.hold('export');await page.getByRole('button',{name:'Export',exact:true}).click();await fresh.request;
 try{
  old.release();await parsedOld(page);await expect(page.getByRole('button',{name:'Exporting…',exact:true})).toBeDisabled();await expect(page.locator('.transfer-error')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__exportScopeTrace)).not.toContain('object-url');
  const download=page.waitForEvent('download');fresh.release();expect((await download).suggestedFilename()).toBe('activity.csv');
  expect(await page.evaluate(()=>window.__exportScopeTrace.filter(value=>value==='object-url').length)).toBe(1);expect(f.reads()).toBe(2);
 }finally{old.release();fresh.release();}
 expect(f.denied).toEqual([]);
});

test('a current export error is visible and the user can retry',async({page})=>{
 const f=await fixture(page);await login(page);f.failNext();await page.getByRole('button',{name:'Export',exact:true}).click();
 await expect(page.locator('.transfer-error')).toContainText('Synthetic export failure');const button=page.getByRole('button',{name:'Export',exact:true});await expect(button).toBeEnabled();
 const download=page.waitForEvent('download');await button.click();expect((await download).suggestedFilename()).toBe('activity.csv');expect(f.reads()).toBe(2);expect(f.denied).toEqual([]);
});

test('activity export keeps the filters from its start across pages',async({page})=>{
 const f=await fixture(page);await login(page);f.enableMore();const query=page.locator('.activity-search input');await query.fill('first');
 const old=f.hold('export');await page.getByRole('button',{name:'Export',exact:true}).click();await old.request;await query.fill('second');
 const download=page.waitForEvent('download');old.release();expect((await download).suggestedFilename()).toBe('activity.csv');
 expect(f.queries().map(value=>new URLSearchParams(value).get('q'))).toEqual(['first','first']);expect(f.denied).toEqual([]);
});

test('a held KPI audit page cannot start another page after refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'KPI audit & imports'}).click();await expect(page.getByRole('heading',{name:'KPI audit trail'})).toBeVisible();
 const rows=Array.from({length:100},(_,id)=>({id:'synthetic-'+id,actorId:'demo_pm',actorName:'Synthetic',action:'TEST',createdAt:'2026-11-15T00:00:00Z'}));
 const hold=await heldRead(page,'**/api/kpi/audit?*','held-audit',rows),scope=f.hold('scope');
 await page.getByRole('button',{name:'Export',exact:true}).click();await expectHeldReadCanceled(page,hold,scope,'held-audit');expect(f.denied).toEqual([]);
});

test('a held task page cannot start another page after refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/tasks?view=table');
 const button=page.locator('.transfer-toolbar').getByRole('button',{name:'Export',exact:true});await expect(button).toBeEnabled();
 const hold=await heldRead(page,'**/api/tasks?*','held-task',{items:[],total:1,nextCursor:'synthetic-next'},url=>url.searchParams.get('limit')==='100'),scope=f.hold('scope');
 await button.click();await expectHeldReadCanceled(page,hold,scope,'held-task');expect(f.denied).toEqual([]);
});

test('a held FTE detail read cannot download after refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/fte');await page.getByText('Export reports',{exact:true}).click();
 const button=page.locator('.fte-reporting>div').filter({hasText:'Actual Detail'}).getByRole('button',{name:'Export',exact:true});await expect(button).toBeEnabled();
 const hold=await heldRead(page,'**/api/fte/actual-detail?*','held-fte',[]),scope=f.hold('scope');
 await button.click();await expectHeldReadCanceled(page,hold,scope,'held-fte');expect(f.denied).toEqual([]);
});
