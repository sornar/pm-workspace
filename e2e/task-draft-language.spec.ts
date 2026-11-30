import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';

async function isolate(context:BrowserContext){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;const denied:string[]=[];
 await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),method=request.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});
 return denied;
}

async function begin(page:Page,denyDraftWrites:boolean){
 if(denyDraftWrites)await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key:string,value:string){if(this===window.sessionStorage&&key.startsWith('pm-owned-draft:v2:'))throw new DOMException('Synthetic quota failure','QuotaExceededError');return original.call(this,key,value);};});
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).click();const editor=page.getByRole('dialog',{name:'สร้างงานใหม่',exact:true});await expect(editor).toBeVisible();
 await editor.getByLabel('ชื่องาน *').fill('Synthetic draft ภาษาไทย');await editor.getByLabel('รายละเอียด').fill('Keep this draft after switching language');await editor.getByLabel('Estimate hours').fill('3.5');return editor;
}

for(const fixture of [{name:'desktop',width:1440,height:960,deny:false},{name:'mobile with blocked draft storage',width:320,height:800,deny:true}] as const){
 test.describe(fixture.name,()=>{test.use({hasTouch:fixture.width===320});test('switching languages preserves an unsaved Task draft without commands',async({page,context},info)=>{
  await page.setViewportSize({width:fixture.width,height:fixture.height});const denied=await isolate(context);const editor=await begin(page,fixture.deny);
  const controls=editor.getByRole('group',{name:'Language / ภาษา'});await expect(controls).toBeVisible();const english=controls.getByRole('button',{name:'English',exact:true});if(fixture.width===320)await english.tap();else{await english.focus();await english.press('Enter');}
  const englishEditor=page.getByRole('dialog',{name:'Create a task',exact:true});await expect(englishEditor).toBeVisible();await expect(englishEditor.getByLabel('Task title *')).toHaveValue('Synthetic draft ภาษาไทย');await expect(englishEditor.getByLabel('Description')).toHaveValue('Keep this draft after switching language');await expect(englishEditor.getByLabel('Estimate hours')).toHaveValue('3.5');
  await expect(page.locator('html')).toHaveAttribute('lang','en');await expect(englishEditor.getByRole('button',{name:'English',exact:true})).toHaveAttribute('aria-pressed','true');
  const thai=englishEditor.getByRole('button',{name:'ภาษาไทย',exact:true});if(fixture.width===320)await thai.tap();else await thai.click();const thaiEditor=page.getByRole('dialog',{name:'สร้างงานใหม่',exact:true});await expect(thaiEditor).toBeVisible();await expect(thaiEditor.getByLabel('ชื่องาน *')).toHaveValue('Synthetic draft ภาษาไทย');await expect(thaiEditor.getByLabel('รายละเอียด')).toHaveValue('Keep this draft after switching language');await expect(thaiEditor.getByLabel('Estimate hours')).toHaveValue('3.5');
  await expect.poll(()=>page.evaluate(()=>Boolean(document.querySelector('dialog:modal')?.contains(document.activeElement)))).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  for(const button of [thaiEditor.getByRole('button',{name:'ภาษาไทย',exact:true}),thaiEditor.getByRole('button',{name:'English',exact:true})])expect(await button.evaluate(element=>{const r=element.getBoundingClientRect();return [[r.left+2,r.top+2],[r.right-2,r.top+2],[r.left+2,r.bottom-2],[r.right-2,r.bottom-2]].every(([x,y])=>{const hit=document.elementFromPoint(x,y);return !!hit&&(hit===element||element.contains(hit));});})).toBe(true);
  const accessibility=await new AxeBuilder({page}).include('dialog.app-dialog').analyze();expect(accessibility.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);
  if(fixture.width===320)await page.screenshot({path:info.outputPath('task-draft-language-mobile.png')});expect(denied).toEqual([]);
 });});
}

test('language-triggered scope revalidation hides then restores a volatile draft',async({page,context})=>{
 const denied=await isolate(context);const editor=await begin(page,true);let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 const base=test.info().project.use.baseURL!;await page.route('**/api/bootstrap',async route=>{if(new URL(route.request().url()).origin!==base)throw Error('Unexpected origin');arrived();await gate;await route.continue();});
 try{
  await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();await started;
  await expect(page.getByRole('dialog',{name:'Create a task',exact:true})).toHaveCount(0);release();
  const restored=page.getByRole('dialog',{name:'Create a task',exact:true});await expect(restored).toBeVisible();await expect(restored.getByLabel('Task title *')).toHaveValue('Synthetic draft ภาษาไทย');await expect(restored.getByLabel('Description')).toHaveValue('Keep this draft after switching language');
  expect(denied).toEqual([]);
 }finally{release();}
});

test('an existing Task keeps its edits and close confirmation when language changes',async({page,context})=>{
 const denied=await isolate(context);await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByRole('group',{name:'Language / ภาษา'})).toHaveCount(0);
 const editor=page.getByRole('dialog',{name:'แก้ไขงาน',exact:true});
 await page.evaluate(()=>{
  const replaceState=window.history.replaceState;
  window.history.replaceState=function(data,unused,url){
   const current=new URL(window.location.href);
   if(data!==null||!url||!current.searchParams.has('task')||new URL(url,current).searchParams.has('task'))return replaceState.call(this,data,unused,url);
   window.history.replaceState=replaceState;
   window.addEventListener('test:resume-task-editor-navigation',()=>replaceState.call(this,data,unused,url),{once:true});
   document.documentElement.dataset.testTaskEditorNavigation='held';
  };
 });
 try{
  await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-test-task-editor-navigation','held');
  await expect(detail).not.toBeVisible();
  await expect(editor).not.toBeVisible();
 }finally{
  await page.evaluate(()=>window.dispatchEvent(new Event('test:resume-task-editor-navigation')));
 }
 await editor.getByLabel('ชื่องาน *').fill('Synthetic existing edit');await editor.getByLabel('รายละเอียด').fill('Keep this edited description');
 await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();const english=page.getByRole('dialog',{name:'Edit task',exact:true});await expect(english).toBeVisible();
 await expect(english.getByLabel('Task title *')).toHaveValue('Synthetic existing edit');await expect(english.getByLabel('Description')).toHaveValue('Keep this edited description');
 await english.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(english.getByText('Discard unsaved changes?')).toBeVisible();await english.getByRole('button',{name:'Keep editing',exact:true}).click();
 await expect(english.getByLabel('Task title *')).toHaveValue('Synthetic existing edit');expect(denied).toEqual([]);
});

test('switching language does not repeat an explicitly submitted pending command',async({page,context})=>{
 const denied=await isolate(context),editor=await begin(page,false),commands:unknown[]=[];let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 const base=test.info().project.use.baseURL!;await page.route('**/api/commands',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='POST')throw Error('Unexpected command');commands.push(route.request().postDataJSON());arrived();await gate;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic response unavailable'}}});});
 try{
  await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();await started;expect(commands).toHaveLength(1);
  const envelope=commands[0] as {requestId?:unknown};expect(typeof envelope.requestId).toBe('string');
  await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();const english=page.getByRole('dialog',{name:'Create a task',exact:true});await expect(english).toBeVisible();
  await expect(english.getByLabel('Task title *')).toBeDisabled();await expect(english.getByLabel('Task title *')).toHaveValue('Synthetic draft ภาษาไทย');expect(commands).toHaveLength(1);expect((commands[0] as {requestId?:unknown}).requestId).toBe(envelope.requestId);expect(denied).toEqual([]);
 }finally{release();}
});
