import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect as baseExpect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:15000});
const team='MASTER_ORDER_ALLOCATION';
test('NEXUS connects only the expanded task to project KPIs and scoped hours in both languages',{timeout:210000},async t=>{
 const h=await postgresBrowserHarness({kpiPeriods:true});
 t.after(()=>h.close());
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 t.after(()=>browser.close());
 const outside:string[]=[],errors:string[]=[];
 for(const th of [false,true]){
  const ctx=await browser.newContext({viewport:th?{width:390,height:844}:{width:1280,height:900},
   hasTouch:th,reducedMotion:'reduce',serviceWorkers:'block'});
  const reads:URL[]=[];
  const beforeNavigation=h.metrics.aggregateRequests;
  await ctx.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(!['blob:','data:'].includes(url.protocol)&&url.origin!==h.origin){outside.push(url.origin);return route.abort()}
   if(['/api/outcomes','/api/fte/summary'].includes(url.pathname))reads.push(url);
   return route.continue();
  });
  const count=(service:string)=>reads.filter(row=>row.pathname===service).length;
  await ctx.addInitScript(value=>localStorage.setItem('pm-language',value),th?'th':'en');
  const page=await ctx.newPage();
  page.on('pageerror',e=>errors.push(e.name));
  await page.goto(h.origin+'/__test/session/alice');
  await page.goto(h.origin+'/');
  await page.getByRole('button',{name:th?'สำนักงาน 3D':'3D workspace',exact:true}).click();
  const map=page.locator('.workmap'),agenda=map.locator('.meeting-agenda'),connections=agenda.locator('.agenda-connections');
  await map.locator('[data-room="Review"]').click();
  await agenda.getByRole('button',{name:th?'รวมทุกสถานะที่ยังเปิด':'Include all open statuses'}).click();
  const button=(id:string)=>agenda.locator('[data-agenda-task="'+id+'"] + .agenda-connect');
  const blocked=button('blocked');
  await expect(blocked).toBeVisible();
  const before=count('/api/fte/summary');
  assert.equal(count('/api/outcomes'),0);
  if(th)await blocked.tap();else await blocked.press('Enter');
  await expect(blocked).toHaveAttribute('aria-expanded','true');
  await expect(connections).toContainText('alice [SIMULATED TEST]');
  await expect(connections).toContainText(th?'ผ่านโปรเจกต์':'Via project');
  await expect(connections.locator('a[href="/outcomes?kpi=1"]')).toContainText('Visible KPI');
  const report=connections.locator('a[href^="/fte?"]');
  await expect(report).toBeVisible();
  const all=new URL((await report.getAttribute('href'))!,h.origin);
  assert.equal(all.searchParams.get('member'),'alice');assert.equal(all.searchParams.has('team'),false);
  assert.match(all.searchParams.get('week')!,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(count('/api/outcomes'),1);assert.equal(count('/api/fte/summary'),before);
  assert.equal(reads.find(r=>r.pathname==='/api/outcomes')!.searchParams.get('task'),'blocked');
  await expect(connections).not.toContainText(/PRIVATE|HIDDEN|hidden-task|bob/);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  const axe=await new AxeBuilder({page}).include('.meeting-agenda').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  assert.deepEqual(axe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[]);
  await agenda.locator('[data-agenda-filter="BLOCKED"]').click();
  await expect(connections).toHaveCount(0);
  await map.getByRole('combobox',{name:th?'ทีมในผัง':'Map team'}).selectOption(team);
  await expect(blocked).toHaveAttribute('aria-expanded','false');
  await blocked.click();
  await expect(connections).toContainText('Visible KPI');
  await expect(report).toBeVisible();
  const selected=new URL((await report.getAttribute('href'))!,h.origin);
  assert.equal(selected.searchParams.get('team'),team);
  assert.equal(selected.searchParams.get('week'),all.searchParams.get('week'));
  assert.equal(count('/api/fte/summary'),before+1);
  for(const url of reads.slice(-2))assert.equal(url.searchParams.get('team'),team);
  await expect(connections).toContainText(th?'ชั่วโมงของทีมที่เลือก':'Selected team hours');
  if(th){
   assert.equal(h.metrics.aggregateRequests,beforeNavigation,'No aggregate reads inside the map');
   await report.tap();
   await expect(page).toHaveURL(selected.toString());
   await expect(page.locator('.fte-board-panel')).toContainText('alice [SIMULATED TEST]');
  }else{
   await page.setViewportSize({width:320,height:740});
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
   await blocked.click();
   await expect(connections).toHaveCount(0);
   const denied=()=>expect(connections).toContainText('Refresh the page to check access again.');
   await page.route('**/api/outcomes?*',route=>route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'PRIVATE'}}}),{times:1});
   await blocked.click();await denied();
   await expect(connections.locator('a,.owner-name,.owner-hours')).toHaveCount(0);
   await blocked.click();
   await page.route('**/api/fte/summary?*',route=>route.fulfill({status:401,json:{error:{code:'UNAUTHORIZED',message:'PRIVATE'}}}),{times:1});
   await blocked.click();await denied();
   await expect(connections.locator('a,.owner-name,.owner-hours')).toHaveCount(0);
   await blocked.click();
   await page.route('**/api/outcomes?*',route=>route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'PRIVATE'}}}),{times:1});
   await blocked.click();
   await expect(connections).toContainText('KPIs unavailable');await expect(connections).not.toContainText('PRIVATE');
   await connections.getByRole('button',{name:'Try again'}).click();
   await expect(connections).toContainText('Visible KPI');
   let release!:()=>void;
   const stalled=new Promise<void>(resolve=>{release=resolve});
   await page.route('**/api/outcomes?*',async route=>{
    await stalled;
    await route.fulfill({json:{items:[],total:0,nextCursor:null}}).catch(()=>{});
   },{times:1});
   const request=page.waitForRequest('**/api/outcomes?*');
   await button('review').click();await request;
   await expect(connections).not.toContainText('Visible KPI');
   await map.locator('[data-room="Team"]').click();release();
   await expect(connections).toHaveCount(0);
   await map.locator('[data-room="Review"]').click();
   await expect(blocked).toHaveAttribute('aria-expanded','false');
   await blocked.click();
   const target=connections.getByRole('link',{name:/Visible KPI/});
   await expect(target).toBeVisible();
   assert.equal(h.metrics.aggregateRequests,beforeNavigation,'No aggregate reads inside the map');
   await target.click();
   await expect(page).toHaveURL(h.origin+'/outcomes?kpi=1');
   await expect(page.locator('.outcome-workspace')).toContainText('Visible KPI');
  }
  // Both existing destination pages load WorkspaceData on navigation.
  assert.equal(h.metrics.aggregateRequests,beforeNavigation+1,'One destination load');
  await ctx.close();
 }
 assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
 assert.equal(h.metrics.browserMutations,0);
 assert.equal(h.metrics.aggregateRequests,2,'FTE and Outcomes destination pages');
 h.assertEnvironmentIsolated();
});
