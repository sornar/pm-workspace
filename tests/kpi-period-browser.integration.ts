import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium,expect as baseExpect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:15000});
const artifacts=resolve('.data/kp1-read-browser-20261010');
test('KP1 read UI uses scoped PostgreSQL periods, not aggregate placeholders',{timeout:360000},async t=>{
 await mkdir(artifacts,{recursive:true});
 const harness=await postgresBrowserHarness({kpiPeriods:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 const context=await browser.newContext({viewport:{width:1440,height:960}});
 const page=await context.newPage(),errors:string[]=[],external:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin===harness.origin||['data:','blob:'].includes(url.protocol))await route.continue();
  else{external.push(url.hostname);await route.abort('blockedbyclient');}
 });
 t.after(async()=>{try{await browser.close();}finally{await harness.close();}});
 const root=page.getByRole('region',{name:'KPI periods',exact:true});
 await page.goto(harness.origin+'/__test/session/alice');
 const initialAggregate=harness.metrics.aggregateRequests;
 await page.goto(harness.origin+'/kpi/periods?month=2026-10');
 try{
  await expect(root).toBeVisible();
  await t.test('desktop list reads only visible Team and opens zero-valued details',async()=>{
   await expect(root.getByTestId('kpi-period-card')).toHaveCount(1);
   await expect(root).not.toContainText(/HIDDEN|PRIVATE|DO_NOT_RENDER/);
   const opener=root.getByRole('button',{name:'Open period 2026-10'});await opener.click();
   const dialog=page.getByRole('dialog',{name:'KPI period 2026-10',exact:true});
   await expect(dialog).toBeVisible();await expect(dialog.getByTestId('kpi-period-actual')).toHaveText('0');
   await expect(dialog).toContainText('Recorded');await expect(dialog).toContainText('Not published');
   await page.screenshot({path:join(artifacts,'desktop-detail-en.png'),fullPage:true});
   await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(opener).toBeFocused();
   assert.equal(harness.metrics.aggregateRequests,initialAggregate,'Period surface must not load WorkspaceData');
  });
  await t.test('assigned editor can inspect authoritative slots without leaking source contracts',async()=>{
   await page.goto(harness.origin+'/kpi/periods?month=2026-10');
   await root.getByRole('button',{name:'Open period 2026-10'}).click();
   const dialog=page.getByRole('dialog',{name:'KPI period 2026-10'});
   await dialog.getByRole('button',{name:'Input editor',exact:true}).click();
   const inputs=dialog.getByRole('region',{name:'KPI input editor'});
   await expect(inputs).toContainText('Visible KPI');
   await expect(inputs).toContainText('monthly');
   await expect(inputs).toContainText('Recorded');
   await expect(inputs).not.toContainText('PRIVATE_SOURCE_CONTRACT');
   await page.keyboard.press('Escape');
  });
  await t.test('deep link and refresh preserve the selected period, and history reads published snapshots',async()=>{
   await page.goto(harness.origin+'/kpi/periods?month=2026-09&period=period-closed');
   await expect(page.getByRole('dialog',{name:'KPI period 2026-09'})).toBeVisible();
   await page.reload();const dialog=page.getByRole('dialog',{name:'KPI period 2026-09'});
   await expect(dialog).toContainText('Published revision 1');
   await dialog.getByRole('button',{name:'Revision history',exact:true}).click();
   await expect(dialog.getByRole('region',{name:'Published history'})).toContainText('Revision 1');
   await expect(dialog).not.toContainText(/PRIVATE|DO_NOT_RENDER/);
   await page.keyboard.press('Escape');await expect(page).not.toHaveURL(/period=/);
  });
  await t.test('filter change cancels a held detail instead of rendering an old period',async()=>{
   await page.goto(harness.origin+'/kpi/periods?month=2026-10');
   let release!:()=>void,requested!:()=>void;
   const held=new Promise<void>(resolve=>{release=resolve;}),seen=new Promise<void>(resolve=>{requested=resolve;});
   await page.route('**/api/kpi-periods/period-open',async route=>{
    const response=await route.fetch();requested();await held;await route.fulfill({response}).catch(()=>{});
   });
   await root.getByRole('button',{name:'Open period 2026-10'}).click();await seen;
   await page.keyboard.press('Escape');
   await root.getByLabel('Month',{exact:true}).fill('2026-09');release();
   await expect(root.getByRole('button',{name:'Open period 2026-09'})).toBeVisible();
   await expect(page.getByRole('dialog')).toHaveCount(0);
   await page.unroute('**/api/kpi-periods/period-open');
  });
  await t.test('empty, loading, unavailable and retry stay distinct and do not invent zero data',async()=>{
   await root.getByLabel('Month',{exact:true}).fill('2027-01');
   await expect(root).toContainText('No periods match your filters');
   let fail=true;
   await page.route('**/api/kpi-periods?*',async route=>{
    if(fail)await route.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Period source unavailable'}}});
    else await route.continue();
   });
   await root.getByLabel('Month',{exact:true}).fill('2026-10');
   await expect(root.getByRole('alert')).toContainText('Period source unavailable');
   await expect(root.getByTestId('kpi-period-card')).toHaveCount(0);
   fail=false;await root.getByRole('button',{name:'Retry',exact:true}).click();
   await expect(root.getByRole('button',{name:'Open period 2026-10'})).toBeVisible();
   await page.unroute('**/api/kpi-periods?*');
  });
  await t.test('top-level Refresh rereads the scoped period list',async()=>{
   const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/kpi-periods');
   await page.getByRole('button',{name:'Refresh',exact:true}).click();await response;
   await expect(root.getByTestId('kpi-period-card')).toHaveCount(1);
  });
  await t.test('mobile TH/EN, keyboard and axe retain readable controls',async()=>{
   await page.setViewportSize({width:390,height:844});
   await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
   const thai=page.getByRole('region',{name:'KPI รายงวด',exact:true});await expect(thai).toBeVisible();
   await thai.getByRole('button',{name:'เปิดงวด 2026-10'}).click();
   const dialog=page.getByRole('dialog',{name:'KPI งวด 2026-10'});await expect(dialog).toBeVisible();
   await expect(dialog.getByTestId('kpi-period-actual')).toHaveText('0');
   await page.screenshot({path:join(artifacts,'mobile-detail-th.png'),fullPage:false});
   const bounds=await dialog.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=391&&bounds.y+bounds.height<=845,'Dialog fits the actual mobile viewport');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal document overflow');
   const axe=await new AxeBuilder({page}).include('.kpi-period-dialog').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
   assert.deepEqual(axe.violations.map(row=>({id:row.id,impact:row.impact})),[]);
   await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
   await page.getByRole('button',{name:'English',exact:true}).click();await expect(root).toBeVisible();
  });
  await t.test('a held old-actor response cannot repopulate the next signed-in Team',async()=>{
   await page.setViewportSize({width:1440,height:960});
   let release!:()=>void,seen!:()=>void,finished!:()=>void,intercepted=false;
   const gate=new Promise<void>(resolve=>{release=resolve;}),requested=new Promise<void>(resolve=>{seen=resolve;}),settled=new Promise<void>(resolve=>{finished=resolve;});
   await page.route('**/api/kpi-periods?*',async route=>{
    if(intercepted){await route.continue();return;}intercepted=true;
    const response=await route.fetch();seen();await gate;
    try{await route.fulfill({response});}catch{/* The previous actor request may already have been aborted. */}finally{finished();}
   });
   try{
    // Navigation triggers a fresh scoped GET without racing a disabled refresh button.
    await page.goto(harness.origin+'/kpi/periods?month=2026-10');await requested;
    assert.equal((await page.request.get(harness.origin+'/__test/session/bob',{maxRedirects:0})).status(),302);
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(root.getByTestId('kpi-period-card')).toHaveCount(1);
    await expect(root).toContainText('DEMAND&SUPPLY');await expect(root).not.toContainText('MASTER&ORDER ALLOCATION');
    release();await settled;
    await root.getByRole('button',{name:'Open period 2026-10'}).click();
    const dialog=page.getByRole('dialog',{name:'KPI period 2026-10'});
    await expect(dialog).toContainText('HIDDEN KPI');await expect(dialog).toContainText('Missing');
    await expect(dialog.getByTestId('kpi-period-actual')).toHaveText('—');
    await expect(dialog).not.toContainText('Visible KPI');await page.keyboard.press('Escape');
   }finally{release();await page.unroute('**/api/kpi-periods?*');}
  });
  await t.test('a pending KPI request remains visible across routes and actor changes without resending',async()=>{
   await page.goto(harness.origin+'/__test/session/alice');
   await page.goto(harness.origin+'/kpi/periods?month=2026-10');
   const key='pm-period-request:v1:'+encodeURIComponent('isolated-wr1-browser-fixture')+':alice';
   const unresolved={requestId:'pending-period-simulated-001',cycleId:'period-open',command:{type:'SUBMIT_KPI_CYCLE',version:2}};
   await page.evaluate(({key,value})=>localStorage.setItem(key,JSON.stringify(value)),{key,value:unresolved});
   await page.reload();
   const notice=page.getByRole('status',{name:'KPI pending request'});
   await expect(notice).toBeVisible();await expect(notice).toContainText(unresolved.requestId);
   await notice.getByRole('button',{name:'Check original result'}).click();
   await expect(notice).toContainText('No committed result found');
   assert.equal(harness.metrics.browserMutations,0,'Checking must not dispatch a POST');
   await page.goto(harness.origin+'/project-review');await expect(notice).toBeVisible();
   await page.goto(harness.origin+'/__test/session/bob');await page.goto(harness.origin+'/kpi/periods?month=2026-10');
   await expect(notice).toHaveCount(0);
   await page.goto(harness.origin+'/__test/session/alice');await page.goto(harness.origin+'/kpi/periods?month=2026-10');
   await expect(notice).toBeVisible();
   assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),JSON.stringify(unresolved));
  });
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  assert.equal(harness.metrics.browserMutations,0,'Read surfaces may not submit mutations');
  assert.equal(harness.metrics.aggregateRequests,initialAggregate);
  await writeFile(join(artifacts,'evidence.json'),JSON.stringify({checks:'read-only KPI periods',errors,external,metrics:harness.metrics,viewports:[1440,390]},null,2));
 }catch(error){await page.screenshot({path:join(artifacts,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
});
