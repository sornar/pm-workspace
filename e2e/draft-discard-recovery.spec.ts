import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';

async function isolate(context:BrowserContext){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;const denied:string[]=[];
 await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),method=request.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});return denied;
}
async function interceptRemoval(page:Page){await page.addInitScript(()=>{const remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(key:string){const denied=(window as unknown as {deniedDraftKind?:string}).deniedDraftKind;if(this===window.sessionStorage&&denied&&key.startsWith('pm-owned-draft:v2:')&&key.includes(`:${denied}:`))throw new DOMException('Synthetic removal failure','SecurityError');return remove.call(this,key);};});}
async function setDenied(page:Page,kind:string){await page.evaluate(value=>{(window as unknown as {deniedDraftKind:string}).deniedDraftKind=value;},kind);}
async function stored(page:Page,kind:string){return page.evaluate(value=>{const k=Object.keys(sessionStorage).find(key=>key.startsWith('pm-owned-draft:v2:')&&key.includes(`:${value}:`));return k?{key:k,value:sessionStorage.getItem(k)}:null;},kind);}
async function allowProjects(page:Page){const base=test.info().project.use.baseURL!;await page.route('**/api/data',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='GET')throw Error('Unexpected origin');const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:true,manageableTeamIds:body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id),memberships:body.data.access?.memberships??[],projectTeams:body.data.access?.projectTeams??[]};await route.fulfill({response,json:body});});}
async function login(page:Page,path:string){await page.goto(path);await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();}
async function english(page:Page){
 const dialog=page.getByRole('dialog').last();
 const button=dialog.getByRole('button',{name:'English',exact:true});
 const origin=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;
 const scopePaths=new URL(page.url()).pathname==='/tasks'?['/api/task-context','/api/data']:['/api/data'];
 const [scope]=await Promise.all([
  page.waitForResponse(response=>scopePaths.some(path=>response.url()===origin+path)&&response.request().method()==='GET'&&response.ok()),
  button.click(),
 ]);
 expect(await scope.finished()).toBeNull();
 await expect(button).toHaveAttribute('aria-pressed','true');
 await expect(dialog).toBeVisible();
}

for(const kind of ['task','project'] as const){test(`${kind}: failed discard keeps the editor and stored bytes until an explicit successful retry`,async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);if(kind==='project')await allowProjects(page);await login(page,kind==='task'?'/tasks':'/projects');
 await page.getByRole('button',{name:kind==='task'?'สร้างงาน':'สร้างโปรเจกต์',exact:true}).click();await english(page);
 const editor=page.getByRole('dialog',{name:kind==='task'?'Create a task':'Create a project',exact:true});await editor.getByLabel(kind==='task'?'Task title *':'Project title *').fill('Synthetic discard recovery');const before=await stored(page,kind);expect(before?.value).toContain('Synthetic discard recovery');
 await setDenied(page,kind);await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(editor).toBeVisible();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();expect(await stored(page,kind)).toEqual(before);
 await setDenied(page,'');await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor).toHaveCount(0);expect(await stored(page,kind)).toBeNull();expect(denied).toEqual([]);
});}

test('returning a Project to its baseline does not hide a failed stored-draft deletion',async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);await allowProjects(page);await login(page,'/projects');await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();await english(page);
 const editor=page.getByRole('dialog',{name:'Create a project',exact:true}),title=editor.getByLabel('Project title *');await title.fill('Synthetic reverted project');const before=await stored(page,'project');await setDenied(page,'project');await title.fill('');
 await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await expect(editor).toBeVisible();await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();expect(await stored(page,'project')).toEqual(before);await setDenied(page,'');await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor).toHaveCount(0);expect(denied).toEqual([]);
});

test('partial Task and FTE removal preserves both inputs in the open editor',async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);await login(page,'/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();await page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await english(page);
 const editor=page.getByRole('dialog',{name:'Edit task',exact:true});await editor.getByLabel('Task title *').fill('Synthetic task with FTE');await editor.getByLabel('Task Plan hours').fill('7.5');const beforeEffort=await stored(page,'task-effort');expect(beforeEffort?.value).toContain('7.5');
 await setDenied(page,'task-effort');await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();
 await expect(editor.getByLabel('Task title *')).toHaveValue('Synthetic task with FTE');await expect(editor.getByLabel('Task Plan hours')).toHaveValue('7.5');expect(await stored(page,'task')).toBeNull();expect(await stored(page,'task-effort')).toEqual(beforeEffort);
 await setDenied(page,'');await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor).toHaveCount(0);expect(await stored(page,'task-effort')).toBeNull();expect(denied).toEqual([]);
});

test('an older Project draft stays visible when storage refuses its deletion',async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);await allowProjects(page);await login(page,'/projects');await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();
 const first=page.getByRole('dialog',{name:'สร้างโปรเจกต์ใหม่',exact:true});await first.getByLabel('ชื่อโปรเจกต์ *').fill('Synthetic older draft');const saved=await stored(page,'project');expect(saved).not.toBeNull();
 await page.evaluate(key=>{const value=JSON.parse(sessionStorage.getItem(key)!);value.payload.version=-1;sessionStorage.setItem(key,JSON.stringify(value));},saved!.key);await page.reload();
 await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();await english(page);const editor=page.getByRole('dialog',{name:'Create a project',exact:true});await expect(editor.getByText('Synthetic older draft')).toBeVisible();const before=await stored(page,'project');
 await setDenied(page,'project');await editor.getByRole('button',{name:'Discard saved draft',exact:true}).click();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();await expect(editor.getByText('Synthetic older draft')).toBeVisible();expect(await stored(page,'project')).toEqual(before);
 await setDenied(page,'');await editor.getByRole('button',{name:'Discard saved draft',exact:true}).click();await expect(editor.getByText('Synthetic older draft')).toHaveCount(0);expect(await stored(page,'project')).toBeNull();expect(denied).toEqual([]);
});

test('an unconfirmed FTE request is retained when attempting to discard the editor',async({page,context})=>{
 const denied=await isolate(context),commands:unknown[]=[];await interceptRemoval(page);const base=test.info().project.use.baseURL!;
 await page.route('**/api/commands',async route=>{if(new URL(route.request().url()).origin!==base||route.request().method()!=='POST')throw Error('Unexpected command');commands.push(route.request().postDataJSON());await route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic response unavailable'}}});});
 await login(page,'/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();await page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await english(page);
 const editor=page.getByRole('dialog',{name:'Edit task',exact:true});await editor.getByLabel('Task Plan hours').fill('7.5');await editor.getByRole('button',{name:'Save weekly Plan'}).click();await expect(editor.getByText('A previous FTE request may have been sent. Review its result before discarding this draft or creating a new request.')).toBeVisible();
 const effort=await stored(page,'task-effort');expect(effort?.value).toContain('requestId');await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor.getByText('Review and resolve the original request before discarding this draft.')).toBeVisible();expect(await stored(page,'task-effort')).toEqual(effort);expect(commands).toHaveLength(1);expect(denied).toEqual([]);
});

test('a memory-only Project draft remains editable and can be kept when opaque storage cannot be discarded',async({page,context})=>{
 const denied=await isolate(context);await interceptRemoval(page);await allowProjects(page);await login(page,'/projects');await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();await english(page);
 let editor=page.getByRole('dialog',{name:'Create a project',exact:true}),title=editor.getByLabel('Project title *');await title.fill('Synthetic first draft');const saved=await stored(page,'project');expect(saved).not.toBeNull();
 await page.evaluate(key=>sessionStorage.setItem(key,'opaque independently changed bytes'),saved!.key);await title.fill('Synthetic memory draft');await editor.getByRole('button',{name:'Use draft in memory',exact:true}).click();
 await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await expect(editor.getByText(/Could not verify that the draft was discarded/)).toBeVisible();
 await editor.getByRole('button',{name:'Keep editing',exact:true}).click();await expect(title).toBeEnabled();await expect(title).toHaveValue('Synthetic memory draft');
 await editor.getByRole('button',{name:'Close dialog',exact:true}).click();await editor.getByRole('button',{name:'Discard changes',exact:true}).click();await editor.getByRole('button',{name:'Close and keep drafts',exact:true}).click();await expect(editor).toHaveCount(0);
 await page.getByRole('button',{name:'Create project',exact:true}).click();editor=page.getByRole('dialog',{name:'Create a project',exact:true});title=editor.getByLabel('Project title *');await expect(title).toHaveValue('Synthetic memory draft');expect((await stored(page,'project'))?.value).toBe('opaque independently changed bytes');expect(denied).toEqual([]);
});
