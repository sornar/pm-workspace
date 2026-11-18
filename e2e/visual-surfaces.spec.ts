import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const sizes=[{width:1536,height:695},{width:1280,height:720},{width:768,height:1024},{width:390,height:844},{width:320,height:800}];
const tags=['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'];
async function login(page:Page){
 await page.goto('/');
 await expect(page.locator('.login-card')).toBeVisible();
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}
async function fits(page:Page){
 await page.evaluate(()=>document.fonts.ready);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
}

for(const size of sizes)for(const language of ['en','th'])for(const theme of ['light','dark']){
 test(`flat surfaces ${size.width}x${size.height} ${language} ${theme}`,async({page},info)=>{
  test.setTimeout(150_000);
  await page.setViewportSize(size);
  await page.addInitScript(({language,theme})=>{localStorage.setItem('pm-language',language);localStorage.setItem('pm-theme',theme);},{language,theme});
  await page.goto('/');
  await expect(page.locator('.login-card')).toBeVisible();
  await expect(page.locator('.login-card')).toHaveCSS('box-shadow','none');
  const borders=await page.locator('.login-card').evaluate(el=>{const s=getComputedStyle(el);return [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth];});
  expect(borders).toEqual(['1px','1px','1px','1px']);
  await login(page);
  for(const route of ['/','/mine','/tasks','/projects?section=templates','/fte','/settings']){
   await page.goto(route);
   await expect(page.locator('.main-content h1')).toBeVisible();
   if(route==='/fte')await expect(page.locator('.fte-board-panel')).toBeVisible();
   await fits(page);
   await expect(page.locator('.panel,.metric-card').first()).toBeVisible();
   if((size.width===1280&&language==='en'&&theme==='light')||(size.width===320&&language==='th'&&theme==='dark'))await page.screenshot({path:info.outputPath((route.split('?')[0].replaceAll('/','')||'overview')+'.png'),fullPage:false});
   const raised=await page.locator('.panel,.metric-card').evaluateAll(nodes=>nodes.flatMap(el=>{
    if(!el.isConnected)return [];
    const shadow=getComputedStyle(el).boxShadow;
    return shadow==='none'?[]:[{className:el.className,shadow}];
   }));
   expect(raised,route+' ordinary surfaces have drop shadows').toEqual([]);
  }
  await page.goto('/kpi');
  const frame=page.frameLocator('iframe[title="Smart KPI"]');
  await expect(frame.locator('#addKpiBtn')).toBeEnabled();
  await expect(frame.locator('.header-content .eyebrow')).toHaveCount(0);
  await expect(frame.locator('.card-summary').first()).toHaveCSS('box-shadow','none');
  const embedded=page.frames().find(f=>f.url().includes('/api/kpi-app/index.html'))!;
  expect(await embedded.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const accents=await frame.locator('.card-summary').evaluateAll(nodes=>nodes.flatMap(el=>['::before','::after'].map(pseudo=>getComputedStyle(el,pseudo).content)));
  expect(accents.every(value=>value==='none'||value==='normal')).toBe(true);
  const table=frame.getByRole('region',{name:language==='th'?'ตารางรายการ KPI':'KPI records table',exact:true});
  await table.focus();await expect(table).toBeFocused();
  // Measure the active table before the modal correctly makes the page inert.
  await expect(table).toHaveCSS('border-left-width','0px');
  await expect(table).toHaveCSS('border-right-width','0px');
  const tablePadding=await frame.locator('.kpi-table th').evaluateAll(nodes=>nodes.map(node=>parseFloat(getComputedStyle(node).paddingTop)));
  expect(tablePadding.length).toBeGreaterThan(0);
  expect(tablePadding.every(padding=>padding>=8)).toBe(true);
  await frame.locator('#addKpiBtn').click();
  await expect(frame.locator('#kpiModal')).toHaveClass(/active/);
  await expect(frame.locator('.container')).toHaveAttribute('inert','');
  await expect(frame.locator('.container')).toHaveAttribute('aria-hidden','true');
  const form=frame.locator('#kpiForm');
  await expect(form.locator('fieldset').first()).toHaveCSS('border-radius','0px');
  await expect(form.locator('fieldset').first()).toHaveCSS('box-shadow','none');
  await expect(frame.locator('.evaluation-workflow-card').first()).toHaveCSS('box-shadow','none');
  const surfaceEvidence=await form.evaluate(el=>[...el.querySelectorAll('fieldset,.evaluation-context-card,.evaluation-workflow-card')].map(node=>{const s=getComputedStyle(node);return {tag:node.tagName,class:node.className,paddingTop:s.paddingTop,paddingBottom:s.paddingBottom,borderLeft:s.borderLeftWidth,borderRight:s.borderRightWidth,color:s.color,background:s.backgroundColor};}));
  expect(surfaceEvidence.length).toBeGreaterThan(0);
  expect(surfaceEvidence.every(item=>parseFloat(item.paddingTop)>=16&&parseFloat(item.paddingBottom)>=16&&item.borderLeft==='0px'&&item.borderRight==='0px')).toBe(true);
  await info.attach('computed-surface-evidence',{body:JSON.stringify({surfaceEvidence,tablePadding}),contentType:'application/json'});
  await frame.locator('.modal-form').evaluate(async el=>{await document.fonts.ready;await Promise.all(el.getAnimations().map(animation=>animation.finished.catch(()=>undefined)));});
  const basicRows=form.locator('fieldset').first().locator(':scope > .form-row');
  const rowGap=await basicRows.evaluateAll(rows=>{const first=rows[0].getBoundingClientRect(),second=rows[1].getBoundingClientRect();return second.top-first.bottom;});
  expect(rowGap,'form rows need visible group separation').toBeGreaterThanOrEqual(15);
  const formGeometry=await form.evaluate(el=>{const box=el.getBoundingClientRect();return {client:el.clientWidth,scroll:el.scrollWidth,width:box.width,scrollingChildren:[...el.querySelectorAll('*')].filter(node=>node.clientWidth>0&&node.scrollWidth>node.clientWidth+1).map(node=>({tag:node.tagName,id:node.id,class:node.className,client:node.clientWidth,scroll:node.scrollWidth})).slice(0,20),overflow:[...el.querySelectorAll('*')].filter(node=>{const r=node.getBoundingClientRect();return r.width>0&&(r.right>box.right+1||r.left<box.left-1);}).map(node=>{const r=node.getBoundingClientRect(),s=getComputedStyle(node);return {tag:node.tagName,id:node.id,class:node.className,left:r.left-box.left,right:r.right-box.right,width:r.width,minWidth:s.minWidth,grid:s.gridTemplateColumns,margin:s.margin};}).slice(0,25)};});
  await info.attach('form-geometry',{body:JSON.stringify(formGeometry,null,2),contentType:'application/json'});
  expect(formGeometry.scroll,JSON.stringify(formGeometry)).toBeLessThanOrEqual(formGeometry.client+1);
  expect(await frame.locator('.modal-form').evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
  const audit=await new AxeBuilder({page}).withTags(tags).analyze();
  expect(audit.violations.filter(v=>v.impact==='serious'||v.impact==='critical').map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))).toEqual([]);
  if((size.width===1280&&language==='en'&&theme==='light')||(size.width===320&&language==='th'&&theme==='dark')){
   await page.screenshot({path:info.outputPath('kpi-form.png'),fullPage:false});
  }
  await frame.locator('#cancelBtn').click();
  await expect(frame.locator('#kpiModal')).not.toHaveClass(/active/);
  await expect(frame.locator('.container')).not.toHaveAttribute('inert');
  await expect(table).toBeVisible();
  await expect(frame.locator('#addKpiBtn')).toBeFocused();
  await fits(page);
  await info.attach('matrix-evidence',{body:JSON.stringify({size,language,theme,routes:['/','/mine','/tasks','/projects?section=templates','/fte','/settings','/kpi'],seriousOrCritical:0}),contentType:'application/json'});
 });
}

test('flattened planning hierarchy retains rollups, field labels, sticky save and discard safety',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await login(page);
 await page.goto('/projects?section=templates');
 await page.getByRole('button',{name:'New template',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByRole('button',{name:'Add task',exact:true}).click();
 await dialog.getByLabel('Task title *',{exact:true}).fill('Visual parent');
 await dialog.getByRole('button',{name:'+ Subtask',exact:true}).click();
 await dialog.getByLabel('Task title *',{exact:true}).last().fill('งานย่อย Child');
 await dialog.getByLabel('Estimated hours',{exact:true}).last().fill('8');
 await expect(dialog.getByTestId('planning-rollup-hours').first()).toContainText('8h');
 for(const size of sizes){
  await page.setViewportSize(size);
  await expect(dialog.locator('.planning-task').first()).toHaveCSS('border-radius','0px');
  await expect(dialog.locator('.planning-task').last()).toHaveCSS('border-right-width','0px');
  await expect(dialog.locator('.planning-editor-footer')).toHaveCSS('position','sticky');
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 }
 await dialog.getByRole('button',{name:'Close',exact:true}).click();
 await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(dialog).not.toBeVisible();
});
