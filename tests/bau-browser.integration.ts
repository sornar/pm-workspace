import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium,expect as baseExpect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:15000}),artifacts=resolve('.data/ba1-browser-20261011');
const day=(offset=0)=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);
const route='/tasks/recurring',team='MASTER_ORDER_ALLOCATION';

test('BA1 Tasks surface uses real scoped PostgreSQL previews, explicit Confirm and original request recovery',{timeout:480000},async t=>{
 await mkdir(artifacts,{recursive:true});
 const harness=await postgresBrowserHarness({recurringBau:true,allowBauWrites:true});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 const context=await browser.newContext({viewport:{width:1440,height:960}}),page=await context.newPage();
 const errors:string[]=[],external:string[]=[],commands:Array<{requestId:string;command:{type:string}}>=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/recurring-bau/commands')commands.push(request.postDataJSON());});
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.route('**/*',async request=>{
  const url=new URL(request.request().url());
  if(url.origin===harness.origin||['data:','blob:'].includes(url.protocol))await request.continue();
  else{external.push(url.hostname);await request.abort('blockedbyclient');}
 });
 t.after(async()=>{try{await browser.close();}finally{await harness.close();}});
 const root=page.getByRole('region',{name:'Recurring BAU',exact:true});
 const dialog=page.getByRole('dialog',{name:'Recurring schedule',exact:true});
 const open=async()=>{await root.getByRole('button',{name:'Open recurring schedule Synthetic team routine'}).click();await expect(dialog).toBeVisible();};
 try{
  await page.goto(harness.origin+'/__test/session/alice');
  await page.goto(harness.origin+'/tasks');
  await page.screenshot({path:join(artifacts,'tasks-entry-before.png'),fullPage:false});
  const initialAggregate=harness.metrics.aggregateRequests;
  await page.goto(harness.origin+route);
  await expect(root).toBeVisible();
  await t.test('member sees only current Team references and Preview never creates work',async()=>{
   await expect(root.getByTestId('bau-schedule-card')).toHaveCount(1);
   await expect(root).not.toContainText(/HIDDEN|PRIVATE|DO_NOT_RENDER/);
   await expect(page.getByRole('navigation',{name:'Task sections'}).getByRole('link',{name:'Recurring BAU'})).toHaveAttribute('aria-current','page');
   await open();await expect(dialog.getByTestId('bau-occurrence')).toHaveCount(12);
   await expect(dialog.getByRole('checkbox',{name:'Select occurrence '+day(-1)})).toBeEnabled();
   await expect(dialog.getByRole('checkbox',{name:'Select occurrence '+day(1)})).toBeDisabled();
   await expect(dialog.getByRole('button',{name:'Create 0 Tasks',exact:true})).toBeDisabled();
   assert.equal(harness.metrics.browserMutations,0);
   await page.screenshot({path:join(artifacts,'desktop-preview-en.png'),fullPage:false});
   await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();
   await expect(root.getByRole('button',{name:'Open recurring schedule Synthetic team routine'})).toBeFocused();
   assert.equal(harness.metrics.aggregateRequests,initialAggregate);
  });
  await t.test('explicit Confirm creates one real Task and opens its existing detail route',async()=>{
   await open();await dialog.getByRole('checkbox',{name:'Select occurrence '+day(-1)}).check();
   await dialog.getByRole('button',{name:'Create 1 Tasks',exact:true}).click();
   const link=dialog.getByRole('link',{name:'Open Task '+day(-1)});await expect(link).toBeVisible();
   await expect(dialog.getByRole('checkbox',{name:'Select occurrence '+day(-1)})).toBeDisabled();
   assert.equal(harness.metrics.browserMutations,1);
   const href=await link.getAttribute('href');assert.match(href??'',/^\/tasks\?task=/);
   await link.click();await expect(page).toHaveURL(/\/tasks\?task=/);
   await expect(page.getByRole('dialog')).toContainText('Synthetic team routine');
   await page.keyboard.press('Escape');
  });
  await t.test('deep link, history and refresh use the scoped API rather than aggregate data',async()=>{
   const aggregate=harness.metrics.aggregateRequests;
   await page.goto(harness.origin+route+'?schedule=bau-visible');await expect(dialog).toBeVisible();
   await page.reload();await expect(dialog.getByRole('link',{name:'Open Task '+day(-1)})).toBeVisible();
   await dialog.getByRole('button',{name:'Version history',exact:true}).click();
   const history=dialog.getByRole('region',{name:'Schedule history'});
   await expect(history).toContainText('Version 2');await expect(history).not.toContainText(/PRIVATE|HIDDEN/);
   await page.keyboard.press('Escape');await expect(page).not.toHaveURL(/schedule=/);
   const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/recurring-bau');
   await page.getByRole('button',{name:'Refresh',exact:true}).click();await response;
   assert.equal(harness.metrics.aggregateRequests,aggregate);
  });
  await t.test('empty, error, retry and held stale detail stay distinct',async()=>{
   await root.getByLabel('Status',{exact:true}).selectOption('ARCHIVED');await expect(root).toContainText('No schedules match your filters');
   let failed=true;await page.route('**/api/recurring-bau?*',async intercepted=>{
    if(failed)await intercepted.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'BAU source unavailable'}}});else await intercepted.continue();
   });
   await root.getByLabel('Status',{exact:true}).selectOption('ACTIVE');await expect(root.getByRole('alert')).toContainText('BAU source unavailable');
   await expect(root.getByTestId('bau-schedule-card')).toHaveCount(0);
   failed=false;await root.getByRole('button',{name:'Retry',exact:true}).click();await expect(root.getByTestId('bau-schedule-card')).toHaveCount(1);
   await page.unroute('**/api/recurring-bau?*');
   let release!:()=>void,seen!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;}),requested=new Promise<void>(resolve=>{seen=resolve;});
   await page.route('**/api/recurring-bau/bau-visible',async intercepted=>{const response=await intercepted.fetch();seen();await held;await intercepted.fulfill({response}).catch(()=>{});});
   await root.getByRole('button',{name:'Open recurring schedule Synthetic team routine'}).click();await requested;
   await page.keyboard.press('Escape');release();await expect(dialog).not.toBeVisible();await page.unroute('**/api/recurring-bau/bau-visible');
  });
  await t.test('mobile Thai, keyboard and axe keep preview readable without horizontal overflow',async()=>{
   await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
   const thai=page.getByRole('region',{name:'งานประจำตามรอบ',exact:true});await expect(thai).toBeVisible();
   await thai.getByRole('button',{name:'เปิดตารางงาน Synthetic team routine'}).click();
   const modal=page.getByRole('dialog',{name:'ตารางงานประจำ',exact:true});await expect(modal.getByTestId('bau-occurrence')).toHaveCount(12);
   await page.screenshot({path:join(artifacts,'mobile-preview-th.png'),fullPage:false});
   const bounds=await modal.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=391&&bounds.y+bounds.height<=845);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   const axe=await new AxeBuilder({page}).include('.bau-detail').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
   assert.deepEqual(axe.violations.map(row=>({id:row.id,impact:row.impact})),[]);
   await page.keyboard.press('Escape');await expect(modal).not.toBeVisible();
   await page.getByRole('button',{name:'English',exact:true}).click();await page.setViewportSize({width:1440,height:960});
  });
  await t.test('lost committed response stays in the actor journal and Check result never creates a second Task',async()=>{
   await page.goto(harness.origin+route+'?schedule=bau-visible');await expect(dialog).toBeVisible();
   await page.route('**/api/recurring-bau/commands',async intercepted=>{
    const response=await intercepted.fetch();assert.equal(response.status(),200);
    await intercepted.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Lost response after commit',outcome:'unknown'}}});
   },{times:1});
   await dialog.getByRole('checkbox',{name:'Select occurrence '+day(0)}).check();
   await dialog.getByRole('button',{name:'Create 1 Tasks',exact:true}).click();
   await expect(dialog.getByRole('alert')).toContainText(/unknown|Unknown/);
   const key='pm-bau-request:v1:'+encodeURIComponent('isolated-wr1-browser-fixture')+':alice';
   const saved=await page.evaluate(key=>localStorage.getItem(key),key);assert.ok(saved);
   const before=commands.length;
   await page.keyboard.press('Escape');await page.reload();
   const pending=page.getByRole('status',{name:'BAU pending request'});await expect(pending).toContainText(JSON.parse(saved).requestId);
   await pending.getByRole('button',{name:'Check original result',exact:true}).click();
   await expect(pending).toContainText('Original request confirmed');
   assert.equal(commands.length,before);assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),null);
   await open();await expect(dialog.getByRole('link',{name:'Open Task '+day(0)})).toBeVisible();await page.keyboard.press('Escape');
  });
  await t.test('manager previews before Save, protects dirty drafts, and activates without creating Tasks',async()=>{
   await page.goto(harness.origin+'/__test/session/charlie');await page.goto(harness.origin+route+'?teamId='+team);
   const before=commands.length;
   await root.getByRole('button',{name:'New recurring schedule',exact:true}).click();
   const form=page.getByRole('dialog',{name:'New recurring schedule',exact:true});
   await form.getByLabel('Task title',{exact:true}).fill('Browser-created BAU');
   await form.getByLabel('Schedule owner',{exact:true}).selectOption('alice');
   await form.getByLabel('Task owner',{exact:true}).selectOption('alice');
   await form.getByLabel('Workstream',{exact:true}).selectOption('MASTER_DATA');
   await expect(form.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled();
   page.once('dialog',confirmation=>confirmation.dismiss());await page.keyboard.press('Escape');await expect(form).toBeVisible();
   await form.getByRole('button',{name:'Preview schedule',exact:true}).click();
   await expect(form.getByRole('region',{name:'Draft preview'})).toContainText('Preview only');
   assert.equal(commands.length,before);
   await form.getByRole('button',{name:'Save draft',exact:true}).click();
   await expect(dialog).toContainText('Browser-created BAU');await expect(dialog).toContainText('Draft');
   await expect(dialog.getByTestId('bau-occurrence')).toHaveCount(12);
   await dialog.getByRole('button',{name:'Activate schedule',exact:true}).click();await expect(dialog).toContainText('Active');
   assert.deepEqual(commands.slice(before).map(row=>row.command.type),['SAVE_BAU_SCHEDULE','SET_BAU_SCHEDULE_STATE']);
   await page.screenshot({path:join(artifacts,'created-active-en.png'),fullPage:false});await page.keyboard.press('Escape');
  });
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  await writeFile(join(artifacts,'evidence.json'),JSON.stringify({flow:'Tasks > Recurring BAU > Preview > Confirm > existing Task Detail',
   browserPath:'Existing repository Playwright; Browser plugin skill not listed; native Playwright explicitly authorized',
   metrics:harness.metrics,commands,errors,external,viewports:[1440,390]},null,2));
 }catch(error){await page.screenshot({path:join(artifacts,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
});
