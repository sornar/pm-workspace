import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type {PortfolioPage} from '../src/domain/portfolio';
import type {ProjectReviewPage} from '../src/domain/project-review';

declare global {interface Window {__readScopeTrace:string[];__printCount:number}}
const week='2026-09-14';
const portfolio=(total:number):PortfolioPage=>({items:[{teamId:'MASTER_ORDER_ALLOCATION',outcomes:{kpis:total,linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0},projects:{active:0,overdue:0},tasks:{open:0,blocked:0,inReview:0,overdue:0},fte:{plannedHours:0,actualHours:0},automation:{escalations:0}}]});
function review(title:string):ProjectReviewPage{
 const checkedAt='2026-10-04T10:00:00.000Z',id='fixture-project';
 return {query:{projectId:id,weekStart:week},project:{id,title,archived:false,ownerId:'demo_pm',ownerName:'Synthetic owner'},weekStart:week,latestStateCheckedAt:checkedAt,
  facts:{total:3,done:1,open:2,blocked:1,overdue:1,review:0,unscheduled:0,progress:33},weeklyHours:{plannedHours:8,actualHours:2,planEntryCount:1,actualEntryCount:1},
  sources:{pm:{status:'ready',checkedAt},fte:{status:'ready',checkedAt,window:{from:week,to:'2026-09-20'}},outcomes:{status:'ready',checkedAt}},outcomes:[],items:[]};
}

async function fixture(page:Page,ignoreAbort=false){
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo URL required');
 const base=new URL(baseURL);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
 const denied:string[]=[];let total=3,title='Synthetic previous report',catalogTitle='Synthetic previous choice',reviewStatus=200;
 let next:{reached:()=>void;wait:Promise<void>;status:200|503}|null=null;
 let nextPortfolio:{reached:()=>void;wait:Promise<void>;status:200|503;tag?:string}|null=null;
 let nextReport:{reached:()=>void;wait:Promise<void>;status:200|503;tag?:string}|null=null;
 let nextCatalog:{reached:()=>void;wait:Promise<void>;tag?:string}|null=null;
 if(ignoreAbort)await page.addInitScript(()=>{
  window.__readScopeTrace=[];const original=window.fetch.bind(window);
  window.fetch=async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
   if(['/api/portfolio','/api/project-review','/api/task-context'].includes(url.pathname)&&init?.signal){
    const options={...init};delete options.signal;const response=await original(input,options),parse=response.json.bind(response);
    response.json=async()=>{const body=await parse();if(body&&typeof body.__readScopeTag==='string')window.__readScopeTrace.push(body.__readScopeTag);return body;};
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
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected bootstrap');await route.abort();return;}
  const response=await route.fetch({maxRedirects:0}),current=next;next=null;
  if(current){current.reached();await current.wait;if(current.status!==200){await route.fulfill({status:current.status,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic scope unavailable'}}});return;}}
  await route.fulfill({response});
 });
 await page.route('**/api/portfolio*',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected portfolio');await route.abort();return;}
  const data=portfolio(total),current=nextPortfolio;nextPortfolio=null;if(current){current.reached();await current.wait;}
  if(current?.status===503){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Stale portfolio failure'},__readScopeTag:current.tag}});return;}
  await route.fulfill({json:current?.tag?{...data,__readScopeTag:current.tag}:data});
 });
 await page.route('**/api/project-review?*',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected report');await route.abort();return;}
  const data=review(title),current=nextReport;nextReport=null;if(current){current.reached();await current.wait;}
  if(current?.status===503){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Stale report failure'},__readScopeTag:current.tag}});return;}
  if(reviewStatus!==200){await route.fulfill({status:reviewStatus,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic report unavailable'}}});return;}
  await route.fulfill({json:current?.tag?{...data,__readScopeTag:current.tag}:data});
 });
 await page.route('**/api/task-context',async route=>{
  const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected catalog');await route.abort();return;}
  const data={members:[],projects:[{id:'fixture-project',title:catalogTitle,archived:false}]},current=nextCatalog;nextCatalog=null;
  if(current){current.reached();await current.wait;}
  await route.fulfill({json:current?.tag?{...data,__readScopeTag:current.tag}:data});
 });
 function hold(status:200|503=200){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});next={reached,wait,status};return {request,release};}
 function holdPortfolio(status:200|503=200,tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});nextPortfolio={reached,wait,status,tag};return {request,release};}
 function holdReport(status:200|503=200,tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});nextReport={reached,wait,status,tag};return {request,release};}
 function holdCatalog(tag?:string){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});nextCatalog={reached,wait,tag};return {request,release};}
 return {hold,holdPortfolio,holdReport,holdCatalog,setTotal:(value:number)=>{total=value;},setTitle:(value:string)=>{title=value;},setCatalog:(value:string)=>{catalogTitle=value;},failReport:()=>{reviewStatus=503;},denied};
}
async function login(page:Page,path:string,language:'en'|'th'='en'){
 await page.addInitScript(value=>localStorage.setItem('pm-language',value),language);await page.goto(path);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('button',{name:language==='th'?'รีเฟรช':'Refresh',exact:true})).toBeEnabled();
}

test('portfolio hides previous totals and filters until the new scope is verified',async({page})=>{
 const f=await fixture(page);await login(page,'/portfolio?team=MASTER_ORDER_ALLOCATION');
 const row=page.getByTestId('portfolio-team');await expect(row.getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('3');
 const scope=f.hold(),fresh=f.holdPortfolio();f.setTotal(7);await page.getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;
 try{await expect(row).not.toBeVisible();await expect(page.getByRole('region',{name:'Cross-team portfolio'})).not.toBeVisible();}
 finally{scope.release();}
 try{await fresh.request;await expect(row).not.toBeVisible();}finally{fresh.release();}
 await expect(row.getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('7');
 expect(new URL(page.url()).searchParams.get('team')).toBe('MASTER_ORDER_ALLOCATION');expect(f.denied).toEqual([]);
});

test('failed scope hides the report and export, then retry requires a fresh successful report',async({page})=>{
 const f=await fixture(page);await login(page,`/project-review?project=fixture-project&weekStart=${week}`);
 const old=page.getByRole('heading',{name:'Synthetic previous report',exact:true});await expect(old).toBeVisible();
 const print=page.getByRole('button',{name:'Print review',exact:true}),download=page.getByRole('button',{name:'Download review CSV',exact:true});await expect(print).toBeEnabled();await expect(download).toBeEnabled();
 const scope=f.hold(503);f.failReport();await page.getByRole('button',{name:'Refresh',exact:true}).click();await scope.request;
 try{await expect(old).not.toBeVisible();await expect(print).not.toBeVisible();await expect(download).not.toBeVisible();}finally{scope.release();}
 await expect(page.getByTestId('read-scope-state')).toContainText('Unable to verify');await expect(old).not.toBeVisible();
 await page.getByTestId('read-scope-state').getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:'Synthetic report unavailable'})).toBeVisible();
 await expect(old).not.toBeVisible();await expect(print).toBeDisabled();await expect(download).toBeDisabled();
 expect(new URL(page.url()).searchParams.get('project')).toBe('fixture-project');expect(f.denied).toEqual([]);
});

for(const status of [200,503] as const)test(`late old portfolio response ${status} cannot replace the fresh view`,async({page})=>{
 const f=await fixture(page,true);await login(page,'/portfolio');const row=page.getByTestId('portfolio-team');
 await expect(row.getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('3');
 const old=f.holdPortfolio(status,'old-portfolio');await page.getByRole('button',{name:'Refresh data',exact:true}).click();await old.request;
 f.setTotal(7);await page.getByRole('button',{name:'Refresh',exact:true}).click();
 try{
  await expect(row.getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('7');old.release();
  await expect.poll(()=>page.evaluate(()=>window.__readScopeTrace)).toContain('old-portfolio');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(row.getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('7');await expect(page.getByText('Stale portfolio failure')).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();}
});

for(const moveElsewhere of [false,true])test(`portfolio focus ${moveElsewhere?'stays where moved':'returns to the fresh status'}`,async({page})=>{
 const f=await fixture(page);await login(page,'/portfolio');await expect(page.getByTestId('portfolio-team')).toBeVisible();
 await page.locator('.portfolio-filters select').first().focus();const scope=f.hold();
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate((button:HTMLButtonElement)=>button.click());await scope.request;
 try{await expect(page.getByTestId('read-scope-state')).toBeFocused();if(moveElsewhere)await page.getByRole('button',{name:'English',exact:true}).focus();}finally{scope.release();}
 await expect(page.getByTestId('portfolio-team')).toBeVisible();
 if(moveElsewhere)await expect(page.getByRole('button',{name:'English',exact:true})).toBeFocused();
 else await expect(page.locator('.portfolio-toolbar > p[role="status"]')).toBeFocused();
 expect(f.denied).toEqual([]);
});

for(const status of [200,503] as const)test(`late old report response ${status} cannot replace the new report or export`,async({page})=>{
 const f=await fixture(page,true),old=f.holdReport(status,'old-report');await login(page,`/project-review?project=fixture-project&weekStart=${week}`);await old.request;
 f.setTitle('Synthetic fresh report');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 try{
  await expect(page.getByRole('heading',{name:'Synthetic fresh report',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Print review',exact:true})).toBeEnabled();
  old.release();await expect.poll(()=>page.evaluate(()=>window.__readScopeTrace)).toContain('old-report');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.getByRole('heading',{name:'Synthetic fresh report',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic previous report',exact:true})).toHaveCount(0);
  await expect(page.getByText('Stale report failure')).toHaveCount(0);await expect(page.getByRole('button',{name:'Download review CSV',exact:true})).toBeEnabled();expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('a late old project catalog cannot replace the fresh choices',async({page})=>{
 const f=await fixture(page,true),old=f.holdCatalog('old-catalog');await login(page,`/project-review?project=fixture-project&weekStart=${week}`);await old.request;
 f.setCatalog('Synthetic fresh choice');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 try{
  await expect(page.getByRole('combobox',{name:'Project',exact:true}).locator('option')).toContainText(['Choose a project','Synthetic fresh choice']);
  old.release();await expect.poll(()=>page.evaluate(()=>window.__readScopeTrace)).toContain('old-catalog');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.getByRole('combobox',{name:'Project',exact:true}).locator('option')).toContainText(['Choose a project','Synthetic fresh choice']);expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('a stale report cannot return after a demo account switch',async({page})=>{
 const f=await fixture(page,true),old=f.holdReport(200,'old-report');await login(page,`/project-review?project=fixture-project&weekStart=${week}`);await old.request;
 try{
  await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();f.setTitle('Synthetic fresh report');await page.getByRole('button',{name:/Mali · Demo/}).click();
  await expect(page.getByRole('heading',{name:'Synthetic fresh report',exact:true})).toBeVisible();old.release();
  await expect.poll(()=>page.evaluate(()=>window.__readScopeTrace)).toContain('old-report');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.locator('.sidebar-identity')).toContainText('Mali');await expect(page.getByRole('heading',{name:'Synthetic previous report',exact:true})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{old.release();}
});

test('report scope refresh invalidates print immediately and restores keyboard focus',async({page})=>{
 const f=await fixture(page);await login(page,`/project-review?project=fixture-project&weekStart=${week}`);
 const print=page.getByRole('button',{name:'Print review',exact:true});await expect(print).toBeEnabled();await print.focus();
 await page.evaluate(()=>{window.__printCount=0;window.print=()=>{window.__printCount++;};});
 const scope=f.hold();await page.evaluate(()=>{const refresh=document.querySelector<HTMLButtonElement>('.page-actions button'),oldPrint=[...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.includes('Print review'));if(!refresh||!oldPrint)throw Error('Missing test controls');refresh.click();oldPrint.click();});await scope.request;
 try{await expect(page.getByTestId('read-scope-state')).toBeFocused();expect(await page.evaluate(()=>window.__printCount)).toBe(0);}finally{scope.release();}
 await expect(page.getByRole('heading',{name:'Synthetic previous report',exact:true})).toBeVisible();await expect(page.locator('.project-review-workspace > p[role="status"]')).toBeFocused();expect(f.denied).toEqual([]);
});

test('Thai mobile scope status is visible and does not overflow',async({page})=>{
 await page.setViewportSize({width:320,height:800});const f=await fixture(page);await login(page,'/portfolio','th');await expect(page.getByTestId('portfolio-team')).toBeVisible();
 const scope=f.hold();await page.getByRole('button',{name:'รีเฟรช',exact:true}).click();await scope.request;
 try{
  const status=page.getByTestId('read-scope-state');await expect(status).toContainText('กำลังตรวจสอบข้อมูลที่คุณเข้าถึงได้');
  const bounds=await status.boundingBox();expect(bounds).not.toBeNull();expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(800);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const audit=await new AxeBuilder({page}).include('[data-testid="read-scope-state"]').analyze();expect(audit.violations.filter(row=>row.impact==='serious'||row.impact==='critical')).toEqual([]);
 }finally{scope.release();}
 await expect(page.getByTestId('portfolio-team')).toBeVisible();expect(f.denied).toEqual([]);
});

for(const view of ['portfolio','report'] as const)test(`${view} rereads after successful refreshes with the same timestamp`,async({page})=>{
 const f=await fixture(page);await login(page,view==='portfolio'?'/portfolio':`/project-review?project=fixture-project&weekStart=${week}`);
 if(view==='portfolio')await expect(page.getByTestId('portfolio-team').getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText('3');
 else await expect(page.getByRole('heading',{name:'Synthetic previous report',exact:true})).toBeVisible();
 await page.evaluate(()=>{Date.prototype.toISOString=function(){return '2026-11-15T00:00:00.000Z';};});
 for(const value of [7,11]){
  f.setTotal(value);f.setTitle(`Synthetic report ${value}`);await page.getByRole('button',{name:'Refresh',exact:true}).click();
  if(view==='portfolio')await expect(page.getByTestId('portfolio-team').getByRole('region',{name:'Outcomes'}).locator('strong')).toHaveText(String(value));
  else await expect(page.getByRole('heading',{name:`Synthetic report ${value}`,exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
 }
 expect(f.denied).toEqual([]);
});
