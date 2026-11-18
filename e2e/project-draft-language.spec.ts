import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';

async function isolate(context:BrowserContext){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;const denied:string[]=[];
 await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),method=request.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});return denied;
}

async function installSyntheticProjectScope(page:Page,state:{allowed:boolean;hold:boolean;onHeld:()=>Promise<void>}){
 const base=test.info().project.use.baseURL!;await page.route('**/api/data',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='GET')throw Error('Unexpected origin');
  if(state.hold)await state.onHeld();const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();
  body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:state.allowed,manageableTeamIds:state.allowed?body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id):[],memberships:body.data.access?.memberships??[],projectTeams:body.data.access?.projectTeams??[]};await route.fulfill({response,json:body});});
}

async function begin(page:Page,denyDraftWrites:boolean){
 if(denyDraftWrites)await page.addInitScript(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key:string,value:string){if(this===window.sessionStorage&&key.startsWith('pm-owned-draft:v2:'))throw new DOMException('Synthetic quota failure','QuotaExceededError');return original.call(this,key,value);};});
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();await page.goto('/projects');
 await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();const editor=page.getByRole('dialog',{name:'สร้างโปรเจกต์ใหม่',exact:true});await expect(editor).toBeVisible();
 await editor.getByLabel('ชื่อโปรเจกต์ *').fill('Synthetic project ภาษาไทย');await editor.getByLabel('รายละเอียด').fill('Preserve this project draft');await editor.getByLabel('วันเริ่ม', {exact:true}).fill('2026-11-16');
 const team=editor.getByLabel('ทีมของโปรเจกต์ *');await team.selectOption({index:1});return editor;
}

for(const fixture of [{name:'desktop',width:1440,height:960,deny:false},{name:'mobile with blocked draft storage',width:320,height:800,deny:true}] as const){
 test.describe(fixture.name,()=>{test.use({hasTouch:fixture.width===320});test('switching languages preserves an unsaved Project draft without commands',async({page,context},info)=>{
  await page.setViewportSize({width:fixture.width,height:fixture.height});const denied=await isolate(context),state={allowed:true,hold:false,onHeld:async()=>{}};await installSyntheticProjectScope(page,state);const editor=await begin(page,fixture.deny);
  const team=await editor.getByLabel('ทีมของโปรเจกต์ *').inputValue(),english=editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true});await expect(english).toBeVisible();
  if(fixture.width===320)await english.tap();else{await english.focus();await english.press('Enter');}
  const en=page.getByRole('dialog',{name:'Create a project',exact:true});await expect(en).toBeVisible();await expect(en.getByLabel('Project title *')).toHaveValue('Synthetic project ภาษาไทย');await expect(en.getByLabel('Description')).toHaveValue('Preserve this project draft');await expect(en.getByLabel('Start date',{exact:true})).toHaveValue('2026-11-16');await expect(en.getByLabel('Project Team *')).toHaveValue(team);
  const thai=en.getByRole('button',{name:'ภาษาไทย',exact:true});if(fixture.width===320)await thai.tap();else await thai.click();const th=page.getByRole('dialog',{name:'สร้างโปรเจกต์ใหม่',exact:true});await expect(th).toBeVisible();await expect(th.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Synthetic project ภาษาไทย');await expect(th.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(team);
  await expect.poll(()=>page.evaluate(()=>Boolean(document.querySelector('dialog:modal')?.contains(document.activeElement)))).toBe(true);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  for(const button of [th.getByRole('button',{name:'ภาษาไทย',exact:true}),th.getByRole('button',{name:'English',exact:true})])expect(await button.evaluate(element=>{const r=element.getBoundingClientRect();return [[r.left+2,r.top+2],[r.right-2,r.top+2],[r.left+2,r.bottom-2],[r.right-2,r.bottom-2]].every(([x,y])=>{const hit=document.elementFromPoint(x,y);return !!hit&&(hit===element||element.contains(hit));});})).toBe(true);
  const a11y=await new AxeBuilder({page}).include('dialog.app-dialog').analyze();expect(a11y.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);if(fixture.width===320)await page.screenshot({path:info.outputPath('project-draft-language-mobile.png')});expect(denied).toEqual([]);
 });});
}

test('language refresh hides a volatile Project draft after revoked access and restores it only after revalidation',async({page,context})=>{
 const denied=await isolate(context);let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 const state={allowed:true,hold:false,onHeld:async()=>{arrived();await gate;}};await installSyntheticProjectScope(page,state);const editor=await begin(page,true);
 state.allowed=false;state.hold=true;try{await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();await started;
  await expect(page.getByRole('dialog',{name:'Create a project',exact:true})).toHaveCount(0);expect(await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;})).toBe(true);state.hold=false;release();await expect(page.getByText('This Project draft is unavailable because the Project or permission is unavailable.')).toBeVisible();
  await expect(page.getByText('Synthetic project ภาษาไทย')).toHaveCount(0);state.allowed=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();
  const restored=page.getByRole('dialog',{name:'Create a project',exact:true});await expect(restored).toBeVisible();await expect(restored.getByLabel('Project title *')).toHaveValue('Synthetic project ภาษาไทย');await expect(restored.getByLabel('Description')).toHaveValue('Preserve this project draft');expect(denied).toEqual([]);
 }finally{release();}
});

test('an existing Project keeps its edits and close confirmation after switching languages',async({page,context})=>{
 const denied=await isolate(context),state={allowed:true,hold:false,onHeld:async()=>{}};await installSyntheticProjectScope(page,state);await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();await page.goto('/projects');
 await page.getByRole('button',{name:/แก้ไขโปรเจกต์/}).first().click();const editor=page.getByRole('dialog',{name:'แก้ไขโปรเจกต์',exact:true});await editor.getByLabel('ชื่อโปรเจกต์ *').fill('Synthetic edited project');await editor.getByLabel('รายละเอียด').fill('Keep the project description');
 await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();const en=page.getByRole('dialog',{name:'Edit project',exact:true});await expect(en).toBeVisible();await expect(en.getByLabel('Project title *')).toHaveValue('Synthetic edited project');
 await en.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(en.getByText('Discard unsaved changes?')).toBeVisible();await en.getByRole('button',{name:'Keep editing',exact:true}).click();await expect(en.getByLabel('Description')).toHaveValue('Keep the project description');expect(denied).toEqual([]);
});

test('switching language does not repeat an explicitly submitted pending Project command',async({page,context})=>{
 const denied=await isolate(context),state={allowed:true,hold:false,onHeld:async()=>{}};await installSyntheticProjectScope(page,state);const editor=await begin(page,false),commands:unknown[]=[];let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 const base=test.info().project.use.baseURL!;await page.route('**/api/commands',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='POST')throw Error('Unexpected command');commands.push(route.request().postDataJSON());arrived();await gate;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic response unavailable'}}});});
 try{await editor.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();await started;expect(commands).toHaveLength(1);const id=(commands[0] as {requestId?:unknown}).requestId;expect(typeof id).toBe('string');
  await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();const en=page.getByRole('dialog',{name:'Create a project',exact:true});await expect(en).toBeVisible();await expect(en.getByLabel('Project title *')).toBeDisabled();await expect(en.getByLabel('Project title *')).toHaveValue('Synthetic project ภาษาไทย');expect(commands).toHaveLength(1);expect((commands[0] as {requestId?:unknown}).requestId).toBe(id);
  release();await expect(en.getByText('A previous request may have been sent. Review its result before discarding this draft or creating a new request.')).toBeVisible();await expect(en.locator('code')).toHaveText(String(id));await expect(en.getByLabel('Project title *')).toBeDisabled();expect(commands).toHaveLength(1);expect(denied).toEqual([]);
 }finally{release();}
});

test('a Project command queued before language refresh cannot dispatch after access is revoked',async({page,context})=>{
 const denied=await isolate(context);let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 const state={allowed:true,hold:false,onHeld:async()=>{arrived();await gate;}};await installSyntheticProjectScope(page,state);const editor=await begin(page,false);
 const key=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return `pm-request:v1:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}`;});
 await page.evaluate(key=>{const state=window as unknown as {lockReady:boolean;releaseProjectLock:()=>void};state.lockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseProjectLock=resolve;state.lockReady=true;}));},key);
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {lockReady:boolean}).lockReady)).toBe(true);
 try{
  await editor.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),key)).toBe(true);
  state.allowed=false;state.hold=true;await editor.getByRole('group',{name:'Language / ภาษา'}).getByRole('button',{name:'English',exact:true}).click();await started;
  await expect(page.getByRole('dialog',{name:'Create a project',exact:true})).toHaveCount(0);await page.evaluate(()=>(window as unknown as {releaseProjectLock:()=>void}).releaseProjectLock());
  await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),key)).toBe(false);state.hold=false;release();
  await expect(page.getByText('This Project draft is unavailable because the Project or permission is unavailable.')).toBeVisible();expect(denied).toEqual([]);
 }finally{release();await page.evaluate(()=>(window as unknown as {releaseProjectLock?:()=>void}).releaseProjectLock?.());}
});
