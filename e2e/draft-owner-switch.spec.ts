import {test,expect,type BrowserContext,type Page} from '@playwright/test';

test.setTimeout(90_000);
type EditorKind='Task'|'Project';

function demoOrigin(baseURL=test.info().project.use.baseURL){return requireLoopbackDemoUrl(baseURL).origin;}

async function isolate(context:BrowserContext,commands:string[]){
 await context.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url()),origin=demoOrigin();
  const local=url.origin===origin;
  const demoAuth=local&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname)&&request.method()==='POST';
  if(local&&url.pathname==='/api/commands'&&request.method()==='POST'){
   commands.push(request.postDataJSON()?.command?.type??'unknown');await route.abort('blockedbyclient');return;
  }
  if(!local||url.pathname.startsWith('/api/internal/')||(!['GET','HEAD'].includes(request.method())&&!demoAuth)){await route.abort('blockedbyclient');return;}
  await route.continue();
 });
}

async function openExistingTask(page:Page){
 if(new URL(page.url()).pathname!=='/tasks')await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();
 const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();
 const editor=page.getByRole('dialog',{name:'แก้ไขงาน'});await expect(editor.getByRole('heading',{name:'FTE Effort'})).toBeVisible();
 await expect(editor.getByLabel('Task Plan hours')).toBeVisible();return editor;
}

for(const volatile of [false,true])test(`embedded FTE drafts return to the original actor after account switching${volatile?' when storage writes fail':''}`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task',volatile);const editor=await openExistingTask(page);
 const supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});const originallyChecked=await supporter.isChecked();await supporter.setChecked(!originallyChecked);
 await editor.getByLabel('Task Plan week').fill('2026-11-02');await editor.getByLabel('Task Plan hours').fill('7.5');
 if(!originallyChecked)await editor.getByLabel('Task Plan participant').selectOption('demo_mali');
 const oldWeek=await editor.getByLabel('Task Plan week').inputValue(),oldMember=await editor.getByLabel('Task Plan participant').inputValue();
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
 await switchActor(page,second,'Mali');await expect(editor).not.toBeVisible();
 if(volatile)await expect(page.getByText(/รีโหลด|ปิดแท็บ/).first()).toBeVisible();
 await switchActor(page,second,'Pakkad');const restored=await openExistingTask(page);
 await expect(restored.getByRole('checkbox',{name:'Mali · Demo'})).toBeChecked({checked:!originallyChecked});
 await expect(restored.getByLabel('Task Plan week')).toHaveValue(oldWeek);await expect(restored.getByLabel('Task Plan participant')).toHaveValue(oldMember);await expect(restored.getByLabel('Task Plan hours')).toHaveValue('7.5');
 expect(commands).toEqual([]);
});

test('embedded FTE needs an explicit review if its saved baseline changed',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let changed=false;
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(!changed||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.supporters=[...body.supporters,{id:'demo_narin',name:'Narin · Demo'}];await route.fulfill({response,json:body});});
 await login(page,'Task');const editor=await openExistingTask(page);const supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});await supporter.setChecked(!(await supporter.isChecked()));await editor.getByLabel('Task Plan hours').fill('6');
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await switchActor(page,second,'Mali');await switchActor(page,second,'Pakkad');changed=true;
 const restored=await openExistingTask(page);await expect(restored.getByText(/ข้อมูล FTE บนเซิร์ฟเวอร์เปลี่ยนแล้ว/)).toBeVisible();await expect(restored.getByLabel('Task Plan hours')).toHaveValue('6');
 await expect(restored.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();await expect(restored.getByRole('button',{name:'Save supporters'})).toBeDisabled();
 await restored.getByRole('button',{name:'ตรวจสอบแล้ว ใช้ฐานปัจจุบัน'}).click();await expect(restored.getByRole('button',{name:'Save weekly Plan'})).toBeEnabled();expect(commands).toEqual([]);
});

test('embedded FTE does not submit a supporter who is no longer available',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let inactive=false;
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(!inactive||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.data.members=body.data.members.map((member:{id:string})=>member.id==='demo_mali'?{...member,active:false}:member);await route.fulfill({response,json:body});});
 await login(page,'Task');const editor=await openExistingTask(page);const supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});if(!(await supporter.isChecked()))await supporter.check();await editor.getByLabel('Task Plan participant').selectOption('demo_mali');await editor.getByLabel('Task Plan hours').fill('6');
 const ownerId=await page.evaluate(async()=>{const {data}=await (await fetch('/api/data')).json();return data.tasks.find((task:{title:string})=>task.title==='ติดตามเงื่อนไขการจัดสรรจากทีมขาย').ownerId as string;});
 inactive=true;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(editor.getByText(/ผู้สนับสนุนในฉบับร่างไม่พร้อมใช้งาน/)).toBeVisible();await expect(editor.getByLabel('Task Plan hours')).toHaveValue('6');await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();
 await editor.getByRole('button',{name:'นำผู้สนับสนุนที่ไม่พร้อมใช้งานออก'}).click();await expect(editor.getByLabel('Task Plan hours')).toHaveValue('6');await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();
 await editor.getByLabel('Task Plan participant').selectOption(ownerId);await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeEnabled();expect(commands).toEqual([]);
});

for(const action of ['supporters','plan'] as const)test(`embedded FTE ${action} action does not submit the dirty Task form`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const editor=await openExistingTask(page);
 const title=editor.getByLabel('ชื่องาน *');await title.fill('Unsaved task remains in editor');
 await expect(editor.getByRole('button',{name:action==='supporters'?'Save supporters':'Save weekly Plan'})).toHaveAttribute('type','button');
 if(action==='supporters'){const supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});await supporter.setChecked(!(await supporter.isChecked()));await editor.getByRole('button',{name:'Save supporters'}).click();}
 else{await editor.getByLabel('Task Plan hours').fill('4');await editor.getByRole('button',{name:'Save weekly Plan'}).click();}
 await expect.poll(()=>commands.length).toBe(1);expect(commands).toEqual([action==='supporters'?'SET_TASK_SUPPORTERS':'SAVE_FTE_PLAN']);
 await expect(editor).toBeVisible();await expect(title).toHaveValue('Unsaved task remains in editor');
});

test('embedded FTE controls stay locked until the post-command baseline read finishes',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,savedSupporters:string[]|null=null,release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/fte/task?*',async route=>{if(hold){arrived();await held;}const response=await route.fetch();if(!savedSupporters||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.supporters=savedSupporters.map(id=>({id,name:id}));await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{const payload=route.request().postDataJSON();commands.push(payload.command.type);savedSupporters=payload.command.memberIds;hold=true;await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');const editor=await openExistingTask(page),supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});await supporter.setChecked(!(await supporter.isChecked()));await editor.getByLabel('Task Plan hours').fill('5');await editor.getByRole('button',{name:'Save supporters'}).click();
 await started;for(const label of ['Task Plan week','Task Plan participant','Task Plan hours']){const field=editor.getByLabel(label);await expect.poll(()=>field.evaluateAll(elements=>elements.every(element=>element.matches(':disabled')||element.getClientRects().length===0||getComputedStyle(element).visibility==='hidden'))).toBe(true);}
 hold=false;release();await expect(editor.getByLabel('Task Plan hours')).toBeEnabled();await expect(editor.getByLabel('Task Plan hours')).toHaveValue('5');expect(commands).toEqual(['SET_TASK_SUPPORTERS']);
});

test('a delayed synthetic FTE acknowledgment cannot clear another actor or the original draft',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const sent:string[]=[];let release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().command.type);arrived();await held;await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');const editor=await openExistingTask(page);await editor.getByLabel('Task Plan hours').fill('9');
 const effortKey=await page.evaluate(async()=>{const {data,session}=await (await fetch('/api/data')).json(),task=data.tasks.find((row:{title:string})=>row.title==='ติดตามเงื่อนไขการจัดสรรจากทีมขาย');return `pm-owned-draft:v2:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}:task-effort:${encodeURIComponent(task.id)}`;});
 await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),effortKey)).not.toBeNull();await editor.getByRole('button',{name:'Save weekly Plan'}).click();await started;
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');let confirmation='';second.once('dialog',async dialog=>{confirmation=dialog.message();await dialog.accept();});await switchActor(page,second,'Mali');expect(confirmation).toContain('ยังมีคำขอที่ไม่ทราบผล');const other=await openEditor(page,'Task');await other.getByLabel('ชื่องาน *').fill('Independent actor B task');
 const reply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands');release();await reply;await page.waitForTimeout(750);await expect(other.getByLabel('ชื่องาน *')).toHaveValue('Independent actor B task');expect(await page.evaluate(key=>sessionStorage.getItem(key),effortKey)).not.toBeNull();
 await switchActor(page,second,'Pakkad');const recovered=await openExistingTask(page);await expect(recovered.getByLabel('Task Plan hours')).toHaveValue('9');expect(sent).toEqual(['SAVE_FTE_PLAN']);expect(blocked).toEqual([]);
});

test('a delayed synthetic Project acknowledgment cannot clear another actor or the original draft',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const sent:string[]=[];let release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().command.type);arrived();await held;await route.fulfill({status:200,json:{result:{id:'synthetic-project',version:1}}});});
 await login(page,'Project');const a=await identity(page,'Project'),editor=await openEditor(page,'Project');await editor.getByLabel('ชื่อโปรเจกต์ *').fill('Actor A Project draft');await editor.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();await started;
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');let confirmation='';second.once('dialog',async dialog=>{confirmation=dialog.message();await dialog.accept();});await switchActor(page,second,'Mali');expect(confirmation).toContain('ยังมีคำขอที่ไม่ทราบผล');const other=await openEditor(page,'Project');await other.getByLabel('ชื่อโปรเจกต์ *').fill('Independent actor B Project');
 const reply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands');release();await reply;await page.waitForTimeout(750);await expect(other.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Independent actor B Project');expect(await page.evaluate(key=>sessionStorage.getItem(key),a.v2)).not.toBeNull();
 await switchActor(page,second,'Pakkad');const recovered=await openEditor(page,'Project');await expect(recovered.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Actor A Project draft');expect(sent).toEqual(['CREATE_PROJECT']);expect(blocked).toEqual([]);
});

test('Task Detail keeps unsaved owner input hidden during a different account load',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();
 const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),note=detail.getByLabel('ข้อความบันทึก');await note.fill('Owner A private note');
 let hold=true,release:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/task-detail?*',async route=>{if(hold)await held;await route.continue();});
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
 await switchActor(page,second,'Mali');await expect(note).not.toBeVisible();
 hold=false;release();await switchActor(page,second,'Pakkad');
 await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByLabel('ข้อความบันทึก')).toHaveValue('Owner A private note');expect(commands).toEqual([]);
});

test('Task Detail does not revive an old link editor after edit capability is revoked',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let revoked=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(!revoked||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.capabilities={manage:false,edit:false,review:false};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});
 await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();const search=detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง');await search.fill('Private link editor input');
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await switchActor(page,second,'Mali');revoked=true;await switchActor(page,second,'Pakkad');
 await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'})).toBeVisible();await expect(page.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).not.toBeVisible();await expect(page.getByText('Private link editor input')).toHaveCount(0);expect(commands).toEqual([]);
});

test('same-owner Task Detail preserves inputs after unchanged aggregate scope refresh',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});
 await detail.getByLabel('ข้อความบันทึก').fill('Unsaved detail note');await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง').fill('Unsaved link search');
 await expect(detail.getByLabel('Task Plan hours')).toBeVisible();await detail.getByLabel('Task Plan hours').fill('4.5');
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Unsaved detail note');await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toHaveValue('Unsaved link search');await expect(detail.getByLabel('Task Plan hours')).toHaveValue('4.5');expect(commands).toEqual([]);
});

test('Task Detail note survives A→null→A while a separate draft is memory-only',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task',true);const task=await openEditor(page,'Task');await task.getByLabel('ชื่องาน *').fill('Memory-only owner draft');
 await page.evaluate(()=>window.history.pushState(null,'','/tasks'));await expect(task).not.toBeVisible();await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByLabel('ข้อความบันทึก').fill('Note across signed-out state');
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await second.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await second.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const signedOut=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===401);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await signedOut;await expect(page.getByText(/รีโหลด|ปิดแท็บ/).first()).toBeVisible();
 await second.reload();await second.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const signedIn=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await signedIn;
 await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByLabel('ข้อความบันทึก')).toHaveValue('Note across signed-out state');expect(commands).toEqual([]);
});

test('same-owner Project Planning keeps memory-only input after refresh',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Project');await page.getByRole('button',{name:'แม่แบบโปรเจกต์',exact:true}).click();await page.getByRole('button',{name:'สร้างแม่แบบ',exact:true}).click();const editor=page.getByRole('dialog',{name:'สร้างแม่แบบโปรเจกต์'}),name=editor.getByLabel('ชื่อแม่แบบ *');
 await name.fill('Stored planning draft');await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('pm-planning-draft:')))).toBe(true);
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===window.sessionStorage&&key.startsWith('pm-planning-draft:'))throw new DOMException('Synthetic quota failure','QuotaExceededError');return original.call(this,key,value);};});
 await name.fill('Newer planning input in memory');await expect(editor.getByText(/เบราว์เซอร์บันทึกฉบับร่างในแท็บนี้ไม่ได้/)).toBeVisible();
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(name).toHaveValue('Newer planning input in memory');expect(commands).toEqual([]);
});

test('the newest concurrent aggregate read wins for the same actor',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let count=0,release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/data',async route=>{const response=await route.fetch(),body=await response.json(),index=++count;if(index===1){arrived();await held;}body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:index===1,manageableTeamIds:[],memberships:[],projectTeams:[]};await route.fulfill({response,json:body});});
 await login(page,'Task');const create=page.getByRole('button',{name:'สร้างงาน',exact:true}).first();await create.click();await started;await create.click();const editor=page.getByRole('dialog',{name:'สร้างงานใหม่'});await expect(editor).toBeVisible();
 const owner=editor.getByLabel('ผู้รับผิดชอบ *');await expect(owner).toBeDisabled();release();await page.waitForTimeout(750);await expect(owner).toBeDisabled();expect(commands).toEqual([]);
});

test('a shape-accepted create is not submitted again after a failed scope refresh',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);let fail=false,posts=0;await page.route('**/api/data',async route=>{if(fail){await route.fulfill({status:500,json:{error:'Synthetic scope failure'}});return;}await route.continue();});
 await page.route('**/api/commands',async route=>{posts++;fail=true;await route.fulfill({status:200,json:{result:{id:'synthetic-created-task',version:1}}});});
 await login(page,'Task');const editor=await openEditor(page,'Task');await editor.getByLabel('ชื่องาน *').fill('Accepted shape before scope failure');await editor.getByLabel('Estimate hours').fill('2');
 const failed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===500);await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();await failed;await expect(editor).not.toBeVisible();await page.waitForTimeout(5500);
 fail=false;await page.getByRole('button',{name:'ลองอีกครั้ง'}).click();await page.waitForTimeout(1000);const reopened=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 if(await reopened.isVisible()){await expect(reopened.getByRole('button',{name:'สร้างงาน',exact:true})).toBeDisabled();await reopened.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));await page.waitForTimeout(750);}
 expect(posts).toBe(1);expect(blocked).toEqual([]);
});

test('a stale stored Task draft cannot be submitted when its request marker cannot be persisted',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const id=await identity(page,'Task'),editor=await openEditor(page,'Task');await editor.getByLabel('ชื่องาน *').fill('Older stored Task draft');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===window.sessionStorage&&key.startsWith('pm-owned-draft:v2:'))throw new DOMException('Synthetic quota failure','QuotaExceededError');return original.call(this,key,value);};});
 await editor.getByLabel('ชื่องาน *').fill('Newer memory Task draft');await editor.getByLabel('Estimate hours').fill('2');await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(editor.getByText(/ยังบันทึกคำขอนี้อย่างปลอดภัยไม่ได้/)).toBeVisible();await expect(editor.getByLabel('ชื่องาน *')).toHaveValue('Newer memory Task draft');expect(commands).toEqual([]);
});

for(const choice of ['stored','memory'] as const)test(`Task draft conflict is resolved explicitly using the ${choice} copy`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const id=await identity(page,'Task'),editor=await openEditor(page,'Task'),title=editor.getByLabel('ชื่องาน *');
 await title.fill('Original local edit');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();
 await page.evaluate(key=>{const stored=JSON.parse(sessionStorage.getItem(key)!);stored.payload.fields.title='Independent stored edit';sessionStorage.setItem(key,JSON.stringify(stored));},id.v2);
 await title.fill('Newest local edit');await expect(editor.getByText(/ฉบับร่างที่เก็บไว้เปลี่ยนแปลง/)).toBeVisible();await expect(title).toBeDisabled();
 await editor.getByRole('button',{name:choice==='stored'?'ใช้ฉบับที่เก็บไว้':'ใช้ฉบับในหน่วยความจำ'}).click();await expect(title).toHaveValue(choice==='stored'?'Independent stored edit':'Newest local edit');await expect(title).toBeEnabled();expect(commands).toEqual([]);
});

test('a Task owner can restore the memory copy after the stored draft was independently deleted',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const id=await identity(page,'Task'),editor=await openEditor(page,'Task'),title=editor.getByLabel('ชื่องาน *');
 await title.fill('Original edit');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();await page.evaluate(key=>sessionStorage.removeItem(key),id.v2);await title.fill('Latest memory edit');
 await expect(editor.getByText(/ฉบับร่างที่เก็บไว้เปลี่ยนแปลง/)).toBeVisible();await editor.getByRole('button',{name:'ใช้ฉบับในหน่วยความจำ'}).click();await expect(title).toHaveValue('Latest memory edit');
 await expect.poll(()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null')?.payload?.fields?.title,id.v2)).toBe('Latest memory edit');expect(commands).toEqual([]);
});

test('a corrupt stored Task draft can be held in memory without overwriting the corrupt bytes',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const id=await identity(page,'Task'),editor=await openEditor(page,'Task'),title=editor.getByLabel('ชื่องาน *');await title.fill('Original owner input');
 await page.evaluate(key=>sessionStorage.setItem(key,'{corrupt synthetic record'),id.v2);await title.fill('New owner input');await expect(editor.getByText(/ฉบับร่างที่เก็บไว้เปลี่ยนแปลง/)).toBeVisible();
 await editor.getByRole('button',{name:'ใช้ฉบับในหน่วยความจำ'}).click();await expect(title).toHaveValue('New owner input');await expect(title).toBeEnabled();expect(await page.evaluate(key=>sessionStorage.getItem(key),id.v2)).toBe('{corrupt synthetic record');
 await page.evaluate(key=>sessionStorage.removeItem(key),id.v2);await title.fill('Recovered after storage repair');await expect.poll(()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null')?.payload?.fields?.title,id.v2)).toBe('Recovered after storage repair');expect(commands).toEqual([]);
});

for(const kind of ['Task','Project'] as const)for(const settle of ['hidden','visible'] as const)test(`a queued ${kind} submit is cancelled after scope refresh when the lock settles while ${settle}`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,kind);const id=await identity(page,kind),editor=await openEditor(page,kind),title=editor.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *');await title.fill('Queued input retained');if(kind==='Task')await editor.getByLabel('Estimate hours').fill('2');
 const lockKey=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return `pm-request:v1:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}`;});
 await page.evaluate(key=>{const state=window as unknown as {lockReady:boolean;releaseLock:()=>void};state.lockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseLock=resolve;state.lockReady=true;}));},lockKey);await expect.poll(()=>page.evaluate(()=>(window as unknown as {lockReady:boolean}).lockReady)).toBe(true);
 await editor.getByRole('button',{name:kind==='Task'?'สร้างงาน':'บันทึกโปรเจกต์',exact:true}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(true);await expect(title).toBeDisabled();
 let releaseScope:()=>void=()=>{},scopeStarted:()=>void=()=>{};const heldScope=new Promise<void>(resolve=>{releaseScope=resolve;}),scopeRead=new Promise<void>(resolve=>{scopeStarted=resolve;});await page.route('**/api/data',async route=>{scopeStarted();await heldScope;await route.continue();});
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await scopeRead;await expect(editor).not.toBeVisible();if(settle==='visible'){releaseScope();await expect(title).toBeVisible();await expect(title).toBeDisabled();}
 await page.evaluate(()=>(window as unknown as {releaseLock:()=>void}).releaseLock());await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(false);if(settle==='hidden')releaseScope();
 await expect(title).toBeEnabled();await expect(title).toHaveValue('Queued input retained');const saved=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null'),id.v2);expect(saved.payload.attempt).toBeUndefined();expect(commands).toEqual([]);
});

test('an unrelated pending FTE request cannot create a second Task attempt marker',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 await login(page,'Task');const editor=await openExistingTask(page),title=editor.getByLabel('ชื่องาน *');await title.fill('Independent Task input');await editor.getByLabel('Task Plan hours').fill('4');await editor.getByRole('button',{name:'Save weekly Plan'}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 await editor.getByRole('button',{name:'บันทึกการแก้ไข',exact:true}).click();await expect(editor.getByText(/Resolve the pending request before saving another change/)).toBeVisible();await expect(title).toHaveValue('Independent Task input');await expect(title).toBeEnabled();
 const saved=await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.includes(':task:')).map(key=>JSON.parse(sessionStorage.getItem(key)!)).find(value=>value.payload.fields.title==='Independent Task input'));expect(saved.payload.attempt).toBeUndefined();expect(requests).toHaveLength(1);expect(blocked).toEqual([]);
});

for(const kind of ['Task','Project'] as const)test(`${kind} refuses a conflicting same-ID snapshot before explicitly choosing memory`,async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);if(requests.length===1)await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});else await route.fulfill({status:200,json:{result:{id:'synthetic-create',version:1}}});});
 await login(page,kind);const id=await identity(page,kind),editor=await openEditor(page,kind),label=kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *';await editor.getByLabel(label).fill('Original request A');if(kind==='Task')await editor.getByLabel('Estimate hours').fill('2');await editor.getByRole('button',{name:kind==='Task'?'สร้างงาน':'บันทึกโปรเจกต์',exact:true}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 const raw=await page.evaluate(key=>{const saved=JSON.parse(sessionStorage.getItem(key)!);saved.payload.fields.title='Independent draft B';saved.payload.attempt.snapshot.fields.title='Independent draft B';const value=JSON.stringify(saved);sessionStorage.setItem(key,value);return value;},id.v2);
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(editor.getByText(/ฉบับร่างที่เก็บไว้เปลี่ยนแปลง/)).toBeVisible();await editor.getByRole('button',{name:'ใช้ฉบับที่เก็บไว้'}).click();await expect(editor.getByRole('button',{name:'ใช้ฉบับในหน่วยความจำ'})).toBeVisible();expect(await page.evaluate(key=>sessionStorage.getItem(key),id.v2)).toBe(raw);
  await editor.getByRole('button',{name:'ใช้ฉบับในหน่วยความจำ'}).click();
  await expect(editor.getByLabel(label)).toHaveValue('Original request A');
  await editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();
  await expect.poll(()=>requests.length).toBe(2);
  expect(requests[1]).toBe(requests[0]);
  await expect(editor).not.toBeVisible();
  // Finish the page fixtures while the context write guard is still active.
  await page.unrouteAll({behavior:'wait'});
  expect(blocked).toEqual([]);
});

for(const kind of ['Task','Project'] as const)test(`${kind} selecting the current stored conflict removes an older preview`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,kind);const id=await identity(page,kind),editor=await openEditor(page,kind),label=kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *';
 await editor.getByLabel(label).fill(`Older ${kind} version`);await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();
 await page.evaluate(key=>{const saved=JSON.parse(sessionStorage.getItem(key)!);saved.payload.version=99;sessionStorage.setItem(key,JSON.stringify(saved));},id.v2);page.once('dialog',dialog=>dialog.accept());await page.reload();
 const older=await openEditor(page,kind);await expect(older.getByText(kind==='Task'?/พบฉบับร่างจากงานเวอร์ชันก่อนหน้า/:/มีฉบับร่างจากข้อมูลรุ่นก่อน/)).toBeVisible();
 await page.evaluate(({key,kind})=>{const saved=JSON.parse(sessionStorage.getItem(key)!);saved.payload.version=0;saved.payload.fields.title=`Current stored ${kind}`;sessionStorage.setItem(key,JSON.stringify(saved));},{key:id.v2,kind});
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await switchActor(page,second,'Mali');await switchActor(page,second,'Pakkad');
 const conflict=await openEditor(page,kind);await expect(conflict.getByText(/ฉบับร่างที่เก็บไว้เปลี่ยนแปลง/)).toBeVisible();await conflict.getByRole('button',{name:'ใช้ฉบับที่เก็บไว้'}).click();
 await expect(conflict.getByText(kind==='Task'?/พบฉบับร่างจากงานเวอร์ชันก่อนหน้า/:/มีฉบับร่างจากข้อมูลรุ่นก่อน/)).toHaveCount(0);await expect(conflict.getByLabel(label)).toHaveValue(`Current stored ${kind}`);await expect(conflict.getByLabel(label)).toBeEnabled();expect(commands).toEqual([]);
});

test('Task draft is hidden and retained when permission or the Task is unavailable',async({page,context})=>{
 const commands:string[]=[],taskId='demo_task_01';await isolate(context,commands);let allowed=true,missing=false;
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:allowed,manageableTeamIds:[],memberships:[],projectTeams:[]};if(missing)body.data.tasks=body.data.tasks.filter((task:{id:string})=>task.id!==taskId);await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');const taskTitle=await page.evaluate(async id=>{const response=await fetch('/api/data');if(!response.ok)throw Error('Could not read the synthetic Task');const body=await response.json();return body.data.tasks.find((task:{id:string})=>task.id===id)?.title as string|undefined;},taskId);expect(taskTitle).toBeTruthy();await page.getByRole('button',{name:`ดูรายละเอียด ${taskTitle}`,exact:true}).click();await page.getByRole('dialog',{name:'รายละเอียดงาน'}).getByRole('button',{name:'แก้ไขรายละเอียด'}).click();
 const editor=page.getByRole('dialog',{name:'แก้ไขงาน'}),title=editor.getByLabel('ชื่องาน *');await title.fill('Task draft retained across revoked access');
 const refresh=async()=>{await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/data'&&item.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await response;};
 allowed=false;await refresh();await expect(editor).not.toBeVisible();await expect(page.getByText(/ฉบับร่างงานนี้ได้/)).toBeVisible();
 allowed=true;await refresh();await expect(title).toHaveValue('Task draft retained across revoked access');
 missing=true;await refresh();await expect(editor).not.toBeVisible();await expect(page.getByText(/ฉบับร่างงานนี้ได้/)).toBeVisible();
 missing=false;await refresh();await expect(title).toHaveValue('Task draft retained across revoked access');expect(commands).toEqual([]);
});

test('same-owner Task editor is suspended while scoped data is pending or unavailable',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let mode:'pass'|'hold'|'fail'='pass',release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/data',async route=>{if(mode==='hold'){arrived();await held;}if(mode==='fail'){await route.fulfill({status:500,json:{error:'Synthetic read failure'}});return;}await route.continue();});
 await login(page,'Task');const editor=await openExistingTask(page),title=editor.getByLabel('ชื่องาน *');await title.fill('Draft while scope is loading');await editor.locator('form').evaluate(form=>{(window as unknown as {heldForm:HTMLFormElement}).heldForm=form as HTMLFormElement;});
 const trigger=async()=>{await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});await page.evaluate(()=>window.dispatchEvent(new Event('focus')));};
 mode='hold';await trigger();await started;await expect(editor).not.toBeVisible();const attempted=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/commands'&&request.method()==='POST',{timeout:750}).then(()=>true,()=>false);await page.evaluate(()=>(window as unknown as {heldForm:HTMLFormElement}).heldForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));expect(await attempted).toBe(false);
 mode='pass';release();await expect(title).toHaveValue('Draft while scope is loading');
 mode='fail';const failed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===500);await trigger();await failed;await expect(editor).not.toBeVisible();const retry=page.getByTestId('route-data-state').getByRole('button',{name:'ลองอีกครั้ง',exact:true});await expect(retry).toBeVisible();
 mode='pass';await retry.click();await expect(title).toHaveValue('Draft while scope is loading');expect(commands).toEqual([]);
});

test('Task draft stays with its owner through A→null→B→A',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task',true);const original=await openEditor(page,'Task');await original.getByLabel('ชื่องาน *').fill('Draft across signed-out state');
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
 await second.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await second.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();
 await page.evaluate(()=>{const originalNow=Date.now.bind(Date);Date.now=()=>originalNow()+61_000;});const signedOut=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===401);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await signedOut;
 await expect(original).not.toBeVisible();await expect(page.getByRole('button',{name:/Pakkad · Demo PM/})).toBeVisible();await expect(page.getByText(/รีโหลด|ปิดแท็บ/).first()).toBeVisible();
 await second.reload();await second.getByRole('button',{name:/Mali · Demo/}).click();await expect(second.locator('.sidebar-identity')).toContainText('Mali');
 await page.evaluate(()=>{const originalNow=Date.now.bind(Date);Date.now=()=>originalNow()+61_000;});const signedIn=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await signedIn;await expect(page.locator('.sidebar-identity')).toContainText('Mali');
 const other=await openEditor(page,'Task');await expect(other.getByLabel('ชื่องาน *')).toHaveValue('');await other.getByLabel('ชื่องาน *').fill('Independent B draft');
 await switchActor(page,second,'Pakkad');const restored=await openEditor(page,'Task');await expect(restored.getByLabel('ชื่องาน *')).toHaveValue('Draft across signed-out state');expect(commands).toEqual([]);
});

test('volatile Task draft warns before reload and is not recovered in a new document',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task',true);const editor=await openEditor(page,'Task');await editor.getByLabel('ชื่องาน *').fill('Memory-only draft');
 const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await switchActor(page,second,'Mali');await expect(page.getByText(/รีโหลด|ปิดแท็บ/).first()).toBeVisible();
 const prompts:string[]=[];page.on('dialog',async dialog=>{prompts.push(dialog.type());await dialog.accept();});await page.reload();expect(prompts).toContain('beforeunload');
 await expect(page.locator('.sidebar-identity')).toContainText('Mali');await switchActor(page,second,'Pakkad');const reopened=await openEditor(page,'Task');await expect(reopened.getByLabel('ชื่องาน *')).toHaveValue('');expect(commands).toEqual([]);
});

test('English mobile Project keeps an owner-unverified legacy draft hidden',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await page.setViewportSize({width:390,height:844});await login(page,'Project');const id=await identity(page,'Project');
 const raw=JSON.stringify({fields:{title:'Legacy private mobile value',description:'private',ownerId:id.actor,startDate:'',dueDate:''},version:0});await page.evaluate(({key,raw})=>sessionStorage.setItem(key,raw),{key:id.legacy,raw});
 await page.getByRole('button',{name:'English',exact:true}).click();await page.getByRole('button',{name:'Create project',exact:true}).click();const editor=page.getByRole('dialog',{name:'Create a project'});
 await expect(editor.getByText(/older draft is retained until its owner can be verified/)).toBeVisible();await expect(editor.getByLabel('Project title *')).toHaveValue('');await expect(editor.getByText('Legacy private mobile value')).toHaveCount(0);
 await editor.getByLabel('Project title *').fill('New mobile Project draft');await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();expect(await page.evaluate(key=>sessionStorage.getItem(key),id.legacy)).toBe(raw);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(commands).toEqual([]);
});

for(const kind of ['Task','Project','FTE'] as const)test(`${kind} keeps editable input after a definite first rejection`,async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];
 await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SIMULATED_REJECTION',message:'Synthetic definite rejection',outcome:'not_committed'}}});});
 await login(page,kind==='Project'?'Project':'Task');
 const editor=kind==='FTE'?await openExistingTask(page):await openEditor(page,kind),field=editor.getByLabel(kind==='FTE'?'Task Plan hours':kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *');
 await field.fill(kind==='FTE'?'3':'Retain rejected draft');if(kind==='Task')await editor.getByLabel('Estimate hours').fill('2');
 await editor.getByRole('button',{name:kind==='FTE'?'Save weekly Plan':kind==='Task'?'สร้างงาน':'บันทึกโปรเจกต์',exact:true}).click();
 await expect.poll(()=>requests.length).toBe(1);await expect(field).toBeEnabled();await expect(field).toHaveValue(kind==='FTE'?'3':'Retain rejected draft');
 await expect(editor.getByText(/คำขอ.*ก่อนหน้าอาจถูกส่งแล้ว/)).toHaveCount(0);expect(blocked).toEqual([]);
});

test('an FTE shape acknowledgment without matching readback retains and locks the original input',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];
 await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');const editor=await openExistingTask(page);await editor.getByLabel('Task Plan hours').fill('11');await editor.getByRole('button',{name:'Save weekly Plan'}).click();
 await expect.poll(()=>requests.length).toBe(1);await expect(editor.getByLabel('Task Plan hours')).toHaveValue('11');await expect(editor.getByLabel('Task Plan hours')).toBeDisabled();
 await expect(editor.getByText(/คำขอ FTE ก่อนหน้าอาจถูกส่งแล้ว/)).toBeVisible();await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();expect(blocked).toEqual([]);
});

for(const kind of ['Task','Project','FTE'] as const)test(`${kind} local validation keeps the unsent input editable`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,kind==='Project'?'Project':'Task');const editor=kind==='FTE'?await openExistingTask(page):await openEditor(page,kind);
 const field=editor.getByLabel(kind==='FTE'?'Task Plan hours':kind==='Task'?'Estimate hours':'ชื่อโปรเจกต์ *');if(kind==='Task')await editor.getByLabel('ชื่องาน *').fill('Invalid hours remain editable');
 await field.fill(kind==='Project'?'   ':'100001');await editor.getByRole('button',{name:kind==='FTE'?'Save weekly Plan':kind==='Task'?'สร้างงาน':'บันทึกโปรเจกต์',exact:true}).click();
 await expect(editor.getByText(/VALIDATION/)).toBeVisible();await expect(field).toBeEnabled();await expect(editor.getByText(/คำขอ.*ก่อนหน้าอาจถูกส่งแล้ว/)).toHaveCount(0);expect(commands).toEqual([]);
});

test('an unknown FTE request retries with the same ID and keeps unrelated supporter input',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];let plan:{memberId:string;weekStart:string;workType:string;taskId:string;plannedHours:number}|null=null;
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(!plan||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.planAllocations=[...body.planAllocations.filter((row:{memberId:string;weekStart:string})=>row.memberId!==plan!.memberId||row.weekStart!==plan!.weekStart),{...plan,id:'synthetic-plan',version:1}];await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{const payload=route.request().postDataJSON();requests.push(payload.requestId);if(requests.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}plan=payload.command;await route.fulfill({status:200,json:{result:{id:'synthetic-plan',version:1}}});});
 await login(page,'Task');const editor=await openExistingTask(page),supporter=editor.getByRole('checkbox',{name:'Mali · Demo'}),selected=!(await supporter.isChecked());await supporter.setChecked(selected);await editor.getByLabel('Task Plan hours').fill('8');await editor.getByRole('button',{name:'Save weekly Plan'}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();await expect(editor.getByRole('button',{name:'ตรวจสอบแล้ว ปลดล็อกฉบับร่าง'})).toBeDisabled();await editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect.poll(()=>requests.length).toBe(2);expect(requests[1]).toBe(requests[0]);
 await expect(editor.getByLabel('Task Plan hours')).toHaveValue('');await expect(editor.getByLabel('Task Plan hours')).toBeEnabled();await expect(editor.getByRole('checkbox',{name:'Mali · Demo'})).toBeChecked({checked:selected});expect(blocked).toEqual([]);
});

test.describe(()=>{
 test.afterEach(async({page})=>{
  await page.unrouteAll({behavior:'wait'});
 });
 for(const kind of ['Task','Project'] as const)test(`${kind} retries an unknown request inside the editor with its original ID`,async({page,context})=>{
  const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);if(requests.length===1)await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});else await route.fulfill({status:200,json:{result:{id:'synthetic-create',version:1}}});});
  await login(page,kind);const editor=await openEditor(page,kind);await editor.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *').fill(`Retry original ${kind}`);if(kind==='Task')await editor.getByLabel('Estimate hours').fill('2');
  await editor.getByRole('button',{name:kind==='Task'?'สร้างงาน':'บันทึกโปรเจกต์',exact:true}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();await expect(editor.getByRole('button',{name:'ตรวจสอบแล้ว ปลดล็อกฉบับร่าง'})).toBeDisabled();await editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>requests.length).toBe(2);expect(requests[1]).toBe(requests[0]);await expect(editor).not.toBeVisible();expect(blocked).toEqual([]);
 });
});

test('Project retry retains its original team draft but cannot send after that team permission is revoked',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];let revoked=false;await login(page,'Project');
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json(),template=body.data.teams.find((team:{active:boolean})=>team.active);if(revoked)body.data.teams.push({...template,id:'synthetic_other_team',name:'Synthetic other team'});body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:!revoked,manageableTeamIds:revoked?['synthetic_other_team']:body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id),memberships:[],projectTeams:[]};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 const initial=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.getByRole('button',{name:'รีเฟรช',exact:true}).click();await initial;const id=await identity(page,'Project'),editor=await openEditor(page,'Project'),team=await editor.getByLabel('ทีมของโปรเจกต์ *').inputValue();await editor.getByLabel('ชื่อโปรเจกต์ *').fill('Team permission draft');await editor.getByRole('button',{name:'บันทึกโปรเจกต์'}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 revoked=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();await expect(editor.getByText(/สิทธิ์ปัจจุบันไม่อนุญาต/)).toBeVisible();await expect(editor.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Team permission draft');
 const saved=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null'),id.v2);expect(saved.payload.teamId).toBe(team);expect(saved.payload.attempt.requestId).toBe(requests[0]);expect(requests).toHaveLength(1);expect(blocked).toEqual([]);
});

test('FTE retry requires review of a changed latest baseline and keeps the original request ID',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];let changed=false,accepted=false,member='',week='',taskId='',workType='';
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(!changed||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.supporters=[...body.supporters,{id:'synthetic_supporter',name:'Synthetic supporter'}];body.planAllocations=[...body.planAllocations.filter((row:{memberId:string;weekStart:string})=>row.memberId!==member||row.weekStart!==week),{id:'synthetic-plan',memberId:member,weekStart:week,workType,taskId,plannedHours:accepted?4:7,version:1}];await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{const payload=route.request().postDataJSON();requests.push(payload.requestId);member=payload.command.memberId;week=payload.command.weekStart;taskId=payload.command.taskId;workType=payload.command.workType;if(requests.length===1)await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});else{accepted=true;await route.fulfill({status:200,json:{result:{id:'synthetic-plan',version:1}}});}});
 await login(page,'Task');const editor=await openExistingTask(page);await editor.getByLabel('Task Plan hours').fill('4');await editor.getByRole('button',{name:'Save weekly Plan'}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 changed=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/fte/task'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(editor.getByText(/ข้อมูล FTE บนเซิร์ฟเวอร์เปลี่ยนแล้ว/)).toBeVisible();await expect(editor.getByText(/ฐานเดิม \/ ล่าสุด \/ ในฉบับร่าง/)).toContainText('7h');await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();expect(requests).toHaveLength(1);
 await editor.getByRole('button',{name:'ตรวจสอบข้อมูลล่าสุดสำหรับคำขอเดิมแล้ว'}).click();await editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>requests.length).toBe(2);expect(requests[1]).toBe(requests[0]);expect(blocked).toEqual([]);
});

test('FTE retry stays disabled while the current scope FTE read is pending',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);const requests:string[]=[];let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/fte/task?*',async route=>{if(hold){arrived();await gate;}await route.continue();});await page.route('**/api/commands',async route=>{requests.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 await login(page,'Task');const editor=await openExistingTask(page);await editor.getByLabel('Task Plan hours').fill('4');await editor.getByRole('button',{name:'Save weekly Plan'}).click();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeEnabled();
 hold=true;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await started;await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();expect(requests).toHaveLength(1);
 hold=false;release();await expect(editor.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeEnabled();expect(requests).toHaveLength(1);expect(blocked).toEqual([]);
});

test('a stale FTE read cannot overwrite a newer changed baseline after scope refresh',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);await login(page,'Task');const editor=await openExistingTask(page),supporter=editor.getByRole('checkbox',{name:'Mali · Demo'});await supporter.setChecked(!(await supporter.isChecked()));await editor.getByLabel('Task Plan hours').fill('5');
 const week=await editor.getByLabel('Task Plan week').inputValue(),memberId=await editor.getByLabel('Task Plan participant').inputValue();let started=false,count=0,supporters:string[]=[];let release:()=>void=()=>{},arrived:()=>void=()=>{},newer:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),first=new Promise<void>(resolve=>{arrived=resolve;}),second=new Promise<void>(resolve=>{newer=resolve;});
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(!started||response.status()!==200){await route.fulfill({response});return;}const body=await response.json(),index=++count;body.supporters=supporters.map(id=>({id,name:id}));if(index===1){arrived();await held;}else{body.planAllocations=[...body.planAllocations.filter((row:{memberId:string;weekStart:string})=>row.memberId!==memberId||row.weekStart!==week),{id:'newer-plan',memberId,weekStart:week,workType:body.task.workType,taskId:body.task.id,plannedHours:7,version:1}];newer();}await route.fulfill({response,json:body}).catch(()=>{});});
 await page.route('**/api/commands',async route=>{supporters=route.request().postDataJSON().command.memberIds;started=true;await route.fulfill({status:200,json:{result:{id:'synthetic-supporters',version:1}}});});
 await editor.getByRole('button',{name:'Save supporters'}).click();await first;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await second;
 await expect(editor.getByText(/ข้อมูล FTE บนเซิร์ฟเวอร์เปลี่ยนแล้ว/)).toBeVisible();await expect(editor.getByLabel('Task Plan hours')).toHaveValue('5');await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();release();
 await expect(editor.getByText(/ข้อมูล FTE บนเซิร์ฟเวอร์เปลี่ยนแล้ว/)).toBeVisible();await expect(editor.getByRole('button',{name:'Save weekly Plan'})).toBeDisabled();expect(blocked).toEqual([]);
});

test('a request marker with failed readback does not send and can be reviewed after reload',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');const editor=await openEditor(page,'Task');await editor.getByLabel('ชื่องาน *').fill('Draft with uncertain local marker');await editor.getByLabel('Estimate hours').fill('2');
 await page.evaluate(()=>{const put=Storage.prototype.setItem,get=Storage.prototype.getItem;let deny=false;Storage.prototype.setItem=function(key,value){put.call(this,key,value);if(this===sessionStorage&&key.startsWith('pm-owned-draft:v2:')&&value.includes('"attempt"'))deny=true;};Storage.prototype.getItem=function(key){if(deny&&this===sessionStorage&&key.startsWith('pm-owned-draft:v2:'))throw Error('Synthetic marker readback failure');return get.call(this,key);};});
 await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();await expect(editor.getByText(/ยังบันทึกคำขอนี้อย่างปลอดภัยไม่ได้/)).toBeVisible();expect(commands).toEqual([]);
 page.once('dialog',dialog=>dialog.accept());await page.reload();const reopened=await openEditor(page,'Task');await expect(reopened.getByText(/คำขอก่อนหน้าอาจถูกส่งแล้ว/)).toBeVisible();await expect(reopened.getByLabel('ชื่องาน *')).toHaveValue('Draft with uncertain local marker');
 page.once('dialog',dialog=>dialog.accept());await reopened.getByRole('button',{name:'ตรวจสอบแล้ว ปลดล็อกฉบับร่าง'}).click();await expect(reopened.getByLabel('ชื่องาน *')).toBeEnabled();expect(commands).toEqual([]);
});

for(const kind of ['Task','Project'] as const)test(`${kind} can review a pending attempt before using an older draft`,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,kind);const id=await identity(page,kind),editor=await openEditor(page,kind),label=kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *';
 await editor.getByLabel(label).fill(`Older pending ${kind}`);await expect.poll(()=>page.evaluate(key=>sessionStorage.getItem(key),id.v2)).not.toBeNull();
 await page.evaluate(key=>{const saved=JSON.parse(sessionStorage.getItem(key)!);saved.payload.version=99;saved.payload.attempt={requestId:'synthetic-older-attempt',snapshot:{...saved.payload}};sessionStorage.setItem(key,JSON.stringify(saved));},id.v2);
 page.once('dialog',dialog=>dialog.accept());await page.reload();const restored=await openEditor(page,kind);await expect(restored.getByText(/คำขอก่อนหน้าอาจถูกส่งแล้ว/)).toBeVisible();
 await expect(restored.getByText(kind==='Task'?/พบฉบับร่างจากงานเวอร์ชันก่อนหน้า/:/มีฉบับร่างจากข้อมูลรุ่นก่อน/)).toBeVisible();page.once('dialog',dialog=>dialog.accept());await restored.getByRole('button',{name:'ตรวจสอบแล้ว ปลดล็อกฉบับร่าง'}).click();
 await restored.getByRole('button',{name:kind==='Task'?'ใช้ฉบับร่างเพื่อแก้ไข':'นำฉบับร่างมาแก้ไข'}).click();await expect(restored.getByLabel(label)).toHaveValue(`Older pending ${kind}`);expect(commands).toEqual([]);
});

test('a fresh aggregate revocation prevents an old Task Detail link editor from opening',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let revoked=false;
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200||!revoked){await route.fulfill({response});return;}const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:false,manageableTeamIds:[],memberships:[],projectTeams:[]};await route.fulfill({response,json:body});});
 await login(page,'Task');const taskId='demo_task_01';
 await page.goto(`/tasks?task=${encodeURIComponent(taskId)}`);const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'})).toBeVisible();revoked=true;
 const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await read;
 await expect(page.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).not.toBeVisible();await expect(page.getByRole('button',{name:'แก้ไขการเชื่อมโยง'})).not.toBeVisible();await expect(page.getByRole('button',{name:'บันทึกการเชื่อมโยง'})).not.toBeVisible();expect(commands).toEqual([]);
});

async function allowDemoProjectManagement(page:Page){
 await page.route('**/api/data',async route=>{
  if(new URL(route.request().url()).origin!==demoOrigin()){await route.abort('blockedbyclient');return;}
  const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}
  const body=await response.json();
  body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:true,manageableTeamIds:body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id),memberships:body.data.access?.memberships??[],projectTeams:body.data.access?.projectTeams??[]};
  await route.fulfill({response,json:body});
 });
}

async function login(page:Page,kind:EditorKind,denyDraftWrites=false){
 if(denyDraftWrites)await page.addInitScript(()=>{
  const original=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key:string,value:string){if(this===window.sessionStorage&&key.startsWith('pm-owned-draft:v2:'))throw new DOMException('Synthetic quota failure','QuotaExceededError');return original.call(this,key,value);};
 });
 if(kind==='Project')await allowDemoProjectManagement(page);
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 if(kind==='Project')await page.goto('/projects');
}

async function openEditor(page:Page,kind:EditorKind){
 await page.getByRole('button',{name:kind==='Task'?'สร้างงาน':'สร้างโปรเจกต์',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:kind==='Task'?'สร้างงานใหม่':'สร้างโปรเจกต์ใหม่'});await expect(dialog).toBeVisible();return dialog;
}

async function identity(page:Page,kind:EditorKind){
 return page.evaluate(async kind=>{
  const response=await fetch('/api/bootstrap');if(!response.ok)throw Error('bootstrap unavailable');
  const {session}=await response.json(),scope=session.workspaceId??session.mode,actor=session.actor.id;
  const k=kind==='Task'?'task':'project',id=kind==='Task'?'new:':'new';
  return {actor,v2:`pm-owned-draft:v2:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}:${k}:${encodeURIComponent(id)}`,
   legacy:kind==='Task'?`pm-draft:${scope}:${actor}:${id}`:`pm-project-draft:${scope}:${actor}:${id}`};
 },kind);
}

async function switchActor(first:Page,second:Page,actor:'Pakkad'|'Mali'){
 await second.bringToFront();await second.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();
 await second.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();
 await second.getByRole('button',{name:actor==='Pakkad'?/Pakkad · Demo PM/:/Mali · Demo/}).click();
 await expect(second.locator('.sidebar-identity')).toContainText(actor);
 await first.bringToFront();await expect.poll(()=>first.evaluate(()=>document.visibilityState)).toBe('visible');
 const refresh=first.waitForResponse(r=>new URL(r.url()).pathname==='/api/bootstrap'&&r.status()===200,{timeout:15000});
 await first.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refresh;
 await expect(first.locator('.sidebar-identity')).toContainText(actor);
}

for(const kind of ['Task','Project'] as const){
 test(`${kind}: same-actor reauthentication keeps the original editor`,async({page,context})=>{
  const commands:string[]=[];await isolate(context,commands);await login(page,kind);const dialog=await openEditor(page,kind);
  const title=dialog.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *');await title.fill(`Same owner ${kind}`);
  const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
  await switchActor(page,second,'Pakkad');await expect(title).toHaveValue(`Same owner ${kind}`);expect(commands).toEqual([]);
 });

 for(const volatile of [false,true])test(`${kind}: A→B→A keeps separate drafts${volatile?' when storage writes fail':''}`,async({page,context})=>{
  const commands:string[]=[];await isolate(context,commands);await login(page,kind,volatile);const a=await identity(page,kind);
  const old=await openEditor(page,kind),field=old.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *'),aTitle=`Owner A ${kind}`;
  await field.fill(aTitle);if(kind==='Task')await old.getByLabel('Estimate hours').fill('1');
  if(!volatile)await expect.poll(()=>page.evaluate(({v2,legacy})=>sessionStorage.getItem(v2)??sessionStorage.getItem(legacy),a)).not.toBeNull();
  await old.locator('form').evaluate(form=>{(window as unknown as {oldOwnerForm:HTMLFormElement}).oldOwnerForm=form as HTMLFormElement;});
  const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');
  await switchActor(page,second,'Mali');await expect(old).not.toBeVisible();
  const b=await identity(page,kind);expect(b.actor).not.toBe(a.actor);
  if(!volatile)await expect.poll(()=>page.evaluate(k=>sessionStorage.getItem(k),a.v2)).not.toBeNull();
  const staleRequest=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/commands'&&r.method()==='POST',{timeout:750}).then(()=>true,()=>false);
  await page.evaluate(()=>{(window as unknown as {oldOwnerForm:HTMLFormElement}).oldOwnerForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  expect(await staleRequest).toBe(false);expect(commands).toEqual([]);
  const fresh=await openEditor(page,kind),bField=fresh.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *');
  await expect(bField).toHaveValue('');await bField.fill(`Owner B ${kind}`);
  if(!volatile)await expect.poll(()=>page.evaluate(k=>sessionStorage.getItem(k),b.v2)).not.toBeNull();
  else await expect(page.getByText(/รีโหลด|ปิดแท็บ/).first()).toBeVisible();
  await switchActor(page,second,'Pakkad');await expect(fresh).not.toBeVisible();
  const restored=await openEditor(page,kind);await expect(restored.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *')).toHaveValue(aTitle);
  expect(commands).toEqual([]);
 });

 test(`${kind}: owner-unverified legacy storage remains hidden and unchanged`,async({page,context})=>{
  const commands:string[]=[];await isolate(context,commands);await login(page,kind);const id=await identity(page,kind);
  const fields=kind==='Task'?{title:`Legacy secret ${kind}`,description:'legacy',workstream:'MASTER_DATA',projectId:'',ownerId:id.actor,priority:'NORMAL',plannedStartDate:'',dueDate:'',requiresReview:false,workType:'BAU',estimatedHours:1}:{title:`Legacy secret ${kind}`,description:'legacy',ownerId:id.actor,startDate:'',dueDate:''};
  const raw=JSON.stringify({fields,version:0,...(kind==='Task'?{parentVersion:0}:{})});
  await page.evaluate(({key,raw})=>sessionStorage.setItem(key,raw),{key:id.legacy,raw});
  const dialog=await openEditor(page,kind),field=dialog.getByLabel(kind==='Task'?'ชื่องาน *':'ชื่อโปรเจกต์ *');
  await expect(field).toHaveValue('');await expect(dialog.getByText(`Legacy secret ${kind}`)).toHaveCount(0);
  await field.fill(`New guarded ${kind}`);await expect.poll(()=>page.evaluate(k=>sessionStorage.getItem(k),id.v2)).not.toBeNull();
  expect(await page.evaluate(k=>sessionStorage.getItem(k),id.legacy)).toBe(raw);expect(commands).toEqual([]);
 });
}

test('Detail preserves same-owner input after an unrelated aggregate change',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let change=false;
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(!change||response.status()!==200){await route.fulfill({response});return;}const body=await response.json(),other=body.data.tasks.find((task:{title:string})=>task.title!=='ติดตามเงื่อนไขการจัดสรรจากทีมขาย');if(!other)throw Error('No independent synthetic Task');other.title+=' [synthetic unrelated change]';await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});
 await detail.getByLabel('ข้อความบันทึก').fill('Owner input must survive');await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง').fill('Owner link search');
 change=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Owner input must survive');await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toHaveValue('Owner link search');expect(commands).toEqual([]);
});

test('Detail late note acknowledgment preserves newer input',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;message:string}}>=[];await isolate(context,blocked);let release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());arrived();await held;await route.fulfill({status:200,json:{result:{id:'synthetic-update',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),note=detail.getByLabel('ข้อความบันทึก');
 await note.fill('First note');await detail.getByRole('button',{name:'เพิ่มบันทึก'}).click();await started;await note.fill('Newer unsent note');const reply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands');release();await reply;
 await expect(note).toHaveValue('Newer unsent note');expect(sent).toHaveLength(1);expect(sent[0].command).toMatchObject({type:'ADD_UPDATE',message:'First note'});expect(sent[0].requestId).toBeTruthy();expect(blocked).toEqual([]);
});

test('Detail queued note does not post after same-owner edit permission is revoked',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let revoked=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(!revoked||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.capabilities={manage:false,edit:false,review:false};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),note=detail.getByLabel('ข้อความบันทึก');await note.fill('Queued owner note');
 const lockKey=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return `pm-request:v1:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}`;});
 await page.evaluate(key=>{const state=window as unknown as {lockReady:boolean;releaseLock:()=>void};state.lockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseLock=resolve;state.lockReady=true;}));},lockKey);await expect.poll(()=>page.evaluate(()=>(window as unknown as {lockReady:boolean}).lockReady)).toBe(true);
 await detail.getByRole('button',{name:'เพิ่มบันทึก'}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(true);
 revoked=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(note).not.toBeVisible();
 await page.evaluate(()=>(window as unknown as {releaseLock:()=>void}).releaseLock());await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(false);expect(commands).toEqual([]);
 revoked=false;const restored=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await restored;await expect(note).toHaveValue('Queued owner note');expect(commands).toEqual([]);
});

test('Detail retries an unknown note with the original ID while retaining newer input',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;message:string}}>=[];await isolate(context,blocked);
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'synthetic-update',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),note=detail.getByLabel('ข้อความบันทึก');
 await note.fill('Original uncertain note');await detail.getByRole('button',{name:'เพิ่มบันทึก'}).click();const retry=detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeVisible();await note.fill('Newer unsent note');await retry.click();
 await expect.poll(()=>sent.length).toBe(2);await expect(note).toHaveValue('Newer unsent note');expect(sent[0].requestId).toBeTruthy();expect(sent[1]).toEqual(sent[0]);expect(sent[0].command).toMatchObject({type:'ADD_UPDATE',message:'Original uncertain note'});expect(blocked).toEqual([]);
});

test('Detail hides stale FTE names while the refreshed scope read is held',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let phase:'old'|'held'='old',release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(phase==='held'){arrived();await held;}if(body.participantEffort.length)body.participantEffort[0].memberName=phase==='old'?'Synthetic stale FTE name':'Synthetic current FTE name';await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByText('Synthetic stale FTE name')).toBeVisible();
 await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan hours').fill('4.5');phase='held';const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(detail.getByText('Synthetic stale FTE name')).toHaveCount(0);await started;release();await expect(detail.getByText('Synthetic current FTE name')).toBeVisible();await expect(detail.getByLabel('Task Plan hours')).toHaveValue('4.5');expect(commands).toEqual([]);
});

test('Detail FTE retries an unknown supporter request with the same ID and keeps unsent Plan',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;memberIds:string[]}}>=[];await isolate(context,blocked);let confirmed=false;
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(!confirmed||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(!body.supporters.some((member:{id:string})=>member.id==='demo_mali'))body.supporters.push({id:'demo_mali',name:'Mali · Demo'});await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}confirmed=true;await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan hours').fill('4.5');await detail.getByRole('checkbox',{name:'Mali · Demo'}).check();await detail.getByRole('button',{name:'Save supporters'}).click();
 const retry=detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeVisible();await detail.getByLabel('Task Plan hours').fill('6');await retry.click();await expect.poll(()=>sent.length).toBe(2);await expect(detail.getByLabel('Task Plan hours')).toHaveValue('6');await expect(detail.getByRole('checkbox',{name:'Mali · Demo'})).toBeChecked();expect(sent[0].requestId).toBeTruthy();expect(sent[1]).toEqual(sent[0]);expect(sent[0].command.type).toBe('SET_TASK_SUPPORTERS');expect(blocked).toEqual([]);
});

test('Detail FTE reload keeps the original journal without automatically resending',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();let detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan hours').fill('4.5');await detail.getByRole('checkbox',{name:'Mali · Demo'}).check();await detail.getByRole('button',{name:'Save supporters'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const original=sent[0].requestId;
 await page.reload();detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByText(original,{exact:true})).toBeVisible();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();await expect(detail.getByLabel('Task Plan hours')).toHaveValue('');await page.waitForTimeout(750);expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});

test('Detail Schedule keeps a decision note bound to its original pending request',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let request='synthetic-due-a';
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange={id:request,fromDueDate:'2026-10-10',toDueDate:'2026-10-15',reasonCategory:'OTHER',reasonDetail:'Synthetic reason',status:'REQUESTED',requestedBy:'demo_pm',requestedAt:'2026-10-01T00:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),decision=detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'});await decision.fill('Decision for request A');
 const refresh=async()=>{const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/task-detail'&&item.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await response;};
 request='synthetic-due-b';await refresh();await expect(decision).toHaveValue('');await expect(detail.getByText('Decision for request A',{exact:true})).toBeVisible();await expect(detail.getByRole('button',{name:'ตรวจสอบและใช้กับเวอร์ชันปัจจุบัน'})).toHaveCount(0);request='synthetic-due-a';await refresh();await expect(decision).toHaveValue('Decision for request A');expect(commands).toEqual([]);
});

test('Detail Schedule can review a decision draft after only the Task version changes',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let version=1;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.version=version;body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange={id:'synthetic-due-a',fromDueDate:'2026-10-10',toDueDate:'2026-10-15',reasonCategory:'OTHER',reasonDetail:'Synthetic reason',status:'REQUESTED',requestedBy:'demo_pm',requestedAt:'2026-10-01T00:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),decision=detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'});await decision.fill('Decision for version one');version=2;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(decision).toHaveValue('');await expect(detail.getByText('Decision for version one',{exact:true})).toBeVisible();await detail.getByRole('button',{name:'ตรวจสอบและใช้กับเวอร์ชันปัจจุบัน'}).click();await expect(decision).toHaveValue('Decision for version one');expect(commands).toEqual([]);
});

test('Detail Schedule requires review when the owner and manager action changes',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let manager=true;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.ownerId='demo_pm';body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange=null;body.capabilities={manage:manager,edit:true,review:manager};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),schedule=detail.getByRole('region',{name:'Task schedule performance'});await schedule.getByLabel('New Task Due').fill('2026-12-01');await schedule.getByLabel('Due change detail').fill('Keep this due draft');
 manager=false;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(schedule.getByLabel('Due change detail')).toHaveValue('Keep this due draft');await expect(schedule.getByRole('button',{name:'ส่งคำขอ'})).toBeDisabled();expect(commands).toEqual([]);await schedule.getByRole('button',{name:'ตรวจสอบแล้ว ใช้สิทธิ์ปัจจุบัน'}).click();await expect(schedule.getByRole('button',{name:'ส่งคำขอ'})).toBeEnabled();await schedule.getByRole('button',{name:'ส่งคำขอ'}).click();await expect.poll(()=>commands.length).toBe(1);expect(commands).toEqual(['REQUEST_TASK_DUE_CHANGE']);
});

test('Detail outcome picker retains search but hides old results during a scope refresh',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let phase:'old'|'held'='old',release:()=>void=()=>{},arrived:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/outcomes?*',async route=>{if(phase==='held'){arrived();await held;}const name=phase==='old'?'Synthetic old outcome':'Synthetic current outcome';await route.fulfill({json:{items:[{kpiId:987,kpi:{id:987,name,teamId:'synthetic',workstreamId:null,target:1,actual:0,unit:'',ratingGrade:1},availability:'AVAILABLE',links:[],delivery:{linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0}}],total:1,nextCursor:null}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),outcomes=detail.getByRole('region',{name:'ผลลัพธ์ที่เชื่อมโยง'});await expect(outcomes.getByText('Synthetic old outcome')).toBeVisible();await outcomes.getByRole('button',{name:'เชื่อม KPI'}).click();await outcomes.getByRole('searchbox',{name:'ค้นหา KPI'}).fill('Retained picker search');
 phase='held';const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(outcomes.getByText('Synthetic old outcome')).toHaveCount(0);await expect(outcomes.getByRole('searchbox',{name:'ค้นหา KPI'})).toHaveValue('Retained picker search');await started;release();await expect(outcomes.getByText('Synthetic current outcome').first()).toBeVisible();expect(commands).toEqual([]);
});

test('Detail outcome retries an unknown link with the same ID and retains newer search',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;kpiId:number}}>=[];await isolate(context,blocked);
 await page.route('**/api/outcomes?*',route=>route.fulfill({json:{items:[{kpiId:987,kpi:{id:987,name:'Synthetic KPI',teamId:'synthetic',workstreamId:null,target:1,actual:0,unit:'',ratingGrade:1},availability:'AVAILABLE',links:[],delivery:{linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0}}],total:1,nextCursor:null}}));
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'synthetic-outcome',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),outcomes=detail.getByRole('region',{name:'ผลลัพธ์ที่เชื่อมโยง'});await outcomes.getByRole('button',{name:'เชื่อม KPI'}).click();const search=outcomes.getByRole('searchbox',{name:'ค้นหา KPI'});await search.fill('First search');await outcomes.getByRole('button',{name:'เชื่อม Synthetic KPI'}).click();const retry=outcomes.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeEnabled();await search.fill('Newer unsent search');await retry.click();await expect.poll(()=>sent.length).toBe(2);await expect(search).toHaveValue('Newer unsent search');expect(sent[0].requestId).toBeTruthy();expect(sent[1]).toEqual(sent[0]);expect(sent[0].command).toMatchObject({type:'LINK_OUTCOME',kpiId:987});expect(blocked).toEqual([]);
});

test('Detail holds a changed-scope link draft but permits a fresh editor after discard',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let changed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(!changed||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.members.push({id:'synthetic-scope-member',name:'Synthetic scope member',active:true});await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง').fill('Held link draft');
 changed=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await expect(detail.getByText(/พักฉบับร่างการเชื่อมโยงไว้/)).toBeVisible();await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toHaveCount(0);expect(commands).toEqual([]);await detail.getByRole('button',{name:'ละทิ้งฉบับร่างและเลือกจากข้อมูลล่าสุด'}).click();await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toHaveValue('');await expect(detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'})).toBeEnabled();expect(commands).toEqual([]);
});

test('Fresh Detail link editing retains existing behavior when a simulated peer is hidden',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{command:{type:string;expectedTaskIds:string[]}}>=[];await isolate(context,blocked);
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.capabilities={manage:false,edit:true,review:false};await route.fulfill({response,json:body});});
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:false,manageableTeamIds:[],memberships:[],projectTeams:[]};body.data.tasks=body.data.tasks.filter((task:{id:string})=>task.id!=='synthetic-hidden-task');body.data.links=body.data.links.filter((link:{sourceId:string;targetId:string})=>link.sourceId!=='synthetic-hidden-task'&&link.targetId!=='synthetic-hidden-task');await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());await route.fulfill({status:409,json:{error:{code:'CONFLICT',message:'Synthetic full link set changed',outcome:'not_committed'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await expect(detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'})).toBeEnabled();await detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'}).click();await expect.poll(()=>sent.length).toBe(1);expect(sent[0].command.type).toBe('SET_LINKS');expect(sent[0].command.expectedTaskIds).not.toContain('synthetic-hidden-task');await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toBeVisible();expect(blocked).toEqual([]);
});

test('Detail held link draft cannot retry an uncertain request after scope changes',async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let changed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(!changed||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.members.push({id:'synthetic-scope-member',name:'Synthetic scope member',active:true});await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง').fill('Held uncertain link');await detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();changed=true;
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(detail.getByText(/พักฉบับร่างการเชื่อมโยงไว้/)).toBeVisible();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();await page.waitForTimeout(500);expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});

test('Detail reviews a same-ID note acknowledgment after the scope generation changes',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;message:string}}>=[];await isolate(context,blocked);await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'synthetic-update',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),note=detail.getByLabel('ข้อความบันทึก');await note.fill('Review uncertain note');await detail.getByRole('button',{name:'เพิ่มบันทึก'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;
 await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);await expect(note).toHaveValue('Review uncertain note');await expect(detail.getByRole('button',{name:'เพิ่มบันทึก'})).toBeDisabled();await detail.getByRole('button',{name:'ตรวจสอบแล้ว ดำเนินการต่อ'}).click();await expect(detail.getByRole('button',{name:'เพิ่มบันทึก'})).toBeEnabled();expect(blocked).toEqual([]);
});

test('Detail link editor initializes selection from the fresh aggregate after a held read',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{command:{type:string;taskIds:string[];expectedTaskIds:string[]}}>=[];await isolate(context,blocked);let held=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.related=[{...body.task,id:'demo_task_01',title:'Synthetic peer A'}];await route.fulfill({response,json:body});});
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(!held||response.status()!==200){await route.fulfill({response});return;}arrived();await gate;const body=await response.json();for(const task of body.data.tasks){if(task.id==='demo_task_01')task.title='Synthetic peer A';if(task.id==='demo_task_02')task.title='Synthetic peer B';}body.data.links=[{id:'synthetic-link',sourceId:'demo_task_03',targetId:'demo_task_02',active:true,version:1}];await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());await route.fulfill({status:409,json:{error:{code:'CONFLICT',message:'Synthetic stop',outcome:'not_committed'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});held=true;await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await started;release();await expect(detail.getByRole('checkbox',{name:/Synthetic peer B/})).toBeChecked();await expect(detail.getByRole('checkbox',{name:/Synthetic peer A/})).not.toBeChecked();await detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'}).click();await expect.poll(()=>sent.length).toBe(1);expect(sent[0].command).toMatchObject({type:'SET_LINKS',taskIds:['demo_task_02'],expectedTaskIds:['demo_task_02']});expect(blocked).toEqual([]);
});

test('Detail FTE hides a manager draft and recovery controls after privilege downgrade',async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let downgraded=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(downgraded){body.task.ownerId='demo_other';body.capabilities={manage:false,edit:false,review:false};}await route.fulfill({response,json:body});});
 await page.route('**/api/fte/task?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(downgraded){body.task.ownerId='demo_other';body.supporters=[{id:'demo_pm',name:'Pakkad · Demo PM'}];body.participantEffort=body.participantEffort.filter((row:{memberId:string})=>row.memberId==='demo_pm');body.planAllocations=[];}else{body.supporters=[{id:'demo_mali',name:'Mali · Demo'}];body.planAllocations=[{id:'synthetic-plan',memberId:'demo_mali',weekStart:'2026-11-02',workType:body.task.workType,taskId:body.task.id,plannedHours:8,version:1}];}await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),fte=detail.getByRole('region',{name:'FTE effort'});await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan week').fill('2026-11-02');await detail.getByLabel('Task Plan participant').selectOption('demo_mali');await detail.getByLabel('Task Plan hours').fill('9');await detail.getByRole('button',{name:'Save weekly Plan'}).click();await expect(fte.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const requestId=sent[0];
 downgraded=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(fte.getByText(requestId,{exact:true})).toHaveCount(0);await expect(fte.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toHaveCount(0);await expect(fte.getByText(/Previous \/ current \/ draft|ฐานเดิม \/ ล่าสุด \/ ในฉบับร่าง/)).toHaveCount(0);await expect(fte.getByLabel('Task Plan hours')).toHaveCount(0);expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});

test('Detail FTE retries failed readback without posting again',async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let accepted=false,failRead=true;
 await page.route('**/api/fte/task?*',async route=>{if(accepted&&failRead){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_READ',message:'Synthetic read failure'}}});return;}const response=await route.fetch();if(!accepted||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(!body.supporters.some((member:{id:string})=>member.id==='demo_mali'))body.supporters.push({id:'demo_mali',name:'Mali · Demo'});await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);accepted=true;await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),fte=detail.getByRole('region',{name:'FTE effort'});await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan hours').fill('4.5');await detail.getByRole('checkbox',{name:'Mali · Demo'}).check();await detail.getByRole('button',{name:'Save supporters'}).click();const retry=fte.getByRole('button',{name:'ลองอ่านข้อมูล FTE อีกครั้ง'});await expect(retry).toBeVisible();failRead=false;await retry.click();await expect(detail.getByLabel('Task Plan hours')).toHaveValue('4.5');await expect(detail.getByRole('checkbox',{name:'Mali · Demo'})).toBeChecked();await expect(fte.getByRole('button',{name:'ตรวจสอบแล้ว ปลดล็อกฉบับร่าง'})).toHaveCount(0);expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});

test('Detail replays a committed review using the same ID after Task version advances',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let committed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status=committed?'DONE':'IN_REVIEW';body.task.requiresReview=true;body.task.version=committed?2:1;body.capabilities={manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){committed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:2}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'อนุมัติและปิดงาน'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command.type).toBe('APPROVE_TASK');await expect(detail.getByRole('button',{name:'ตรวจสอบแล้ว ดำเนินการต่อ'})).toBeVisible();expect(blocked).toEqual([]);
});

test('Detail replays a committed Due change using the same ID after Task version advances',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let committed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.version=committed?2:1;body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange=null;body.capabilities={manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){committed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:2}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),schedule=detail.getByRole('region',{name:'Task schedule performance'});await schedule.getByLabel('New Task Due').fill('2026-12-01');await schedule.getByLabel('Due change detail').fill('Synthetic due change');await schedule.getByRole('button',{name:'เปลี่ยน Due'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command.type).toBe('CHANGE_TASK_DUE');await expect(detail.getByRole('button',{name:'ตรวจสอบแล้ว ดำเนินการต่อ'})).toBeVisible();expect(blocked).toEqual([]);
});

test('Detail replays a committed outcome unlink with its original ID after the link disappears',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let removed=false;
 await page.route('**/api/outcomes?*',route=>route.fulfill({json:{items:removed?[]:[{kpiId:987,kpi:{id:987,name:'Synthetic KPI',teamId:'synthetic',workstreamId:null,target:1,actual:0,unit:'',ratingGrade:1},availability:'AVAILABLE',links:[{link:{id:'synthetic-outcome-link',kpiId:987,targetKind:'task',targetId:'demo_task_03',version:1},target:null}],delivery:{linkedProjects:0,linkedTasks:1,openTasks:0,blockedTasks:0,overdueTasks:0}}],total:removed?0:1,nextCursor:null}}));
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){removed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'synthetic-outcome-link',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),outcomes=detail.getByRole('region',{name:'ผลลัพธ์ที่เชื่อมโยง'});await outcomes.getByRole('button',{name:'ยกเลิกการเชื่อม KPI 987'}).click();await expect(outcomes.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(outcomes.getByText('Synthetic KPI')).toHaveCount(0);const retry=outcomes.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeEnabled();await retry.click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command.type).toBe('UNLINK_OUTCOME');expect(blocked).toEqual([]);
});

test('Detail input is kept only in the current document and not browser storage',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();let detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByLabel('ข้อความบันทึก').fill('Synthetic private detail note');await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง').fill('Synthetic private link search');
 const stored=await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(value=>value.includes('Synthetic private detail note')||value.includes('Synthetic private link search')));expect(stored).toBe(false);await page.reload();detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('');await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toHaveCount(0);expect(commands).toEqual([]);
});

import {requireLoopbackDemoUrl} from './support/demo-origin';


test('Detail does not offer a different editor UPDATE_TASK journal as a review retry',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);await login(page,'Task');await page.goto('/tasks');
 const original=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();const key='pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id),envelope={requestId:'synthetic-other-editor-update',command:{type:'UPDATE_TASK',id:'demo_task_03',version:1,patch:{ownerId:'demo_mali'}}};localStorage.setItem(key,JSON.stringify(envelope));localStorage.setItem('pm-journal-sidecar:v2:'+encodeURIComponent(key),JSON.stringify({version:2,state:'pending',envelope}));return JSON.stringify(envelope);});
 await page.reload();await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toHaveCount(0);expect(commands).toEqual([]);const saved=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return localStorage.getItem('pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id));});expect(saved).toBe(original);
});

test('Detail replays a committed return using the same ID after Task version advances',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let committed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status=committed?'IN_PROGRESS':'IN_REVIEW';body.task.requiresReview=true;body.task.version=committed?2:1;body.capabilities={manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){committed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:2}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByPlaceholder('จำเป็นเมื่อส่งกลับแก้ไข').fill('Synthetic return feedback');await detail.getByRole('button',{name:'ส่งกลับแก้ไข'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command.type).toBe('RETURN_TASK');await expect(detail.getByRole('button',{name:'ตรวจสอบแล้ว ดำเนินการต่อ'})).toBeVisible();expect(blocked).toEqual([]);
});

for(const approved of [true,false])test('Detail replays a committed Due decision '+(approved?'approval':'rejection')+' after the request disappears',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;approved:boolean}}>=[];await isolate(context,blocked);let committed=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.version=committed?2:1;body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange=committed?null:{id:'synthetic-due-a',fromDueDate:'2026-10-10',toDueDate:'2026-10-15',reasonCategory:'OTHER',reasonDetail:'Synthetic reason',status:'REQUESTED',requestedBy:'demo_pm',requestedAt:'2026-10-01T00:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1};body.capabilities={manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){committed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:2}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),schedule=detail.getByRole('region',{name:'Task schedule performance'});await schedule.getByRole('textbox',{name:'บันทึกการตัดสินใจ'}).fill('Synthetic decision');await schedule.getByRole('button',{name:approved?'อนุมัติ':'ปฏิเสธ',exact:true}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command).toMatchObject({type:'DECIDE_TASK_DUE_CHANGE',approved});await expect(detail.getByRole('button',{name:'ตรวจสอบแล้ว ดำเนินการต่อ'})).toBeVisible();expect(blocked).toEqual([]);
});


test('Detail retry stays guarded after a capability change and the global banner cannot bypass it',async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let revoked=false;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(revoked)body.capabilities={manage:false,edit:false,review:false};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByLabel('ข้อความบันทึก').fill('Retry needs current permission');await detail.getByRole('button',{name:'เพิ่มบันทึก'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 const globalBanner=page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true}).locator('..');await expect(globalBanner.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();
 const lockKey=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return 'pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);});await page.evaluate(key=>{const state=window as unknown as {lockReady:boolean;releaseLock:()=>void};state.lockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseLock=resolve;state.lockReady=true;}));},lockKey);await expect.poll(()=>page.evaluate(()=>(window as unknown as {lockReady:boolean}).lockReady)).toBe(true);await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(true);
 revoked=true;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await page.evaluate(()=>(window as unknown as {releaseLock:()=>void}).releaseLock());await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),lockKey)).toBe(false);expect(sent).toHaveLength(1);await page.reload();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true}).locator('..').getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});

for(const attempted of ['plan','supporters'] as const)test('Detail FTE readback retains review for changed '+(attempted==='plan'?'supporters':'Plan')+' while reconciling '+attempted,async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let accepted=false,failRead=true;
 await page.route('**/api/fte/task?*',async route=>{if(accepted&&failRead){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_READ',message:'Synthetic read failure'}}});return;}const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.supporters=accepted?(attempted==='plan'?[{id:'demo_narin',name:'Narin · Demo'}]:[{id:'demo_mali',name:'Mali · Demo'}]):[];body.planAllocations=accepted?[{id:'synthetic-plan',memberId:'demo_pm',weekStart:'2026-11-02',workType:body.task.workType,taskId:body.task.id,plannedHours:attempted==='plan'?4.5:8,version:1,dimensions:{taskTitle:'Synthetic fetched title'},createdBy:'Synthetic fetched author'}]:[];await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);accepted=true;await route.fulfill({status:200,json:{result:{id:'synthetic-fte',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),fte=detail.getByRole('region',{name:'FTE effort'});await detail.getByRole('button',{name:'Manage FTE effort'}).click();await detail.getByLabel('Task Plan week').fill('2026-11-02');
 if(attempted==='plan'){await detail.getByLabel('Task Plan hours').fill('4.5');await detail.getByRole('button',{name:'Save weekly Plan'}).click();}else{await detail.getByRole('checkbox',{name:'Mali · Demo'}).check();await detail.getByRole('button',{name:'Save supporters'}).click();}
 const retry=fte.getByRole('button',{name:'ลองอ่านข้อมูล FTE อีกครั้ง'});await expect(retry).toBeVisible();if(attempted==='plan')await detail.getByRole('checkbox',{name:'Mali · Demo'}).check();else await detail.getByLabel('Task Plan hours').fill('6');failRead=false;await retry.click();await expect(fte.getByText('ข้อมูล FTE บนเซิร์ฟเวอร์เปลี่ยนแล้ว โปรดตรวจสอบก่อนใช้ข้อมูลปัจจุบันเป็นฐาน')).toBeVisible();expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});


for(const gap of ['downgrade','unavailable'] as const)test('Detail Schedule requires review after an access '+gap+' and restoration',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let mode:'normal'|'downgrade'|'unavailable'='normal';
 await page.route('**/api/task-detail?*',async route=>{if(mode==='unavailable'){await route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'Synthetic access gap'}}});return;}const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.version=1;body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange={id:'synthetic-due-a',fromDueDate:'2026-10-10',toDueDate:'2026-10-15',reasonCategory:'OTHER',reasonDetail:'Synthetic reason',status:'REQUESTED',requestedBy:'demo_pm',requestedAt:'2026-10-01T00:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1};body.capabilities=mode==='downgrade'?{manage:false,edit:true,review:false}:{manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'}).fill('Decision retained through access gap');
 const refresh=async(status:number)=>{const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/task-detail'&&item.status()===status);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await response;};
 mode=gap;await refresh(gap==='unavailable'?403:200);await expect(detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'})).toHaveCount(0);mode='normal';await refresh(200);const decision=detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'});await expect(decision).toHaveValue('');await expect(detail.getByText('Decision retained through access gap',{exact:true})).toBeVisible();await detail.getByRole('button',{name:'ตรวจสอบและใช้กับเวอร์ชันปัจจุบัน'}).click();await expect(decision).toHaveValue('Decision retained through access gap');expect(commands).toEqual([]);
});

test('Detail Schedule preserves a reviewed older draft when a newer decision reply arrives',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let version=1;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.version=version;body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange={id:'synthetic-due-a',fromDueDate:'2026-10-10',toDueDate:'2026-10-15',reasonCategory:'OTHER',reasonDetail:'Synthetic reason',status:'REQUESTED',requestedBy:'demo_pm',requestedAt:'2026-10-01T00:00:00.000Z',decidedBy:'',decidedAt:'',decisionNote:'',version:1};body.capabilities={manage:true,edit:true,review:true};await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:2}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),decision=detail.getByRole('textbox',{name:'บันทึกการตัดสินใจ'});await decision.fill('Earlier decision A');version=2;const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(decision).toHaveValue('');await decision.fill('Newer decision B');const transfer=detail.getByRole('button',{name:'ตรวจสอบและใช้กับเวอร์ชันปัจจุบัน'});await expect(transfer).toBeDisabled();await detail.getByRole('button',{name:'ปฏิเสธ',exact:true}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();await decision.fill('');await expect(transfer).toBeEnabled();await transfer.click();await expect(decision).toHaveValue('Earlier decision A');await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);await expect(decision).toHaveValue('Earlier decision A');expect(blocked).toEqual([]);
});

for(const mode of ['review','reload','version'] as const)test('Detail link recovery '+mode+' keeps the original request and current access checks',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let committed=false;
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();for(const task of body.data.tasks)if(task.id==='demo_task_01')task.title='Synthetic link recovery peer';if(committed)body.data.links.push({id:'synthetic-added-link',sourceId:'demo_task_01',targetId:'demo_task_03',active:true});await route.fulfill({response,json:body});});
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(committed&&mode==='version')body.task.version=2;if(committed){body.related.push({...body.task,id:'demo_task_01',ownerId:'demo_mali',title:'Synthetic added peer'});body.members.push({id:'demo_mali',name:'Mali · Demo',active:true});}await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){committed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();let detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByRole('checkbox',{name:/Synthetic link recovery peer/}).check();await detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 if(mode==='reload'){await page.reload();detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByText('เอกสารนี้ไม่มีหลักฐานขอบเขตเดิม กรุณาเก็บคำขอไว้เพื่อตรวจสอบแยก')).toBeVisible();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();expect(sent).toHaveLength(1);}else{const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;const review=detail.getByRole('button',{name:'ตรวจสอบการเชื่อมโยงล่าสุดแล้ว'});await expect(review).toBeVisible();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();await review.click();await detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);}expect(blocked).toEqual([]);
});


for(const scenario of ['close','network','aggregate-gap'] as const)test('Detail link retry after '+scenario+' uses confirmed access evidence',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string}}>=[];await isolate(context,blocked);let failRead=false,omitTask=false;
 await page.route('**/api/task-detail?*',async route=>{if(failRead){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_NETWORK',message:'Synthetic temporary failure'}}});return;}await route.continue();});
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();for(const task of body.data.tasks)if(task.id==='demo_task_01')task.title='Synthetic link recovery peer';if(omitTask)body.data.tasks=body.data.tasks.filter((task:{id:string})=>task.id!=='demo_task_03');await route.fulfill({response,json:body});});
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});return;}await route.fulfill({status:200,json:{result:{id:'demo_task_03',version:1}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();let detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await detail.getByRole('checkbox',{name:/Synthetic link recovery peer/}).check();await detail.getByRole('button',{name:'บันทึกการเชื่อมโยง'}).click();await expect(detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 const refresh=async(routePath:string,status:number)=>{const response=page.waitForResponse(item=>new URL(item.url()).pathname===routePath&&item.status()===status);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await response;};
 if(scenario==='close'){await detail.getByRole('button',{name:'ปิดหน้าต่าง'}).click();await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});}else if(scenario==='network'){failRead=true;await refresh('/api/task-detail',503);failRead=false;await refresh('/api/task-detail',200);}else{omitTask=true;await refresh('/api/data',200);await expect(detail).not.toBeVisible();omitTask=false;await refresh('/api/data',200);}
 const retry=detail.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeVisible();if(scenario==='aggregate-gap'){await expect(retry).toBeDisabled();expect(sent).toHaveLength(1);}else{await expect(retry).toBeEnabled();await retry.click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toEqual(sent[0]);}expect(blocked).toEqual([]);
});

test('Detail Schedule proposal stays held after manager access changes and returns',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let manager=true;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.task.status='IN_PROGRESS';body.task.ownerId='demo_pm';body.schedule.workStartedDate='2026-10-01';body.schedule.pendingDueChange=null;body.capabilities={manage:manager,edit:true,review:manager};await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),schedule=detail.getByRole('region',{name:'Task schedule performance'});await schedule.getByLabel('New Task Due').fill('2026-12-01');await schedule.getByLabel('Due change detail').fill('Keep proposal through permission changes');
 const refresh=async()=>{const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/task-detail'&&item.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await response;};
 manager=false;await refresh();await expect(schedule.getByRole('button',{name:'ส่งคำขอ'})).toBeVisible();manager=true;await refresh();await expect(schedule.getByLabel('Due change detail')).toHaveValue('Keep proposal through permission changes');await expect(schedule.getByRole('button',{name:'เปลี่ยน Due'})).toBeDisabled();await schedule.getByRole('button',{name:'ตรวจสอบแล้ว ใช้สิทธิ์ปัจจุบัน'}).click();await expect(schedule.getByRole('button',{name:'เปลี่ยน Due'})).toBeEnabled();expect(commands).toEqual([]);
});

test('Detail outcome unlink proof is held after access changes and returns',async({page,context})=>{
 const blocked:string[]=[],sent:string[]=[];await isolate(context,blocked);let removed=false,manager=true;
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.capabilities={manage:manager,edit:true,review:manager};await route.fulfill({response,json:body});});
 await page.route('**/api/outcomes?*',route=>route.fulfill({json:{items:removed?[]:[{kpiId:987,kpi:{id:987,name:'Synthetic KPI',teamId:'synthetic',workstreamId:null,target:1,actual:0,unit:'',ratingGrade:1},availability:'AVAILABLE',links:[{link:{id:'synthetic-outcome-link',kpiId:987,targetKind:'task',targetId:'demo_task_03',version:1},target:null}],delivery:{linkedProjects:0,linkedTasks:1,openTasks:0,blockedTasks:0,overdueTasks:0}}],total:removed?0:1,nextCursor:null}}));
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON().requestId);removed=true;await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost response',outcome:'unknown'}}});});
 await login(page,'Task');await page.goto('/tasks');await page.getByRole('button',{name:'ติดตามเงื่อนไขการจัดสรรจากทีมขาย',exact:true}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'}),outcomes=detail.getByRole('region',{name:'ผลลัพธ์ที่เชื่อมโยง'});await outcomes.getByRole('button',{name:'ยกเลิกการเชื่อม KPI 987'}).click();await expect(outcomes.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 const refresh=async()=>{const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/task-detail'&&item.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await response;};manager=false;await refresh();await expect(detail.getByText('เจ้าของงานปิดงานได้โดยไม่ต้องตรวจ')).toBeVisible();manager=true;await refresh();await expect(outcomes.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeDisabled();expect(sent).toHaveLength(1);expect(blocked).toEqual([]);
});


for(const oldStatus of [200,404] as const)test('Detail ignores a late '+oldStatus+' read after a newer aggregate',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{},settled:()=>void=()=>{},oldOutcome:'fulfilled'|'cancelled'|null=null;const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;}),finished=new Promise<void>(resolve=>{settled=resolve;});
 await page.route('**/api/task-detail?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json(),owner=body.members.find((member:{id:string})=>member.id==='demo_pm');if(hold){if(owner)owner.name='Synthetic stale scope name';arrived();await gate;try{if(oldStatus===404)await route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'Synthetic stale missing'}}});else await route.fulfill({response,json:body});oldOutcome='fulfilled';}catch{oldOutcome='cancelled';}finally{settled();}return;}if(owner)owner.name='Synthetic current scope name';await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByText('Synthetic current scope name',{exact:true})).toBeVisible();hold=true;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await started;hold=false;
 const fresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();await fresh;release();await finished;expect(['fulfilled','cancelled']).toContain(oldOutcome);await expect(page.getByText('Synthetic stale scope name',{exact:true})).toHaveCount(0);await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'})).toHaveCount(0);await expect(page.getByRole('dialog',{name:'สร้างงานใหม่'})).toBeVisible();expect(commands).toEqual([]);
});


for(const detailStatus of [200,503] as const)test('Task editor remains open when a later Detail read returns '+detailStatus,async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/task-detail?*',async route=>{if(!hold){await route.continue();return;}const response=await route.fetch();arrived();await gate;if(detailStatus===503)await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_NETWORK',message:'Synthetic Detail read failure'}}});else await route.fulfill({response});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();hold=true;await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await started;hold=false;const editor=page.getByRole('dialog',{name:'แก้ไขงาน'});await expect(editor).toBeVisible();const late=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===detailStatus);release();await late;await expect(editor).toBeVisible();await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'})).toHaveCount(0);expect(new URL(page.url()).searchParams.has('task')).toBe(false);expect(commands).toEqual([]);
});

for(const oldStatus of [200,500] as const)for(const returnOwner of [false,true])test('Detail late '+oldStatus+' aggregate refresh cannot affect '+(returnOwner?'A-B-A':'another actor'),async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/task-detail?*',async route=>{if(!hold){await route.continue();return;}const response=await route.fetch();arrived();await gate;if(oldStatus===500)await route.fulfill({status:500,json:{error:{code:'SYNTHETIC_OLD',message:'Synthetic old owner private error'}}});else await route.fulfill({response});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await page.bringToFront();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();hold=true;await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await started;hold=false;await expect(page.getByRole('dialog',{name:'แก้ไขงาน'})).toBeVisible();await switchActor(page,second,'Mali');if(returnOwner)await switchActor(page,second,'Pakkad');const oldReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===oldStatus);release();await oldReply;await expect(page.getByText('Synthetic old owner private error')).toHaveCount(0);await expect(page.getByRole('dialog',{name:'แก้ไขงาน'})).toHaveCount(0);await expect(page.locator('.sidebar-identity')).toContainText(returnOwner?'Pakkad':'Mali');expect(commands).toEqual([]);
});

test('A superseded bootstrap cannot replace the current actor after a newer aggregate',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/bootstrap',async route=>{const response=await route.fetch();if(!hold||response.status()!==200){await route.fulfill({response});return;}const body=await response.json();body.session.actor.name='Synthetic stale bootstrap actor';arrived();await gate;await route.fulfill({response,json:body});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'})).toBeVisible();hold=true;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await started;hold=false;const aggregate=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();await aggregate;const oldReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===200);release();await oldReply;await expect(page.getByText('Synthetic stale bootstrap actor')).toHaveCount(0);await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');expect(commands).toEqual([]);
});

test('Dashboard hides the old overview during a newer aggregate and reloads it',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let phase:'old'|'new'='old',hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/overview?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(body.attention?.length)body.attention[0].title=phase==='old'?'Synthetic old overview task':'Synthetic current overview task';await route.fulfill({response,json:body});});
 await page.route('**/api/data',async route=>{if(!hold){await route.continue();return;}const response=await route.fetch();arrived();await gate;await route.fulfill({response});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();await expect(page.getByText('Synthetic old overview task',{exact:true})).toHaveCount(1);hold=true;await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await started;await expect(page.getByText('Synthetic old overview task',{exact:true})).toHaveCount(0);phase='new';hold=false;const fresh=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/overview'&&response.status()===200);release();await fresh;await expect(page.getByText('Synthetic old overview task',{exact:true})).toHaveCount(0);await expect(page.getByText('Synthetic current overview task',{exact:true})).toHaveCount(1);expect(commands).toEqual([]);
});


test('Dashboard hides the previous overview while bootstrap is held or fails',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let phase:'normal'|'held'|'new'='normal',release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/bootstrap',async route=>{if(phase==='held'){arrived();await gate;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_BOOTSTRAP',message:'Synthetic bootstrap unavailable'}}});return;}await route.continue();});
 await page.route('**/api/overview?*',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(body.attention?.length)body.attention[0].title=phase==='new'?'Synthetic fresh dashboard task':'Synthetic previous dashboard task';await route.fulfill({response,json:body});});
 await login(page,'Task');await expect(page.getByText('Synthetic previous dashboard task',{exact:true})).toHaveCount(1);phase='held';const failed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===503);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await started;await expect(page.getByText('Synthetic previous dashboard task',{exact:true})).toHaveCount(0);release();await failed;await expect(page.getByText('Synthetic previous dashboard task',{exact:true})).toHaveCount(0);phase='new';await page.getByTestId('route-data-state').getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(page.getByText('Synthetic fresh dashboard task',{exact:true})).toHaveCount(1);expect(commands).toEqual([]);
});

test('A pending Task editor open cannot override a newer browser route',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/data',async route=>{if(!hold){await route.continue();return;}const response=await route.fetch();arrived();await gate;await route.fulfill({response});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();hold=true;await detail.getByRole('button',{name:'แก้ไขรายละเอียด'}).click();await started;hold=false;await page.evaluate(()=>{window.history.pushState(null,'','/tasks?task=demo_task_02');window.dispatchEvent(new PopStateEvent('popstate'));});const oldReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);release();await oldReply;await expect(page.getByRole('dialog',{name:'แก้ไขงาน'})).toHaveCount(0);expect(new URL(page.url()).searchParams.get('task')).toBe('demo_task_02');expect(commands).toEqual([]);
});


for(const status of [401,403] as const)test('A winning overview '+status+' hides the editor and preserves its owner draft',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,blockBootstrap=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/bootstrap',route=>blockBootstrap?route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Synthetic signed out'}}}):route.continue());
 await page.route('**/api/auth/status',route=>blockBootstrap?route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Synthetic signed out'}}}):route.continue());
 await page.route('**/api/overview?*',async route=>{if(!hold){await route.continue();return;}arrived();await gate;await route.fulfill({status,json:{error:{code:'SYNTHETIC_SESSION',message:'Synthetic session denial'}}});});
 await login(page,'Task');hold=true;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();await started;hold=false;const editor=page.getByRole('dialog',{name:'สร้างงานใหม่'});await expect(editor).toBeVisible();await editor.getByLabel('ชื่องาน *').fill('Draft retained after session denial');blockBootstrap=true;release();await expect(editor).not.toBeVisible();const loginButton=page.getByRole('button',{name:/Pakkad · Demo PM/});await expect(loginButton).toBeVisible();blockBootstrap=false;try{await loginButton.click({timeout:2000});}catch{await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');}await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();await expect(page.getByRole('dialog',{name:'สร้างงานใหม่'}).getByLabel('ชื่องาน *')).toHaveValue('Draft retained after session denial');expect(commands).toEqual([]);
});

for(const status of [401,403] as const)test('A winning Detail '+status+' hides the scope and preserves the owner note',async({page,context})=>{
 const commands:string[]=[];await isolate(context,commands);let hold=false,blockBootstrap=false,release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 await page.route('**/api/bootstrap',route=>blockBootstrap?route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Synthetic signed out'}}}):route.continue());
 await page.route('**/api/auth/status',route=>blockBootstrap?route.fulfill({status:401,json:{error:{code:'UNAUTHENTICATED',message:'Synthetic signed out'}}}):route.continue());
 await page.route('**/api/task-detail?*',async route=>{if(!hold){await route.continue();return;}arrived();await gate;await route.fulfill({status,json:{error:{code:'SYNTHETIC_SESSION',message:'Synthetic session denial'}}});});
 await login(page,'Task');await page.goto('/?task=demo_task_03');let detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await detail.getByLabel('ข้อความบันทึก').fill('Owner note retained after session denial');hold=true;await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await started;hold=false;blockBootstrap=true;release();await expect(detail).not.toBeVisible();const loginButton=page.getByRole('button',{name:/Pakkad · Demo PM/});await expect(loginButton).toBeVisible();blockBootstrap=false;try{await loginButton.click({timeout:2000});}catch{await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');}await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Owner note retained after session denial');expect(commands).toEqual([]);
});


test('origin guard allows demo reads and blocks foreign requests and commands',async({page,context})=>{
 expect(demoOrigin('http://localhost:3456/a')).toBe('http://localhost:3456');
 expect(()=>demoOrigin('https://foreign.invalid')).toThrow('loopback');
 expect(()=>demoOrigin('http://127.0.0.1.evil.invalid')).toThrow('loopback');
 expect(()=>demoOrigin('http://user@localhost:3456')).toThrow('loopback');
 const commands:string[]=[];await isolate(context,commands);await page.goto('/');
 await expect(page.getByRole('button',{name:/Pakkad · Demo PM/})).toBeVisible();
 const commandBlocked=await page.evaluate(async()=>{try{await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command:{type:'SYNTHETIC_ORIGIN_GUARD'}})});return false;}catch{return true;}});
 expect(commandBlocked).toBe(true);expect(commands).toEqual(['SYNTHETIC_ORIGIN_GUARD']);
 await expect(page.goto('https://foreign.invalid/smartkpi-guard')).rejects.toThrow('ERR_BLOCKED_BY_CLIENT');
});
