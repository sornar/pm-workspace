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
   hasTouch:th,colorScheme:th?'light':'dark',reducedMotion:'reduce',serviceWorkers:'block'});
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
  const desk=connections.getByRole('button',{name:th?'ไปที่โต๊ะผู้รับผิดชอบ':'Visit owner’s desk'});
  const back=map.getByRole('button',{name:th?'กลับไปยังงานในวาระ':'Back to agenda task'});
  await agenda.locator('[data-agenda-filter="BLOCKED"]').click();
  await blocked.click();await expect(connections).toContainText('Visible KPI');
  if(th)await desk.tap();else await desk.press('Enter');
  await expect(back).toBeFocused();
  await expect(map.locator('[data-room="Team"]')).toHaveAttribute('aria-pressed','true');
  await expect(map.locator('.office-member')).toContainText('alice [SIMULATED TEST]');
  // Team selection includes one visible task from an archived project.
  // The desk describes the loaded team page. The project-only slice below has one blocker.
  await expect(map.locator('.office-member .desk-summary')).toContainText(th?'ติดปัญหา 2':'Blocked 2');
  await expect(map.locator('.office-member .workplace-assigned button')).toHaveCount(5);
  const deskAxe=await new AxeBuilder({page}).include('.office-member').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  assert.deepEqual(deskAxe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[]);
  await expect(map.locator('.office-member .workplace-assigned button[aria-current="true"]')).toHaveCount(1);
  await expect(map.locator('.office-member')).not.toContainText(/PRIVATE|HIDDEN|hidden-task|bob/);
  await expect(connections).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  if(th)await back.tap();else await back.press('Space');
  await expect(blocked).toBeFocused();
  await expect(agenda.locator('[data-agenda-filter="BLOCKED"]')).toHaveAttribute('aria-pressed','true');
  await expect(connections).toContainText('Visible KPI');
  await expect(report).toBeVisible();
  if(th){
   assert.equal(h.metrics.aggregateRequests,beforeNavigation,'No aggregate reads inside the map');
   await report.tap();
   await expect(page).toHaveURL(selected.toString());
   await expect(page.locator('.fte-board-panel')).toContainText('alice [SIMULATED TEST]');
  }else{
   // A previous denial outlives the expanded row, room and filter.
   const filter=map.getByRole('combobox',{name:'Map team'});
   await filter.selectOption('');
   await expect(blocked).toHaveAttribute('aria-expanded','false');
   await page.route('**/api/outcomes?*',route=>route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'PRIVATE'}}}),{times:1});
   await blocked.click();
   await expect(connections).toContainText('Refresh the page to check access again.');
   await blocked.click();
   await map.locator('[data-room="Team"]').click();
   await map.locator('[data-room="Review"]').click();
   let allow!:()=>void;
   const held=new Promise<void>(resolve=>{allow=resolve});
   await page.route('**/api/outcomes?*',async route=>{await held;await route.continue()},{times:1});
   const check=page.waitForRequest('**/api/outcomes?*');
   const initialHours=count('/api/fte/summary');
   try{
    await blocked.click();await check;
    await expect(connections).toContainText('Loading');
    await expect(connections.locator('a,button,.owner-name,.owner-team,.owner-hours')).toHaveCount(0);
    await expect.poll(()=>count('/api/fte/summary')).toBe(initialHours+1);
   }finally{allow()}
   await expect(report).toBeVisible();
   await filter.selectOption(team);
   await expect(blocked).toHaveAttribute('aria-expanded','false');
   await page.setViewportSize({width:320,height:740});
   await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
   await map.getByRole('combobox',{name:'Map project'}).selectOption('cross');
   await expect(blocked).toHaveAttribute('aria-expanded','false');
   await blocked.click();await expect(connections).toContainText('Visible KPI');
   await desk.click();
   await expect(back).toBeFocused();
   await expect(map.locator('.office-member .desk-summary')).toContainText('Blocked 1');
   // Both "undated" and "archived-task" use the same fixture title.
   // Check the actual attribution of all four remaining tasks.
   await expect(map.locator('.office-member .workplace-assigned button strong + small'))
    .toHaveText(['cross','cross','cross','cross']);
   await map.locator('[data-room="Projects"]').click();
   await map.locator('[data-room="Team"]').click();
   await expect(back).toHaveCount(0);
   await map.locator('[data-room="Review"]').click();
   await expect(connections).toHaveCount(0);
   await agenda.locator('[data-agenda-filter="ALL"]').click();
   const denied=()=>expect(connections).toContainText('Refresh the page to check access again.');
   await page.route('**/api/outcomes?*',route=>route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'PRIVATE'}}}),{times:1});
   await blocked.click();await denied();
   await expect(connections.locator('a,button,.owner-name,.owner-hours')).toHaveCount(0);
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
 // A narrower scope can legitimately return 200 with no visible links.
 // Recheck before displaying cached hours and before moving to an owner's desk.
 for(const step of ['expand','visit']){
  const ctx=await browser.newContext({reducedMotion:'reduce',serviceWorkers:'block'});
  await ctx.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(!['blob:','data:'].includes(url.protocol)&&url.origin!==h.origin){outside.push(url.origin);return route.abort()}
   return route.continue();
  });
  await ctx.addInitScript(()=>localStorage.setItem('pm-language','en'));
  const page=await ctx.newPage();
  page.on('pageerror',e=>errors.push(e.name));
  await page.goto(h.origin+'/__test/session/alice');
  await page.goto(h.origin+'/');
  await page.getByRole('button',{name:'3D workspace',exact:true}).click();
  const map=page.locator('.workmap'),agenda=map.locator('.meeting-agenda');
  await map.locator('[data-room="Review"]').click();
  await agenda.getByRole('button',{name:'Include all open statuses'}).click();
  const expand=agenda.locator('[data-agenda-task="blocked"] + .agenda-connect');
  const desk=agenda.getByRole('button',{name:'Visit owner’s desk'});
  await expect(expand).toBeVisible();
  if(step==='visit'){await expand.click();await expect(desk).toBeVisible()}
  await h.memberTeamActive('alice',false);
  try{
   const narrowed=await page.request.get(h.origin+'/api/outcomes?task=blocked&limit=8');
   assert.equal(narrowed.status(),200);
   assert.deepEqual((await narrowed.json()).items,[]);
   await (step==='visit'?desk:expand).click();
   await expect(map).toHaveCount(0);
   await expect(page.getByRole('button',{name:'3D workspace',exact:true})).toBeVisible();
   await expect(page.locator('#main-content')).not.toContainText(/Blocked task|Review task|Visible KPI/);
   await page.getByRole('button',{name:'3D workspace',exact:true}).click();
   await map.locator('[data-room="Review"]').click();
   await expect(agenda).toBeVisible();
   await expect(map.locator('[data-agenda-task],.owner-hours,.visit-desk,.return-agenda')).toHaveCount(0);
   await expect(map).not.toContainText(/Blocked task|Review task|Visible KPI/);
  }finally{
   await ctx.close();
   await h.memberTeamActive('alice',true);
  }
 }
 assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
 assert.equal(h.metrics.browserMutations,0);
 assert.equal(h.metrics.aggregateRequests,2,'FTE and Outcomes destination pages');
 h.assertEnvironmentIsolated();
});
