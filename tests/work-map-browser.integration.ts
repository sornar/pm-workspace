import {HUMAN_ASSETS} from '../src/components/workspace/skinned-worker-rig.ts';
import test from 'node:test';import assert from 'node:assert/strict';import {mkdir,writeFile} from 'node:fs/promises';import {join,resolve} from 'node:path';import {chromium,expect as baseExpect} from '@playwright/test';import AxeBuilder from '@axe-core/playwright';import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';
const expect=baseExpect.configure({timeout:15000}),artifacts=resolve('.data/rigged-human-20261017/browser');
test('Animated workspace preserves scoped reads, Task Detail and Desktop/Mobile TH/EN access',{timeout:360000},async t=>{
 let beforeRead:((url:URL)=>Promise<void>|undefined)|undefined;
 const harness=await postgresBrowserHarness({beforeTaskRead:url=>beforeRead?.(url)}),browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 await mkdir(artifacts,{recursive:true});const matrix:unknown[]=[];
 t.after(async()=>{try{await browser.close();}finally{await harness.close();}});
 for(const width of [1440,390])for(const language of ['en','th'])await t.test(language+' '+width+'px',async()=>{
  let releaseCloseRead=()=>{};
  const th=language==='th',context=await browser.newContext({viewport:{width,height:width===390?844:960},hasTouch:width===390,reducedMotion:'no-preference'});
  await context.addInitScript(language=>localStorage.setItem('pm-language',language),language);
  const page=await context.newPage(),errors:string[]=[],external:string[]=[],requests:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));page.on('request',r=>requests.push(new URL(r.url()).pathname));
  await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===harness.origin||['data:','blob:'].includes(url.protocol))await route.continue();else{external.push(url.hostname);await route.abort('blockedbyclient');}});
  try{
   await page.goto(harness.origin+'/__test/session/alice');await page.goto(harness.origin+'/');
   await expect(page.getByRole('button',{name:th?'สำนักงาน 3D':'3D workspace',exact:true})).toBeVisible();const aggregate=harness.metrics.aggregateRequests;
   await page.getByRole('button',{name:th?'สำนักงาน 3D':'3D workspace',exact:true}).click();
   const map=page.getByRole('region',{name:th?'ผังภาพรวมการทำงาน':'Work overview map',exact:true});await expect(map).toBeVisible();
   await expect(map.locator('.workmap-task')).toHaveCount(1);await expect(map).toContainText('Returned task');await expect(map).not.toContainText(/HIDDEN|PRIVATE task|PRIVATE project|bob/);
   if(width===390){const board=await map.locator('.workmap-board').boundingBox(),teamBounds=await map.locator('.workmap-team').boundingBox();assert.ok(board&&teamBounds&&teamBounds.width>=board.width*.9,'a single team uses available list width');}else await expect(map.locator('.workplace-stage canvas')).toBeVisible();
   await expect(map.getByRole('button',{name:width===390?(th?'รายการ 2D':'2D list'):'3D',exact:true})).toHaveAttribute('aria-pressed','true');
   assert.equal(harness.metrics.aggregateRequests,aggregate);assert.equal(harness.metrics.browserMutations,0);assert.ok(!requests.includes('/api/data'));
   await map.getByRole('button',{name:'3D',exact:true}).click();
   const canvas=map.locator('.workplace-stage canvas');await expect(canvas).toBeVisible();await expect(map.locator('.workplace-member')).toHaveCount(1);
   await page.waitForTimeout(350);const moving1=await canvas.screenshot();await page.waitForTimeout(300);const moving2=await canvas.screenshot();assert.notDeepEqual(moving1,moving2,'actual WebGL worker animation changes pixels');
   await map.getByRole('button',{name:th?'หยุดภาพเคลื่อนไหว':'Pause animation',exact:true}).click();await page.waitForTimeout(250);
   const paused1=await canvas.screenshot();await page.waitForTimeout(300);assert.deepEqual(await canvas.screenshot(),paused1,'paused workers remain still');
   await map.getByRole('button',{name:th?'หมุนผังขวา':'Rotate map right',exact:true}).click();await page.waitForTimeout(200);assert.notDeepEqual(await canvas.screenshot(),paused1,'camera rotation changes real scene');
   await map.getByRole('button',{name:th?'ตั้งมุมมองใหม่':'Reset view',exact:true}).click();await page.waitForTimeout(200);assert.deepEqual(await canvas.screenshot(),paused1,'reset restores real camera while paused');
   await map.getByRole('button',{name:th?'เล่นภาพเคลื่อนไหว':'Play animation',exact:true}).click();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.evaluate(()=>window.scrollTo(0,0));
   await page.screenshot({path:join(artifacts,'map-'+language+'-'+width+'.png'),fullPage:true});
   await canvas.evaluate(el=>el.setAttribute('data-before-filter','yes'));
   await map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status',exact:true}).selectOption('BLOCKED');
   const task=map.locator('.workmap-task').filter({hasText:'Blocked task'});await expect(task).toBeVisible();await expect(map).not.toContainText('HIDDEN TASK');
   await expect(canvas).toHaveAttribute('data-before-filter','yes');
   await expect(map).not.toContainText('Returned task');
   await task.focus();await page.keyboard.press('Enter');const detail=page.getByRole('dialog');await expect(detail).toContainText('Blocked task');
   // Keep the previous drawer's refresh pending in one pass per viewport.
   // Opening the next task must supersede it without losing the new return target.
   let closeReadStarted=false;
   if(th){
    const pendingClose=new Promise<void>(resolve=>{releaseCloseRead=resolve;});
    await page.route(harness.origin+'/api/bootstrap*',async route=>{
     closeReadStarted=true;
     await pendingClose;
     await route.continue();
    },{times:1});
   }
   await page.keyboard.press('Escape');await expect(detail).not.toBeVisible();
   if(th)await expect.poll(()=>closeReadStarted).toBe(true);
   await expect(task).toBeVisible();
   await expect(canvas).toHaveAttribute('data-before-filter','yes');
   let releaseTasks!:()=>void;
   const pendingTasks=new Promise<void>(resolve=>{releaseTasks=resolve;});
   // Delay the matching GETs in the fixture, including retries. A browser
   // route may already be handled when the client cancels a pending read.
   let held=0;
   beforeRead=url=>{
    if(url.origin!==harness.origin||url.searchParams.get('queue')!=='open'||url.searchParams.get('status')!=='IN_PROGRESS')return;
    held++;
    return pendingTasks;
   };
   try{
    await map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status',exact:true}).selectOption('IN_PROGRESS');
    await expect.poll(()=>held).toBeGreaterThan(0);
    await expect(map.getByText(th?'กำลังอ่านงานตามสิทธิ์…':'Loading accessible work…',{exact:true})).toBeVisible();
    await expect(map.locator('.workmap-task')).toHaveCount(0);
    await expect(map.locator('.workplace-member')).toHaveCount(0);
    await expect(map.locator('[inert] canvas')).toHaveAttribute('data-before-filter','yes');
    await expect(canvas).toBeHidden();
   }finally{beforeRead=undefined;releaseTasks();}
   await expect(map.locator('.workmap-task')).toHaveText(/Returned task/);
   await expect(canvas).toBeVisible();
   await expect(canvas).toHaveAttribute('data-before-filter','yes');
   await map.getByRole('button',{name:th?'รายการ 2D':'2D list',exact:true}).click();await expect(map.locator('.workmap-board')).toHaveCSS('transform','none');
   // Reopen only the new result after the in-flight filter and 3D -> 2D handoff.
   const returned=map.locator('.workmap-task').filter({hasText:'Returned task'});
   await expect(returned).toHaveCount(1);
   if(width===390)await returned.tap();
   else await returned.press('Enter');
   await expect(detail).toContainText('Returned task');
   releaseCloseRead();
   await expect(detail).not.toContainText(/Blocked task|HIDDEN TASK/);
   await page.keyboard.press('Escape');await expect(detail).not.toBeVisible();
   await expect(returned).toBeFocused();
   await expect(map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status',exact:true})).toHaveValue('IN_PROGRESS');
   const refreshedTasks=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/tasks'&&response.ok());
   await page.getByRole('button',{name:th?'รีเฟรช':'Refresh',exact:true}).click();await refreshedTasks;
   await expect(map.getByRole('button',{name:th?'รายการ 2D':'2D list',exact:true})).toHaveAttribute('aria-pressed','true');await expect(map.locator('.workmap-board')).toHaveCSS('transform','none');
   const axe=await new AxeBuilder({page}).include('.workmap').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();assert.deepEqual(axe.violations.map(x=>({id:x.id,impact:x.impact})),[]);
   const pattern='**/api/tasks?*';await page.route(pattern,async route=>{const response=await route.fetch();const value=await response.json();await route.fulfill({response,json:{...value,total:350}});});
   await map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status',exact:true}).selectOption('IN_REVIEW');await expect(map.getByRole('link',{name:th?'เปิดรายการทั้งหมด':'Open full list',exact:true})).toBeVisible();await expect(map).toContainText('/ 350');
   await page.unroute(pattern);await page.route(pattern,route=>route.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Synthetic unavailable source'}}}));
   await map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status',exact:true}).selectOption('IN_PROGRESS');await expect(map.getByRole('alert')).toBeVisible();await expect(map.locator('.workmap-task')).toHaveCount(0);await page.unroute(pattern);
   await map.getByRole('button',{name:th?'ลองอีกครั้ง':'Retry',exact:true}).click();await expect(map.locator('.workmap-task')).toHaveCount(1);
   await expect(map).not.toContainText(/HIDDEN|PRIVATE task|PRIVATE project/);assert.equal(harness.metrics.browserMutations,0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
   matrix.push({width,language,passed:true,checks:['real WebGL scene','animated pixels','pause holds frame','camera rotate/reset','member selector','scoped data','no aggregate read','no writes','status filtering','in-flight task isolation','canvas continuity','keyboard Task Detail','filtered 2D task via touch or keyboard','focus returns to the filtered row','3D rotation/reset','2D fallback','bounded-page disclosure','dependency fail-closed/retry','axe','no page errors','no external requests']});
  }catch(error){await page.screenshot({path:join(artifacts,'failure-'+language+'-'+width+'.png'),fullPage:true}).catch(()=>{});throw error;}finally{releaseCloseRead();await context.close();}
 });

 await t.test('reduced motion defaults to a still 2D list and honors explicit play',async()=>{
  const context=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'});await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
  try{const page=await context.newPage();await page.goto(harness.origin+'/__test/session/alice');await page.goto(harness.origin+'/');await page.getByRole('button',{name:'3D workspace',exact:true}).click();
   const map=page.locator('.workmap');await expect(map.getByRole('button',{name:'2D list',exact:true})).toHaveAttribute('aria-pressed','true');await expect(map.locator('canvas')).toHaveCount(0);
   // The canvas can be visible while Suspense is still loading the fixture's single worker.
   const {model,walk}=HUMAN_ASSETS[0];
   const waitForAsset=async(path:string)=>{
    const response=await page.waitForResponse(r=>new URL(r.url()).pathname===path);
    assert.ok(response.ok(),path+' must load');
    assert.equal(await response.finished(),null,path+' must finish loading');
   };
   await Promise.all([waitForAsset(model),waitForAsset(walk),map.getByRole('button',{name:'3D',exact:true}).click()]);
   const canvas=map.locator('canvas');await expect(canvas).toBeVisible();await expect(map.getByRole('button',{name:'Play animation',exact:true})).toBeVisible();
   // Wait for the on-demand render to settle before taking the independent stillness samples.
   let previous=await canvas.screenshot();
   await expect.poll(async()=>{
    const frame=await canvas.screenshot();
    const settled=frame.equals(previous);
    previous=frame;
    return settled;
   },{message:'loaded worker reaches a stable frame before the motion check',timeout:10000}).toBe(true);
   await page.waitForTimeout(300);const still=await canvas.screenshot();await page.waitForTimeout(300);assert.ok((await canvas.screenshot()).equals(still),'reduced motion holds the canvas frame');
   const axe=await new AxeBuilder({page}).include('.workmap').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();assert.deepEqual(axe.violations.map(x=>x.id),[]);
   await map.getByRole('button',{name:'Play animation',exact:true}).click();await page.waitForTimeout(300);assert.ok(!(await canvas.screenshot()).equals(still),'explicit play changes the canvas frame');
  }finally{await context.close();}
 });
 await t.test('unavailable WebGL keeps authorized work accessible in 2D',async()=>{
  const context=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'no-preference'});await context.addInitScript(()=>{localStorage.setItem('pm-language','en');const original=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,type,...args){if(type==='webgl'||type==='webgl2'||type==='experimental-webgl')return null;return original.call(this,type,...args);} as typeof original;});
  try{const page=await context.newPage();await page.goto(harness.origin+'/__test/session/alice');await page.goto(harness.origin+'/');await page.getByRole('button',{name:'3D workspace',exact:true}).click();
   const map=page.locator('.workmap');await expect(map.getByRole('button',{name:'Open 2D list',exact:true})).toBeVisible();await map.getByRole('button',{name:'Open 2D list',exact:true}).click();await expect(map.locator('.workmap-board')).toBeVisible();await expect(map).toContainText('Returned task');await expect(map).not.toContainText(/HIDDEN|PRIVATE task|PRIVATE project/);assert.equal(harness.metrics.browserMutations,0);
  }finally{await context.close();}
 });

 await writeFile(join(artifacts,'evidence.json'),JSON.stringify({matrix,metrics:harness.metrics,syntheticOnly:true,productionTouched:false,browserPath:'Existing repository Playwright; Browser plugin skill absent; explicit responsive verification scope.'},null,2));
});
