import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import {buildWeeklyFteClock} from '../tests/support/build-weekly-fte-clock';

const before=new Date('2026-11-15T16:59:30.000Z');
const after=new Date('2026-11-15T17:00:30.000Z');
async function isolate(context:BrowserContext){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;
 const denied:string[]=[];
 await context.route('**/*',route=>{const req=route.request(),url=new URL(req.url()),method=req.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});
 return denied;
}
function syntheticSummary(week:string){
 const hours=week==='2026-11-09'?11:22,mix={BAU:{actual:0,plan:0},PROJECT:{actual:0,plan:0},ADHOC:{actual:0,plan:0}};
 return {weekStart:week,filteredUtilization:false,memberOptions:[],rows:[],signals:{capacityHours:hours,actualHours:0,plannedHours:hours,actualFte:null,planFte:null,utilization:null,workTypeMix:mix,overCapacityMembers:0,overEstimateTasks:0},trend:[],projectEffort:[{projectId:'prj_q4',plannedHours:hours,actualHours:0,planEntryCount:1,actualEntryCount:0}]};
}
async function login(page:Page,path:string){
 await page.clock.install({time:before});
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto(path);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}
async function mockSummary(page:Page,handler:(week:string,index:number)=>Promise<'hold'|'error'|'ok'>){
 const base=test.info().project.use.baseURL!,requests:string[]=[];
 await page.route('**/api/fte/summary?*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin!==base||req.method()!=='GET')throw Error('Unexpected summary request');
  const week=url.searchParams.get('weekStart')??'';requests.push(week);
  const result=await handler(week,requests.length);
  if(result==='error')await route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Synthetic failure'}}}).catch(()=>{});
  else if(result==='ok')await route.fulfill({json:syntheticSummary(week)}).catch(()=>{});
  else throw Error('Unresolved synthetic gate');
 });
 return requests;
}

test('project hours roll over at Bangkok Monday without showing the old values for the new week',async({page,context})=>{
 const denied=await isolate(context);let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const requests=await mockSummary(page,async week=>{if(week==='2026-11-16')await gate;return 'ok';});
 try{
  await login(page,'/projects');const card=page.locator('.project-card').filter({has:page.getByRole('heading',{name:'เตรียมความพร้อมสินค้า Q4'})});const effort=card.getByRole('group',{name:'Weekly project effort'});
  await expect(effort).toContainText('2026-11-09');await expect(effort).toContainText('11h');
  await page.clock.fastForward(60_000);await expect.poll(()=>requests.at(-1)).toBe('2026-11-16');
  await expect(effort).toContainText('2026-11-16');await expect(effort).toContainText('Loading weekly hours');await expect(effort).not.toContainText('11h');
  release();await expect(effort).toContainText('22h');expect(denied).toEqual([]);
 }finally{release();}
});

test('returning to the page changes week and ignores a late previous-week response',async({page,context})=>{
 const denied=await isolate(context);let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const requests=await mockSummary(page,async week=>{if(week==='2026-11-09')await gate;return 'ok';});
 try{
  await login(page,'/projects');const effort=page.locator('.project-card').filter({has:page.getByRole('heading',{name:'เตรียมความพร้อมสินค้า Q4'})}).getByRole('group',{name:'Weekly project effort'});
  await expect(effort).toContainText('Loading weekly hours');await page.clock.setFixedTime(after);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect.poll(()=>requests.at(-1)).toBe('2026-11-16');await expect(effort).toContainText('2026-11-16');await expect(effort).toContainText('22h');
  release();await page.waitForTimeout(200);await expect(effort).not.toContainText('11h');await expect(effort).toContainText('22h');expect(denied).toEqual([]);
 }finally{release();}
});

test('dashboard names the FTE week and offers a working retry after an unavailable read',async({page,context})=>{
 const denied=await isolate(context);let failing=true;const requests=await mockSummary(page,async()=>failing?'error':'ok');
 await login(page,'/');const panel=page.getByRole('region',{name:'FTE weekly signals'});
 await expect(panel).toContainText('Week starting 2026-11-09');await expect(panel.getByRole('alert')).toContainText('Weekly FTE hours could not be loaded');
 failing=false;await panel.getByRole('button',{name:'Retry weekly hours'}).click();await expect(panel).toContainText('11h');expect(requests.length).toBeGreaterThanOrEqual(2);expect(requests.every(week=>week==='2026-11-09')).toBe(true);expect(denied).toEqual([]);
});

test('dashboard retry remains usable in Thai on a narrow screen',async({page,context})=>{
 await page.setViewportSize({width:320,height:800});const denied=await isolate(context);let failing=true;await mockSummary(page,async()=>failing?'error':'ok');
 await login(page,'/');await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();const panel=page.getByRole('region',{name:'FTE weekly signals'});
 await expect(panel).toContainText('สัปดาห์เริ่ม 2026-11-09');const retry=panel.getByRole('button',{name:'ลองโหลดชั่วโมงอีกครั้ง'});await expect(retry).toBeVisible();await retry.scrollIntoViewIfNeeded();
 const box=await retry.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(320);expect(await panel.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
 failing=false;await retry.click();await expect(panel).toContainText('11h');expect(denied).toEqual([]);
});

async function openHookHarness(page:Page){
 const bundle=test.info().outputPath('weekly-fte-clock-harness.js');await buildWeeklyFteClock(bundle);
 await page.route('**/synthetic-weekly-hook',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html><body><div id="root"></div></body></html>'}));
 await page.clock.install({time:before});await page.goto('/synthetic-weekly-hook');await page.addScriptTag({path:bundle});
}

test('hook changes Bangkok week at the boundary even without another render',async({page,context})=>{
 const denied=await isolate(context),requests=await mockSummary(page,async()=>'ok');await openHookHarness(page);
 await expect(page.getByTestId('week')).toHaveText('2026-11-09');await expect(page.getByTestId('hours')).toHaveText('11');
 await page.clock.fastForward(60_000);await expect(page.getByTestId('week')).toHaveText('2026-11-16');await expect(page.getByTestId('hours')).toHaveText('22');
 expect(requests).toContain('2026-11-16');expect(denied).toEqual([]);
});

test('hook never commits old hours after the caller changes scope',async({page,context})=>{
 const denied=await isolate(context);let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const requests=await mockSummary(page,async(_week,index)=>{if(index>1)await gate;return 'ok';});
 try{
  await openHookHarness(page);await expect(page.getByTestId('hours')).toHaveText('11');await page.getByRole('button',{name:'Change scope'}).click();await expect.poll(()=>requests.length).toBe(2);
  const snapshots=await page.evaluate(()=>window.weeklyFteSnapshots.filter(row=>row.scope==='new-scope'));expect(snapshots.length).toBeGreaterThan(0);expect(snapshots.every(row=>row.hours===null)).toBe(true);
  release();await expect(page.getByTestId('hours')).toHaveText('11');expect(denied).toEqual([]);
 }finally{release();}
});

test('hook rejects hours returned for a different week',async({page,context})=>{
 const denied=await isolate(context),base=test.info().project.use.baseURL!;
 await page.route('**/api/fte/summary?*',async route=>{const req=route.request(),url=new URL(req.url());if(url.origin!==base||req.method()!=='GET')throw Error('Unexpected summary request');await route.fulfill({json:syntheticSummary('2026-11-16')});});
 await openHookHarness(page);await expect(page.getByTestId('loading')).toHaveText('false');await expect(page.getByTestId('error')).toHaveText('Weekly hours returned for a different week');await expect(page.getByTestId('hours')).toHaveText('unavailable');expect(denied).toEqual([]);
});
