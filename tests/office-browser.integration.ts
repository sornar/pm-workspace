import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect as baseExpect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:15000});
test('Office rooms reuse authorized reads, support direct navigation in 2D and recover from graphics loss',{timeout:240000},async t=>{
 const harness=await postgresBrowserHarness({kpiPeriods:true});
 t.after(()=>harness.close());
 const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 t.after(()=>browser.close());
 const ctx=await browser.newContext({viewport:{width:1440,height:960},colorScheme:'dark',reducedMotion:'reduce'});
 await ctx.addInitScript(()=>{
  localStorage.setItem('pm-language','en');
  // Exercise Auto even on small CI runners. Slow only the interval under test.
  Object.defineProperty(navigator,'hardwareConcurrency',{value:8});
  const frame=window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame=callback=>frame(time=>{
   if(document.documentElement.hasAttribute('data-test-slow'))window.setTimeout(()=>callback(performance.now()),55);
   else callback(time);
  });
 });
 const page=await ctx.newPage(),errors:string[]=[],external:string[]=[],requests:string[]=[];
 page.on('pageerror',error=>errors.push(error.message));
 await ctx.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin===harness.origin||['blob:','data:'].includes(u.protocol)){requests.push(u.pathname);return route.continue()}
  external.push(u.hostname);return route.abort();
 });
 await page.goto(harness.origin+'/__test/session/alice');await page.goto(harness.origin+'/');
 await page.getByRole('button',{name:'3D workspace',exact:true}).click();
 const map=page.locator('.workmap'),panel=map.locator('.office-panel'),zone=(name:string)=>map.locator('[data-room="'+name+'"]');
 const button=(name:string)=>map.getByRole('button',{name,exact:true});
 await expect(map.locator('.workmap-task')).toHaveCount(1);
 assert.ok(!requests.includes('/api/kpi-periods'));
 for(const [room,path] of Object.entries({Projects:'/projects?section=plans',Review:'/project-review',Executive:'/portfolio',Operations:'/tasks/recurring',Team:'/fte',KPI:'/kpi'})){
  await zone(room).focus();await page.keyboard.press('Enter');
  await expect(zone(room)).toHaveAttribute('aria-pressed','true');
  await expect(panel.locator('a[href="'+path+'"]')).toBeVisible();
  await expect(map.locator('canvas')).toHaveCount(0);
 }
 await expect(panel.getByText('Visible KPI',{exact:true})).toBeVisible();
 await expect(panel).toContainText('Below target');
 await expect(panel.locator('a[href="/kpi?kpi=1"]')).toBeVisible();
 await expect(panel.locator('a[href="/kpi/periods?period=period-closed"]')).toBeVisible();
 await expect(map).not.toContainText(/PRIVATE|HIDDEN|period-hidden/);
 const kpiGroup=(band:string)=>panel.locator('[data-performance-filter="'+band+'"]');
 const kpiReads=()=>requests.filter(p=>p.startsWith('/api/kpi-periods')).length;
 const loaded=kpiReads();
 await expect(kpiGroup('ALL')).toHaveAttribute('aria-pressed','true');
 await expect(kpiGroup('BELOW')).toContainText('1');
 for(const band of ['MET','UNSCORED']){
  await kpiGroup(band).press('Enter');
  await expect(kpiGroup(band)).toHaveAttribute('aria-pressed','true');
  await expect(panel.locator('article')).toHaveCount(0);
  await expect(panel).toContainText('No indicators in this group');
 }
 await kpiGroup('BELOW').press('Space');
 await expect(panel.locator('article')).toHaveCount(1);
 await expect(panel.locator('article')).toContainText('Visible KPI');
 assert.equal(kpiReads(),loaded);
 await zone('Team').click();await expect(panel).not.toContainText('Visible KPI');
 // Count procedural paint work independently of runner speed. Restore the
 // native methods before testing animation, navigation and quality changes.
 const probe=await page.evaluateHandle(()=>{
  const proto=CanvasRenderingContext2D.prototype,fill=proto.fillRect;
  const gradient=proto.createLinearGradient,put=proto.putImageData;
  let count=0,daylightPasses=0,layers=0,boards=0,rug=0,cityFills=0,cityFaces=0;
  const previousImage=proto.drawImage;
  proto.drawImage=new Proxy(previousImage,{
   apply(target,context,args){
    if(context.canvas.width===1536&&context.canvas.height===512)cityFaces++;
    return Reflect.apply(target,context,args);
   }
  });
  proto.putImageData=new Proxy(put,{
   apply(target,context,args){
    const image=args[0] as ImageData;
    if(image.width===768&&image.height===768){
     layers++;
     // Sample two strips away from the rug boundary. A flat fill would
     // also satisfy the draw budget, but would erase the seeded texture.
     for(let y=0;y<96;y++)for(let x=96;x<672;x++){
      if(image.data[(y*768+x)*4+3])boards++;
      if(image.data[((y+200)*768+x)*4+3])rug++;
     }
    }
    return Reflect.apply(target,context,args);
   }
  });
  proto.createLinearGradient=function(x0,y0,x1,y1){
   if(this.canvas.width===768&&this.canvas.height===768&&this.globalCompositeOperation==='screen')daylightPasses++;
   return gradient.call(this,x0,y0,x1,y1);
  };
  proto.fillRect=function(x,y,w,h){
   if(this.canvas.width===1536&&this.canvas.height===512)cityFills++;
   if(this.canvas.width===768&&this.canvas.height===768)count++;
   fill.call(this,x,y,w,h);
  };
  return ()=>{
   proto.fillRect=fill;proto.createLinearGradient=gradient;proto.putImageData=put;proto.drawImage=previousImage;
   return {fills:count,daylightPasses,layers,boards,rug,cityFills,cityFaces};
  };
 });
 await button('3D').click();
 const canvas=map.locator('canvas');
 await expect(canvas).toBeVisible();await canvas.scrollIntoViewIfNeeded();
 await expect(canvas).toHaveAttribute('aria-label','Explore the office with the arrow keys');
 const {fills,daylightPasses,layers,boards,rug,cityFills,cityFaces}=await probe.evaluate(finish=>finish());
 await probe.dispose();
 assert.equal(daylightPasses,2,'Paint the sunlight once for Team and once for the five shared floors');
 assert.ok(fills>0&&fills<400,`Expected batched floor detail, got ${fills} fills`);
 assert.equal(layers,1,'Share the grain layer across the six rooms');
 assert.ok(cityFills<1400&&cityFaces>=64&&cityFaces<400,'Reuse the window atlas. Skyline used '+cityFills+' fills and '+cityFaces+' facade copies');
 for(const coverage of [boards,rug])assert.ok(coverage>0&&coverage<96*576,'Keep both texture and gaps');
 await button('Expand').click();
 await expect(button('Compact')).toBeVisible();await page.keyboard.press('Escape');
 await expect(button('Expand')).toBeVisible();
 await button('Walk').click();
 await expect(button('Walk')).toHaveAttribute('aria-pressed','true');
 // Walk backwards through the central gallery into the facing KPI bay.
 for(let i=0;i<7;i++)await button('Step back').click();
 await expect(zone('KPI')).toHaveAttribute('aria-pressed','true');
 await expect(panel.getByText('Visible KPI',{exact:true})).toBeVisible();
 await expect(kpiGroup('ALL')).toHaveAttribute('aria-pressed','true');
 // Expanding and restoring the canvas must not move the walker back to the
 // Team doorway while the active room still says KPI.
 const oldHeight=await canvas.evaluate(el=>el.clientHeight);
 await button('Expand').click();
 await expect.poll(()=>canvas.evaluate(el=>el.clientHeight)).not.toBe(oldHeight);
 await button('Compact').click();
 await expect.poll(()=>canvas.evaluate(el=>el.clientHeight)).toBe(oldHeight);
 for(let i=0;i<6;i++)await button('Step forward').click();
 await expect(zone('KPI')).toHaveAttribute('aria-pressed','true');
 await button('Step forward').click();
 await expect(zone('Team')).toHaveAttribute('aria-pressed','true');
 await expect(panel).not.toContainText('Visible KPI');
 await canvas.focus();await page.keyboard.down('ArrowLeft');await page.waitForTimeout(280);await page.keyboard.up('ArrowLeft');
 await button('Step forward').click();
 await button('Go to Weekly review').click();await expect(zone('Review')).toHaveAttribute('aria-pressed','true');
 await button('Night').click();await expect(button('Day')).toBeVisible();
 await button('Home').click();await expect(zone('Team')).toHaveAttribute('aria-pressed','true');
 await expect(button('Orbit')).toHaveAttribute('aria-pressed','true');
 const quality=map.getByRole('combobox',{name:'Quality'});
 // The Low canvas must have queued multiple shaders by its first use.
 // Count only the new WebGL context and restore both methods after the probe.
 const batch=await page.evaluateHandle(()=>{
  const proto=WebGL2RenderingContext.prototype,link=proto.linkProgram,use=proto.useProgram;
  const previous=document.querySelector('.workmap canvas');
  const counts=new WeakMap<WebGL2RenderingContext,number>();
  let first:number|undefined;
  proto.linkProgram=function(program){
   counts.set(this,(counts.get(this)??0)+1);
   return link.call(this,program);
  };
  proto.useProgram=function(program){
   if(program&&this.canvas!==previous&&this.canvas instanceof HTMLCanvasElement&&this.canvas.closest('.workmap')){
    first??=counts.get(this)??0;
   }
   return use.call(this,program);
  };
  return {read:()=>first,restore:()=>{proto.linkProgram=link;proto.useProgram=use}};
 });
 try{
  await quality.selectOption('Low');
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  await expect(map.locator('.office-quality')).toHaveText('LOW');
  await expect.poll(()=>canvas.evaluate(el=>(el as HTMLCanvasElement).width)).toBeGreaterThan(100);
  await expect.poll(()=>batch.evaluate(probe=>probe.read())).toBeDefined();
  assert.ok((await batch.evaluate(probe=>probe.read())??0)>1,'Queue Low shader programs before first use');
 }finally{
  await batch.evaluate(probe=>probe.restore());
  await batch.dispose();
 }
 for(const q of ['Medium','High','Ultra','Auto']){
  await quality.selectOption(q);await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  await expect.poll(()=>canvas.evaluate(el=>(el as HTMLCanvasElement).width)).toBeGreaterThan(100);
  if(q!=='Auto')await expect(map.locator('.office-quality')).toHaveText(q.toUpperCase());
 }
 await expect(map.locator('.office-quality')).toHaveText('MEDIUM');
 await canvas.evaluate(el=>{
  el.setAttribute('data-test-current','yes');
  document.documentElement.setAttribute('data-test-slow','');
 });
 await button('Play animation').click();
 await canvas.scrollIntoViewIfNeeded();
 await expect(map.locator('.office-quality')).toHaveText('LOW',{timeout:45000});
 await expect(canvas).toHaveAttribute('data-test-current','yes');
 await canvas.evaluate(()=>document.documentElement.removeAttribute('data-test-slow'));
 // A playing but offscreen worker must not pin a demand scene to the refresh
 // rate. Count real instanced draws from this canvas alone, then reverse yaw.
 await button('Walk').click();
 await canvas.scrollIntoViewIfNeeded();
 const counter=await canvas.evaluateHandle(el=>{
  const proto=WebGL2RenderingContext.prototype,draw=proto.drawElementsInstanced;
  let calls=0;
  proto.drawElementsInstanced=function(...args){
   if(this.canvas===el)calls++;
   return draw.apply(this,args);
  };
  return {calls:()=>calls,restore:()=>{proto.drawElementsInstanced=draw}};
 });
 const draws=()=>counter.evaluate(value=>value.calls());
 try{
  const start=await draws();
  await expect.poll(draws).toBeGreaterThan(start+50);
  for(let i=0;i<12;i++)await button('Turn right').click();
  await expect(zone('Team')).toHaveAttribute('aria-pressed','true');
  await canvas.scrollIntoViewIfNeeded();
  await expect.poll(async()=>{
   const before=await draws();await page.waitForTimeout(450);
   return await draws()-before;
  },{timeout:6000}).toBe(0);
  for(let i=0;i<12;i++)await button('Turn left').click();
  const resume=await draws();
  await expect.poll(draws).toBeGreaterThan(resume+50);
 }finally{await counter.evaluate(value=>value.restore());await counter.dispose()}
 await button('Pause animation').click();
 const axe=await new AxeBuilder({page}).include('.workmap').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
 assert.deepEqual(axe.violations.map(v=>[v.id,v.nodes.map(n=>n.target)]),[]);
 const loss=await canvas.evaluate(el=>{
  const ext=(el as HTMLCanvasElement).getContext('webgl2')?.getExtension('WEBGL_lose_context');
  if(!ext)return false;ext.loseContext();return true;
 });
 assert.equal(loss,true);await button('Open 2D list').click();
 await expect(map.locator('.workmap-board')).toContainText('Returned task');
 await button('3D').click();await expect(canvas).toBeVisible();
 await zone('Review').click();await panel.locator('a[href="/project-review"]').click();
 await expect(page).toHaveURL(harness.origin+'/project-review');
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 assert.equal(harness.metrics.browserMutations,0);assert.ok(!requests.includes('/api/data'));
});
