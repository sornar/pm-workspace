import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';

async function isolate(context:BrowserContext){const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;const denied:string[]=[];await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),method=request.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});return denied;}
async function interceptRemoval(page:Page){await page.addInitScript(()=>{const remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(key:string){const denied=(window as unknown as {deniedDraftKind?:string}).deniedDraftKind;if(this===window.sessionStorage&&denied&&key.startsWith('pm-owned-draft:v2:')&&key.includes(`:${denied}:`))throw new DOMException('Synthetic removal failure','SecurityError');return remove.call(this,key);};});}
async function setDenied(page:Page,kind:string){await page.evaluate(value=>{(window as unknown as {deniedDraftKind:string}).deniedDraftKind=value;},kind);}
async function stored(page:Page,kind:string){return page.evaluate(value=>{const key=Object.keys(sessionStorage).find(item=>item.startsWith('pm-owned-draft:v2:')&&item.includes(`:${value}:`));return key?{key,value:sessionStorage.getItem(key)}:null;},kind);}
async function login(page:Page,path:string){await page.goto(path);await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();}
async function allowProjects(page:Page){const base=test.info().project.use.baseURL!;await page.route('**/api/data',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='GET')throw Error('Unexpected origin');const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:true,manageableTeamIds:body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id),memberships:body.data.access?.memberships??[],projectTeams:body.data.access?.projectTeams??[]};await route.fulfill({response,json:body});});}
async function openExisting(page:Page){await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();await page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByRole('button',{name:'แก้ไขรายละเอียด'}).click();const editor=page.getByRole('dialog',{name:'แก้ไขงาน',exact:true});await editor.getByRole('button',{name:'English',exact:true}).click();return page.getByRole('dialog',{name:'Edit task',exact:true});}

test('FTE reverted to baseline retains current input when stored deletion fails',async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);await login(page,'/tasks');let editor=await openExisting(page);const hours=editor.getByLabel('Task Plan hours');await hours.fill('7.5');const before=await stored(page,'task-effort');expect(before?.value).toContain('7.5');await setDenied(page,'task-effort');await hours.fill('');
 await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();expect(await stored(page,'task-effort')).toEqual(before);
 await editor.getByRole('button',{name:'Close and keep drafts',exact:true}).click();await expect(editor).toHaveCount(0);const edit=page.getByRole('button',{name:'Edit details',exact:true});if(!await edit.isVisible())await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();await edit.click();editor=page.getByRole('dialog',{name:'Edit task',exact:true});await expect(editor.getByLabel('Task Plan hours')).toHaveValue('');expect(await stored(page,'task-effort')).toEqual(before);expect(denied).toEqual([]);
});

test('discard confirmation prevents FTE edits and commands until Keep editing',async({page,context})=>{
 const denied=await isolate(context);await login(page,'/tasks');const editor=await openExisting(page),hours=editor.getByLabel('Task Plan hours');await hours.fill('7.5');await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();
 await expect(hours).toBeDisabled();await expect(editor.getByLabel('Task Plan week')).toBeDisabled();await expect(editor.getByLabel('Task Plan participant')).toBeDisabled();await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();await expect(editor.getByRole('button',{name:'Save supporters'})).toBeDisabled();
 await editor.getByRole('button',{name:'Keep editing',exact:true}).click();await expect(hours).toBeEnabled();await expect(hours).toHaveValue('7.5');expect(denied).toEqual([]);
});

test('a queued FTE save cannot dispatch while discard confirmation is open',async({page,context})=>{
 const denied=await isolate(context);await login(page,'/tasks');const editor=await openExisting(page);await editor.getByLabel('Task Plan hours').fill('7.5');
 const key=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return `pm-request:v1:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}`;});
 await page.evaluate(key=>{const state=window as unknown as {lockReady:boolean;releaseEffortLock:()=>void};state.lockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseEffortLock=resolve;state.lockReady=true;}));},key);await expect.poll(()=>page.evaluate(()=>(window as unknown as {lockReady:boolean}).lockReady)).toBe(true);
 try{await editor.getByRole('button',{name:'Save weekly Plan'}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),key)).toBe(true);await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();await page.evaluate(()=>(window as unknown as {releaseEffortLock:()=>void}).releaseEffortLock());
  await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),key)).toBe(false);expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBeNull();expect(denied).toEqual([]);await editor.getByRole('button',{name:'Keep editing',exact:true}).click();await expect(editor.getByLabel('Task Plan hours')).toHaveValue('7.5');
 }finally{await page.evaluate(()=>(window as unknown as {releaseEffortLock?:()=>void}).releaseEffortLock?.());}
});

for(const kind of ['task','project'] as const)test(`${kind} revert keeps the current baseline in tab memory when deletion fails`,async({page,context})=>{
 const denied=await isolate(context);
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await interceptRemoval(page);
 if(kind==='project')await allowProjects(page);
 await login(page,kind==='task'?'/tasks':'/projects');
 await page.getByRole('button',{name:kind==='task'?'Create task':'Create project',exact:true}).click();
 let editor=page.getByRole('dialog',{name:kind==='task'?'Create a task':'Create a project',exact:true}),title=editor.getByLabel(kind==='task'?'Task title *':'Project title *');
 await title.fill('Synthetic old value');
 let before:Awaited<ReturnType<typeof stored>>=null;
 await expect.poll(async()=>{
  before=await stored(page,kind);
  return before?.value;
 }).toContain('Synthetic old value');
 await setDenied(page,kind);await title.fill('');
 await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();await editor.getByRole('button',{name:'Close and keep drafts',exact:true}).click();await expect(editor).toHaveCount(0);
 await page.getByRole('button',{name:kind==='task'?'Create task':'Create project',exact:true}).click();editor=page.getByRole('dialog',{name:kind==='task'?'Create a task':'Create a project',exact:true});title=editor.getByLabel(kind==='task'?'Task title *':'Project title *');await expect(title).toHaveValue('');expect(await stored(page,kind)).toEqual(before);expect(denied).toEqual([]);
});
