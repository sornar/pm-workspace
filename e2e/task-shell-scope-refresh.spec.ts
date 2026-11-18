import {test,expect,type Page} from '@playwright/test';

declare global {interface Window {__taskFileReached?:boolean;__releaseTaskFile?:()=>void;__taskOwnerLockReached?:boolean;__releaseTaskOwnerLock?:()=>void}}
type Held={reached:()=>void;wait:Promise<void>;status:200|503;owner?:'mali'};
async function fixture(page:Page){
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo required');const base=new URL(baseURL);
 if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo required');
 let nextBootstrap:Held|null=null,nextContext:Held|null=null,nextCommand:Held|null=null,nextPreferences:Held|null=null,nextData:Held|null=null,title='Synthetic previous task',preference='Synthetic initial view',reads=0,dataReads=0;const denied:string[]=[],commandIds:string[]=[];
 await page.addInitScript(()=>{localStorage.setItem('pm-language','en');const original=window.fetch.bind(window);window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);if(!['/api/bootstrap','/api/tasks','/api/task-context','/api/preferences'].includes(url.pathname))return original(input,init);const options={...init};delete options.signal;return original(input,options);};});
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{const request=route.request(),url=new URL(request.url());if(url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname)))return route.fallback();denied.push(`${request.method()} ${url.pathname}`);return route.abort();});
 await page.route('**/api/bootstrap',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected bootstrap');const response=await route.fetch({maxRedirects:0}),held=nextBootstrap;nextBootstrap=null;if(held){held.reached();await held.wait;if(held.status===503)return route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic scope failure'}}});if(held.owner==='mali'){const body=await response.json();body.session.actor.id='demo_mali';body.session.actor.name='Mali · Demo';body.session.actor.role='MEMBER';body.actorScope.memberId='demo_mali';return route.fulfill({response,json:body});}}return route.fulfill({response});});
 await page.route('**/api/task-context',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected context');const response=await route.fetch({maxRedirects:0}),held=nextContext;nextContext=null;if(held){held.reached();await held.wait;if(held.status===503)return route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic context failure'}}});}return route.fulfill({response});});
 await page.route('**/api/data',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected data read');dataReads++;const held=nextData;nextData=null;if(!held)return route.fallback();const response=await route.fetch({maxRedirects:0});held.reached();await held.wait;return route.fulfill({response});});
 await page.route('**/api/preferences',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected preferences read');const name=preference,held=nextPreferences;nextPreferences=null;if(held){held.reached();await held.wait;}return route.fulfill({json:{kind:'user_preferences',version:1,savedViews:[{id:'synthetic-view',name,surface:'tasks',params:{status:'IN_PROGRESS'},createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z'}]}});});
 await page.route('**/api/commands',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='POST')throw Error('Unexpected command');const body=request.postDataJSON() as {requestId:string;command:{type:string;fields?:{title?:string}}};if(body.command.type!=='CREATE_TASK'||!body.command.fields?.title?.startsWith('Synthetic import row '))throw Error('Only synthetic import commands are allowed');commandIds.push(body.requestId);const held=nextCommand;nextCommand=null;if(held){held.reached();await held.wait;if(held.status===503)return route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic unknown outcome'}}});}return route.fulfill({json:{result:{id:'synthetic-created-'+commandIds.length,version:1}}});});
 await page.route('**/api/tasks?*',route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected task read');reads++;return route.fulfill({json:{items:[{id:'demo_task_01',title,description:'Synthetic task',workstream:'MASTER_DATA',projectId:'',ownerId:'demo_pm',priority:'NORMAL',plannedStartDate:'',dueDate:'2026-11-20',status:'IN_PROGRESS',requiresReview:false,workType:'BAU',estimatedHours:1,version:1,createdBy:'demo_pm',createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z',effort:{actual:0,plan:0}}],total:1,nextCursor:null}});});
 function hold(kind:'bootstrap'|'context'|'command'|'preferences'|'data',status:200|503=200,owner?:'mali'){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;}),held={reached,wait,status,owner};if(kind==='bootstrap')nextBootstrap=held;else if(kind==='context')nextContext=held;else if(kind==='preferences')nextPreferences=held;else if(kind==='data')nextData=held;else nextCommand=held;return {request,release};}
 return {hold,fresh:()=>{title='Synthetic fresh task';},setTitle:(value:string)=>{title=value;},setPreference:(value:string)=>{preference=value;},reads:()=>reads,dataReads:()=>dataReads,commandIds,denied};
}
async function login(page:Page,path:'/tasks'|'/mine'='/tasks'){
 await page.goto(path+'?status=IN_PROGRESS');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
}

for(const path of ['/tasks','/mine'] as const)test(`${path}: old task rows are concealed until scope is verified`,async({page})=>{
 const f=await fixture(page);await login(page,path);const gate=f.hold('bootstrap');f.fresh();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 try{await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).not.toBeVisible();await expect(page.getByTestId('task-scope-state')).toBeVisible();}
 finally{gate.release();}
 await expect(page.getByRole('button',{name:'Synthetic fresh task',exact:true})).toBeVisible();expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');expect(f.denied).toEqual([]);
});

test('old task rows stay concealed while the scoped task context is pending',async({page})=>{
 const f=await fixture(page);await login(page);const bootstrap=f.hold('bootstrap'),context=f.hold('context');f.fresh();await page.getByRole('button',{name:'Refresh',exact:true}).click();await bootstrap.request;bootstrap.release();
 try{await context.request;await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).not.toBeVisible();await expect(page.getByTestId('task-scope-state')).toBeVisible();}
 finally{context.release();}
 await expect(page.getByRole('button',{name:'Synthetic fresh task',exact:true})).toBeVisible();expect(f.denied).toEqual([]);
});

test('an old task cannot be opened in the same turn that refresh starts',async({page})=>{
 const f=await fixture(page);await login(page);const gate=f.hold('bootstrap');
 try{await page.evaluate(()=>{(document.querySelector('.page-actions button') as HTMLButtonElement).click();(document.querySelector('.desktop-task-table .task-title') as HTMLButtonElement).click();});await gate.request;
  expect(new URL(page.url()).searchParams.get('task')).toBeNull();expect(f.denied).toEqual([]);
 }finally{gate.release();}
});

test('create and filter actions cannot run in the same turn that refresh starts',async({page})=>{
 const f=await fixture(page);await login(page);const gate=f.hold('bootstrap');
 try{await page.evaluate(()=>{(document.querySelector('.page-actions button') as HTMLButtonElement).click();(document.querySelectorAll('.page-actions button')[1] as HTMLButtonElement).click();const filter=document.querySelector<HTMLSelectElement>('.task-quick-filters select');if(!filter)throw Error('Missing task filter');filter.value='BLOCKED';filter.dispatchEvent(new Event('change',{bubbles:true}));});await gate.request;
  expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');await expect(page.getByRole('dialog')).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{gate.release();}
 await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');
});

test('a failed refresh keeps old tasks hidden and retry restores fresh results',async({page})=>{
 const f=await fixture(page);await login(page);const gate=f.hold('bootstrap',503);f.fresh();await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;gate.release();
 await expect(page.getByTestId('task-scope-state')).toBeVisible();await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).not.toBeVisible();
 await page.getByTestId('task-scope-state').getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByRole('button',{name:'Synthetic fresh task',exact:true})).toBeVisible();expect(f.denied).toEqual([]);
});

test('a pending import preview is preserved across a scope refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic pending import,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Synthetic pending import');
 const gate=f.hold('bootstrap');f.fresh();await page.locator('.page-actions button').first().evaluate((button:HTMLButtonElement)=>button.click());await gate.request;
 try{await expect(dialog).not.toBeVisible();await expect(page.getByTestId('task-scope-state')).toBeVisible();}finally{gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Synthetic pending import');expect(f.denied).toEqual([]);
});

test('a Task template completes after its own verified aggregate read',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 const download=page.waitForEvent('download');await dialog.getByRole('button',{name:'Download CSV template'}).click();expect((await download).suggestedFilename()).toBe('tasks-template.csv');
 await expect(dialog).toBeVisible();expect(f.dataReads()).toBeGreaterThan(0);expect(f.denied).toEqual([]);
});

test('a saved-view name draft survives scope revalidation',async({page})=>{
 const f=await fixture(page);await login(page);const button=page.getByRole('button',{name:'Save current view',exact:true});await expect(button).toBeEnabled();await button.click();
 const dialog=page.getByRole('dialog',{name:'Save current view'}),name=dialog.getByLabel('View name');await name.fill('Synthetic saved-view draft');
 const gate=f.hold('bootstrap');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{await expect(dialog).not.toBeVisible();await expect(page.getByTestId('task-scope-state')).toBeVisible();}finally{gate.release();}
 await expect(dialog).toBeVisible();await expect(name).toHaveValue('Synthetic saved-view draft');expect(f.denied).toEqual([]);
});

test('a saved-view draft does not steal focus after the user moves elsewhere',async({page})=>{
 const f=await fixture(page);await login(page);const trigger=page.getByRole('button',{name:'Save current view',exact:true});await expect(trigger).toBeEnabled();await trigger.click();
 const dialog=page.getByRole('dialog',{name:'Save current view'}),name=dialog.getByLabel('View name');await name.fill('Synthetic deferred draft');const gate=f.hold('bootstrap');
 await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{await expect(dialog).not.toBeVisible();await page.locator('.global-search-trigger').focus();}finally{gate.release();}
 await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();await expect(page.locator('.global-search-trigger')).toBeFocused();await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'Continue saved-view draft'}).click();await expect(dialog).toBeVisible();await expect(name).toHaveValue('Synthetic deferred draft');expect(f.denied).toEqual([]);
});

test('another modal keeps focus and scroll lock while Task scope resumes',async({page})=>{
 const f=await fixture(page);await login(page);const trigger=page.getByRole('button',{name:'Save current view',exact:true});await expect(trigger).toBeEnabled();await trigger.click();
 const dialog=page.getByRole('dialog',{name:'Save current view'}),name=dialog.getByLabel('View name');await name.fill('Synthetic modal draft');
 await page.evaluate(()=>{const other=document.createElement('dialog');other.id='synthetic-other-modal';other.innerHTML='<input aria-label="Synthetic other modal input">';document.body.append(other);other.showModal();other.querySelector('input')?.focus();});
 const gate=f.hold('bootstrap');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{await expect(dialog).not.toBeVisible();expect(await page.evaluate(()=>document.querySelector('#synthetic-other-modal')?.matches(':modal'))).toBe(true);}finally{gate.release();}
 await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();expect(await page.evaluate(()=>document.querySelector('#synthetic-other-modal')?.matches(':modal'))).toBe(true);await expect(page.getByLabel('Synthetic other modal input')).toBeFocused();
 expect(await page.evaluate(()=>document.body.style.overflow)).toBe('hidden');await expect(dialog).not.toBeVisible();
 await page.evaluate(async()=>{const other=document.querySelector<HTMLDialogElement>('#synthetic-other-modal');if(!other)return;const closed=new Promise<void>(resolve=>other.addEventListener('close',()=>resolve(),{once:true}));other.close();await closed;other.remove();await new Promise(resolve=>requestAnimationFrame(resolve));});
 if(!await dialog.isVisible())await page.getByRole('button',{name:'Continue saved-view draft'}).click();await expect(dialog).toBeVisible();await expect(name).toHaveValue('Synthetic modal draft');expect(f.denied).toEqual([]);
});

test('an import pauses after the already-sent row during refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 2');
 const command=f.hold('command');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await command.request;const gate=f.hold('bootstrap');
 await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await gate.request;
 try{await expect(dialog).not.toBeVisible();const blocked=await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});expect(blocked).toBe(true);
  command.release();await expect.poll(()=>f.commandIds.length).toBe(1);await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));expect(f.commandIds).toHaveLength(1);
 }finally{command.release();gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Saved: 1');await expect(dialog).toContainText('Ready: 1');expect(f.commandIds).toHaveLength(1);expect(f.denied).toEqual([]);
});

test('an unknown import outcome retains its request ID and stops before the next row',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 2');
 const command=f.hold('command',503);await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await command.request;const gate=f.hold('bootstrap');
 await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await gate.request;
 try{command.release();await expect.poll(()=>f.commandIds.length).toBe(1);}finally{command.release();gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Checking: 1');await expect(dialog).toContainText('Ready: 1');expect(f.commandIds).toHaveLength(1);
 const first=f.commandIds[0];await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect.poll(()=>f.commandIds.length).toBe(3);expect(f.commandIds[1]).toBe(first);expect(f.commandIds[2]).not.toBe(first);
 await expect(dialog).toContainText('Saved: 2');expect(f.denied).toEqual([]);
});

test('scope invalidation while persisting a request prevents its first send',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 await page.evaluate(()=>{const original=Storage.prototype.setItem;let once=true;Storage.prototype.setItem=function(key,value){original.call(this,key,value);if(once&&key.startsWith('pm-journal-sidecar:v2:')){once=false;(document.querySelector('.page-actions button') as HTMLButtonElement).click();}};});
 const gate=f.hold('bootstrap');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await gate.request;
 try{await expect.poll(()=>page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)return '';return JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0]?.state??'';})).toBe('checking');expect(f.commandIds).toHaveLength(0);}
 finally{gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Checking: 1');const original=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));return key?JSON.parse(localStorage.getItem(key)??'null').rows[0].requestId:'';});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect.poll(()=>f.commandIds.length).toBe(1);expect(f.commandIds[0]).toBe(original);await expect(dialog).toContainText('Saved: 1');expect(f.denied).toEqual([]);
});

test('a Task import waiting for the owner lock cannot send after scope refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 await page.evaluate(async()=>{const boot=await (await fetch('/api/bootstrap')).json();const key=`pm-request:v1:${encodeURIComponent(boot.session.workspaceId??boot.session.mode)}:${encodeURIComponent(boot.session.actor.id)}`;void navigator.locks.request(key,async()=>{window.__taskOwnerLockReached=true;await new Promise<void>(resolve=>{window.__releaseTaskOwnerLock=resolve;});});});await expect.poll(()=>page.evaluate(()=>window.__taskOwnerLockReached)).toBe(true);
 const gate=f.hold('bootstrap');try{
  await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Checking: 1');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
  await page.evaluate(()=>window.__releaseTaskOwnerLock?.());await expect.poll(()=>page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));return key?JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0]?.reason??'':'';})).not.toBe('');expect(f.commandIds).toHaveLength(0);
 }finally{await page.evaluate(()=>window.__releaseTaskOwnerLock?.());gate.release();}
 await expect(dialog).toBeVisible();expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('a checking import does not resend when its pending request resolves while queued',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const synthetic=await page.evaluate(async()=>{const boot=await (await fetch('/api/bootstrap')).json(),key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const batch=JSON.parse(localStorage.getItem(key)??'null');batch.rows[0].state='checking';localStorage.setItem(key,JSON.stringify(batch));const journal=`pm-request:v1:${encodeURIComponent(boot.session.workspaceId??boot.session.mode)}:${encodeURIComponent(boot.session.actor.id)}`;return {key,journal,envelope:{requestId:batch.rows[0].requestId,command:batch.rows[0].command}};});
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Checking: 1');
 await other.evaluate(journal=>{void navigator.locks.request(journal,async()=>{window.__taskOwnerLockReached=true;await new Promise<void>(resolve=>{window.__releaseTaskOwnerLock=resolve;});});},synthetic.journal);await expect.poll(()=>other.evaluate(()=>window.__taskOwnerLockReached)).toBe(true);
 try{
  await other.evaluate(({journal,envelope})=>localStorage.setItem(journal,JSON.stringify(envelope)),synthetic);await otherDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(otherDialog.getByRole('button',{name:'Importing…'})).toBeVisible();await expect.poll(()=>other.evaluate(async journal=>(await navigator.locks.query()).pending?.some(lock=>lock.name===journal)??false,synthetic.journal)).toBe(true);
  await other.evaluate(({journal,envelope})=>{localStorage.removeItem(journal);localStorage.setItem('pm-journal-sidecar:v2:'+encodeURIComponent(journal),JSON.stringify({version:2,state:'shape-acknowledged',requestId:envelope.requestId}));window.__releaseTaskOwnerLock?.();},synthetic);
  await expect.poll(()=>other.evaluate(key=>{const row=JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0];return row?.state==='saved'||!!row?.reason;},synthetic.key)).toBe(true);
  const after=await other.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0],synthetic.key);expect(after.state).toBe('checking');expect(after.requestId).toBe(synthetic.envelope.requestId);expect(first.commandIds).toHaveLength(0);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);
 }finally{await other.evaluate(()=>window.__releaseTaskOwnerLock?.());await other.close();}
});

test('an old-owner import response stays with its original recovery record',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 2');
 const command=f.hold('command');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await command.request;const gate=f.hold('bootstrap',200,'mali');
 await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await gate.request;gate.release();
 await expect(page.locator('.sidebar-identity')).toContainText('Mali');command.release();
 await expect.poll(()=>page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)return '';const batch=JSON.parse(localStorage.getItem(key)??'null');return batch?.rows?.[0]?.reason??'';})).toContain('Account changed');
 await expect(page.getByRole('dialog',{name:'Import data'})).toHaveCount(0);await expect(page.locator('.main-content')).not.toContainText('Synthetic import row one');expect(f.commandIds).toHaveLength(1);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');await page.getByRole('button',{name:'Import / resume',exact:true}).click();
 await expect(dialog).toContainText('Checking: 1');await expect(dialog).toContainText('Ready: 1');expect(f.commandIds).toHaveLength(1);expect(f.denied).toEqual([]);
});

test('an import still warns before closing after the owner changes',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const pending=f.hold('command');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await pending.request;const gate=f.hold('bootstrap',200,'mali');
 try{await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await gate.request;gate.release();await expect(page.locator('.sidebar-identity')).toContainText('Mali');await expect(page.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
  const blocked=await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});expect(blocked).toBe(true);pending.release();await expect.poll(()=>page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;})).toBe(false);expect(f.commandIds).toHaveLength(1);expect(f.denied).toEqual([]);
 }finally{pending.release();gate.release();}
});

test('a Project import preview is hidden after its permission is revoked',async({page})=>{
 const f=await fixture(page);let revoked=false;await page.route('**/api/data',async route=>{const response=await route.fetch({maxRedirects:0});if(response.status()!==200)return route.fulfill({response});const body=await response.json();body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:!revoked,manageableTeamIds:[],memberships:[],projectTeams:[]};return route.fulfill({response,json:body});});
 await login(page);await page.goto('/projects');await expect(page.locator('.page-subtoolbar button').filter({hasText:'Create project'})).toHaveCount(1);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'project.csv',mimeType:'text/csv',buffer:Buffer.from('title,ownerId,description\nSynthetic restricted project,demo_pm,Synthetic only')});await expect(dialog).toContainText('Synthetic restricted project');
 const sample=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:projects'));if(!key)throw Error('Missing synthetic batch');return {key,raw:localStorage.getItem(key)};});revoked=true;
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await refreshed;
 await expect(page.locator('.page-subtoolbar button').filter({hasText:'Create project'})).toHaveCount(0);await expect(dialog).not.toBeVisible();expect(await page.evaluate(key=>localStorage.getItem(key),sample.key)).toBe(sample.raw);
 revoked=false;const restored=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await restored;await expect(page.locator('.page-subtoolbar button').filter({hasText:'Create project'})).toHaveCount(1);await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'Import / resume',exact:true}).click();await expect(dialog).toContainText('Synthetic restricted project');expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('a Members import waiting for the owner lock cannot send after scope refresh',async({page})=>{
 const f=await fixture(page),sent:string[]=[];await page.route('**/api/commands',async route=>{const body=route.request().postDataJSON();if(body.command?.type!=='INVITE_MEMBER'||body.command?.name!=='Synthetic New Member'||body.command?.email!=='synthetic-member@example.com')throw Error('Unexpected synthetic command');sent.push(body.requestId);await route.fulfill({json:{result:{id:'synthetic-member',version:1}}});});
 await login(page);await page.goto('/settings');const section=page.locator('section.panel').filter({has:page.getByRole('heading',{name:'Members and permissions',exact:true})});await section.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'member.csv',mimeType:'text/csv',buffer:Buffer.from('name,email,role\nSynthetic New Member,synthetic-member@example.com,MEMBER')});await expect(dialog).toContainText('Ready: 1');
 const key=await page.evaluate(async()=>{const boot=await (await fetch('/api/bootstrap')).json(),journal=`pm-request:v1:${encodeURIComponent(boot.session.workspaceId??boot.session.mode)}:${encodeURIComponent(boot.session.actor.id)}`;void navigator.locks.request(journal,async()=>{window.__taskOwnerLockReached=true;await new Promise<void>(resolve=>{window.__releaseTaskOwnerLock=resolve;});});const batch=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:members'));if(!batch)throw Error('Missing synthetic batch');return batch;});await expect.poll(()=>page.evaluate(()=>window.__taskOwnerLockReached)).toBe(true);
 const gate=f.hold('bootstrap');try{
  await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Checking: 1');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;await page.evaluate(()=>window.__releaseTaskOwnerLock?.());
  await expect.poll(()=>page.evaluate(name=>{const row=JSON.parse(localStorage.getItem(name)??'null')?.rows?.[0];return row?.state==='saved'||!!row?.reason;},key)).toBe(true);expect(sent).toHaveLength(0);expect(f.denied).toEqual([]);
 }finally{await page.evaluate(()=>window.__releaseTaskOwnerLock?.());gate.release();}
});

test('a Members import preview is hidden while scope refresh is pending',async({page})=>{
 const f=await fixture(page);await login(page);await page.goto('/settings');const section=page.locator('section.panel').filter({has:page.getByRole('heading',{name:'Members and permissions',exact:true})});await section.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'member.csv',mimeType:'text/csv',buffer:Buffer.from('name,email,role\nSynthetic New Member,synthetic-member@example.com,MEMBER')});await expect(dialog).toContainText('Ready: 1');const gate=f.hold('bootstrap');
 try{await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;await expect(dialog).not.toBeVisible();await page.locator('.global-search-trigger').focus();await expect(page.locator('.global-search-trigger')).toBeFocused();expect(f.commandIds).toHaveLength(0);}finally{gate.release();}
 await expect(section.getByRole('button',{name:'Import / resume',exact:true})).toBeEnabled();await expect(page.locator('.global-search-trigger')).toBeFocused();if(!await dialog.isVisible())await section.getByRole('button',{name:'Import / resume',exact:true}).click();await expect(dialog).toContainText('Synthetic New Member');expect(f.denied).toEqual([]);
});

test('returning to an owner before its import response does not send a new request ID',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const first=f.hold('command');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await first.request;const switchOwner=f.hold('bootstrap',200,'mali');
 try{
  await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await switchOwner.request;switchOwner.release();await expect(page.locator('.sidebar-identity')).toContainText('Mali');
  await page.evaluate(()=>{const now=Date.now.bind(Date);Date.now=()=>now()+120000;window.dispatchEvent(new Event('online'));});await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
  await page.getByRole('button',{name:'Import / resume',exact:true}).click();await expect(dialog).toContainText('Checking: 1');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog.getByRole('alert')).toBeVisible();expect(f.commandIds).toHaveLength(1);
  first.release();await expect.poll(()=>page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));return key?JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0]?.reason??'':'';})).toContain('Account changed');
  await dialog.getByRole('button',{name:'Review saved batch',exact:true}).click();await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect.poll(()=>f.commandIds.length).toBe(2);expect(f.commandIds[1]).toBe(f.commandIds[0]);
  await expect(dialog).toContainText('Saved: 1');expect(f.denied).toEqual([]);
 }finally{first.release();switchOwner.release();}
});

test('an active import in another tab prevents replacing its recovery batch',async({page,context})=>{
 const first=await fixture(page);await login(page);const other=await context.newPage(),second=await fixture(other);
 await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const pending=first.hold('command');await firstDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await pending.request;
 try{
  const original=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const row=JSON.parse(localStorage.getItem(key)??'null').rows[0];return {key,title:row.input.title,requestId:row.requestId};});
  await other.getByRole('button',{name:'Import',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});
  await otherDialog.locator('input[type=file]').setInputFiles({name:'second.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});
  await expect.poll(()=>otherDialog.locator('.transfer-preview, .error-banner').count()).toBeGreaterThan(0);
  await expect.poll(()=>other.evaluate(key=>{const row=JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0];return row?{title:row.input.title,requestId:row.requestId}:null;},original.key)).toEqual({title:original.title,requestId:original.requestId});
  expect(first.commandIds).toHaveLength(1);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);
 }finally{pending.release();await other.close();}
});

test('a second tab does not send the same import row while the first tab is running it',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
 await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Ready: 1');
 const pending=first.hold('command');await firstDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await pending.request;
 try{
  await otherDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect.poll(async()=>await otherDialog.getByRole('button',{name:'Importing…'}).count()+await otherDialog.locator('.error-banner').count()).toBeGreaterThan(0);
  pending.release();await expect(firstDialog).toContainText('Saved: 1');await expect(otherDialog.getByRole('button',{name:'Importing…'})).toHaveCount(0);expect(first.commandIds).toHaveLength(1);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);
 }finally{pending.release();await other.close();}
});

test('a blocked tab can review the saved import after the active tab finishes',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
 await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Ready: 1');
 const pending=first.hold('command');await firstDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await pending.request;
 try{
  await otherDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(otherDialog.getByRole('alert')).toBeVisible();pending.release();await expect(firstDialog).toContainText('Saved: 1');
  const review=otherDialog.getByRole('button',{name:'Review saved batch',exact:true});await expect(review).toBeVisible({timeout:2500});await review.click();await expect(otherDialog).toContainText('Saved: 1');
  expect(first.commandIds).toHaveLength(1);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);
 }finally{pending.release();await other.close();}
});

test('an acknowledged import is not resent when saving its result to the batch fails',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('pm-import:')){const batch=JSON.parse(value);if(batch.rows?.[0]?.state==='saved'){Storage.prototype.setItem=original;throw Error('Synthetic result storage failure');}}return original.call(this,key,value);};});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog.getByRole('alert')).toContainText('Synthetic result storage failure');await expect(dialog).toContainText('Checking: 1');expect(f.commandIds).toHaveLength(1);
 const journal=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-journal-sidecar:v2:'));return key?JSON.parse(localStorage.getItem(key)??'null'):null;});expect(journal?.state).toBe('shape-acknowledged');expect(journal?.requestId).toBe(f.commandIds[0]);
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog.getByRole('alert')).toContainText('result requires review');expect(f.commandIds).toHaveLength(1);await expect(dialog).toContainText('Checking: 1');expect(f.denied).toEqual([]);
});

test('an unrelated pending request does not mark an unsent import row as checking',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const sample=await page.evaluate(async()=>{const boot=await (await fetch('/api/bootstrap')).json(),key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const row=JSON.parse(localStorage.getItem(key)??'null').rows[0],command=structuredClone(row.command);command.fields.title='Synthetic import row two';const requestId=crypto.randomUUID(),journal=`pm-request:v1:${encodeURIComponent(boot.session.workspaceId??boot.session.mode)}:${encodeURIComponent(boot.session.actor.id)}`;localStorage.setItem(journal,JSON.stringify({requestId,command}));return {key,rowId:row.requestId,requestId};});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect.poll(async()=>await page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0]?.state,sample.key)!=='ready'||await dialog.getByRole('alert').isVisible()).toBe(true);expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0]?.state,sample.key)).toBe('ready');await expect(dialog.getByRole('alert')).toBeVisible();
 const after=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)??'null')?.rows?.[0],sample.key);expect(after.requestId).toBe(sample.rowId);expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('a skipped import row is never sent even if stored data contains a command',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'two.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 2');
 const ids=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const batch=JSON.parse(localStorage.getItem(key)??'null');batch.rows[0].state='skipped';localStorage.setItem(key,JSON.stringify(batch));return batch.rows.map((row:{requestId:string})=>row.requestId);});
 await page.reload();await page.getByRole('button',{name:'Import / resume',exact:true}).click();dialog=page.getByRole('dialog',{name:'Import data'});await expect(dialog).toContainText('Skipped: 1');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');expect(f.commandIds).toEqual([ids[1]]);expect(f.denied).toEqual([]);
});

for(const corruption of ['missing input','duplicate request ID'] as const)test(`an unreadable import with ${corruption} is preserved without sending`,async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'two.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 2');
 const sample=await page.evaluate(kind=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const batch=JSON.parse(localStorage.getItem(key)??'null');if(kind==='missing input')delete batch.rows[0].input;else batch.rows[1].requestId=batch.rows[0].requestId;const raw=JSON.stringify(batch);localStorage.setItem(key,raw);return {key,raw};},corruption);
 await page.reload();await page.getByRole('button',{name:/^Import( \/ resume)?$/}).click();dialog=page.getByRole('dialog',{name:'Import data'});await expect(dialog.getByRole('alert')).toContainText('saved import is unreadable',{timeout:4000});await expect(dialog.locator('input[type=file]')).toBeDisabled();expect(await page.evaluate(key=>localStorage.getItem(key),sample.key)).toBe(sample.raw);expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('a temporary storage read failure can be retried without reloading the page',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const sample=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');return {key,raw:localStorage.getItem(key)};});
 await page.addInitScript(key=>{const original=Storage.prototype.getItem;let once=true;Storage.prototype.getItem=function(name){if(once&&name===key){once=false;throw Error('Synthetic temporary storage read failure');}return original.call(this,name);};},sample.key);
 await page.reload();await page.getByRole('button',{name:'Import',exact:true}).click();dialog=page.getByRole('dialog',{name:'Import data'});await expect(dialog.getByRole('alert')).toContainText('saved import is unreadable');await expect(dialog.locator('input[type=file]')).toBeDisabled();
 const retry=dialog.getByRole('button',{name:'Retry reading saved batch',exact:true});await expect(retry).toBeVisible({timeout:2500});await retry.click();await expect(dialog).toContainText('Synthetic import row one');expect(await page.evaluate(key=>localStorage.getItem(key),sample.key)).toBe(sample.raw);expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('an uncertain clear retains and restores the original import batch',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const before=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');return {key,raw:localStorage.getItem(key)};});
 await page.evaluate(key=>{const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let removed=false;Storage.prototype.removeItem=function(name){remove.call(this,name);if(name===key)removed=true;};Storage.prototype.getItem=function(name){if(name===key&&removed){Storage.prototype.getItem=get;Storage.prototype.removeItem=remove;throw Error('Synthetic clear readback failure');}return get.call(this,name);};},before.key);
 page.once('dialog',box=>void box.accept());await dialog.getByRole('button',{name:'Clear batch / choose new file'}).click();await expect(dialog.getByRole('alert')).toContainText('Synthetic clear readback failure');
 expect(await page.evaluate(raw=>Object.keys(localStorage).some(key=>localStorage.getItem(key)===raw),before.raw)).toBe(true);
 await dialog.getByRole('button',{name:'Restore saved batch',exact:true}).click();await expect.poll(()=>page.evaluate(key=>localStorage.getItem(key),before.key)).toBe(before.raw);await expect(dialog).toContainText('Synthetic import row one');expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('clearing an import cannot cross an occupied owner journal boundary',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 const sample=await page.evaluate(async()=>{const boot=await (await fetch('/api/bootstrap')).json(),key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');const journal=`pm-request:v1:${encodeURIComponent(boot.session.workspaceId??boot.session.mode)}:${encodeURIComponent(boot.session.actor.id)}`;void navigator.locks.request(journal,async()=>{window.__taskOwnerLockReached=true;await new Promise<void>(resolve=>{window.__releaseTaskOwnerLock=resolve;});});return {key,raw:localStorage.getItem(key)};});await expect.poll(()=>page.evaluate(()=>window.__taskOwnerLockReached)).toBe(true);
 try{page.once('dialog',box=>void box.accept());await dialog.getByRole('button',{name:'Clear batch / choose new file'}).click();await expect.poll(async()=>await dialog.locator('.error-banner').count()+await dialog.locator('input[type=file]').count()).toBeGreaterThan(0);expect(await page.evaluate(key=>localStorage.getItem(key),sample.key)).toBe(sample.raw);expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);}
 finally{await page.evaluate(()=>window.__releaseTaskOwnerLock?.());}
});

test('a verified clear remains usable when backup cleanup readback fails',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(dialog).toContainText('Ready: 1');
 await page.evaluate(()=>{const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let removed=false;Storage.prototype.removeItem=function(name){remove.call(this,name);if(name.startsWith('pm-import-clear-backup:v1:'))removed=true;};Storage.prototype.getItem=function(name){if(name.startsWith('pm-import-clear-backup:v1:')&&removed){Storage.prototype.getItem=get;Storage.prototype.removeItem=remove;throw Error('Synthetic backup cleanup readback failure');}return get.call(this,name);};});
 page.once('dialog',box=>void box.accept());await dialog.getByRole('button',{name:'Clear batch / choose new file'}).click();await expect.poll(async()=>await dialog.locator('.error-banner').count()+await dialog.locator('input[type=file]').count()).toBeGreaterThan(0);
 await expect(dialog.locator('input[type=file]')).toBeEnabled();expect(await page.evaluate(()=>Object.keys(localStorage).some(key=>key.startsWith('pm-import:')||key.startsWith('pm-import-clear-backup:v1:')))).toBe(false);expect(f.commandIds).toHaveLength(0);expect(f.denied).toEqual([]);
});

test('another tab can recover an import after an uncertain clear',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Ready: 1');
 const before=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');return {key,raw:localStorage.getItem(key)};});
 await page.evaluate(key=>{const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let removed=false;Storage.prototype.removeItem=function(name){remove.call(this,name);if(name===key)removed=true;};Storage.prototype.getItem=function(name){if(name===key&&removed){Storage.prototype.getItem=get;Storage.prototype.removeItem=remove;throw Error('Synthetic clear readback failure');}return get.call(this,name);};},before.key);
 page.once('dialog',box=>void box.accept());await firstDialog.getByRole('button',{name:'Clear batch / choose new file'}).click();await expect(firstDialog.getByRole('alert')).toBeVisible();
 await otherDialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(otherDialog.getByRole('button',{name:'Restore saved batch',exact:true})).toBeVisible({timeout:3000});await otherDialog.getByRole('button',{name:'Restore saved batch',exact:true}).click();
 await expect.poll(()=>page.evaluate(key=>localStorage.getItem(key),before.key)).toBe(before.raw);await expect(otherDialog).toContainText('Ready: 1');
 await firstDialog.getByRole('button',{name:'Restore saved batch',exact:true}).click();await expect(firstDialog.getByRole('button',{name:'Restore saved batch',exact:true})).toHaveCount(0);await expect(firstDialog).toContainText('Ready: 1');
 expect(first.commandIds).toHaveLength(0);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);await other.close();
});

test('a stale tab cannot clear an import batch that another tab replaced',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
 await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Ready: 1');
 page.once('dialog',dialog=>void dialog.accept());await firstDialog.getByRole('button',{name:'Clear batch / choose new file'}).click();
 await firstDialog.locator('input[type=file]').setInputFiles({name:'second.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Synthetic import row two');
 const batch=await page.evaluate(()=>{const key=Object.keys(localStorage).find(value=>value.startsWith('pm-import:')&&value.endsWith(':demo_pm:tasks'));if(!key)throw Error('Missing synthetic batch');return {key,raw:localStorage.getItem(key)};});
 other.once('dialog',dialog=>void dialog.accept());await otherDialog.getByRole('button',{name:'Clear batch / choose new file'}).click();
 await expect.poll(async()=>await otherDialog.locator('.error-banner').count()+await otherDialog.locator('input[type=file]').count()).toBeGreaterThan(0);
 expect(await page.evaluate(key=>localStorage.getItem(key),batch.key)).toBe(batch.raw);expect(first.commandIds).toHaveLength(0);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);await other.close();
});

test('a stale tab cannot download results for a replaced import batch',async({page,context})=>{
 const first=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const firstDialog=page.getByRole('dialog',{name:'Import data'});
 await firstDialog.locator('input[type=file]').setInputFiles({name:'first.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row one,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Ready: 1');
 const other=await context.newPage(),second=await fixture(other);await other.goto('/tasks?status=IN_PROGRESS');await expect(other.getByRole('button',{name:'Synthetic previous task',exact:true})).toBeVisible();
 await other.getByRole('button',{name:'Import / resume',exact:true}).click();const otherDialog=other.getByRole('dialog',{name:'Import data'});await expect(otherDialog).toContainText('Ready: 1');
 page.once('dialog',dialog=>void dialog.accept());await firstDialog.getByRole('button',{name:'Clear batch / choose new file'}).click();
 await firstDialog.locator('input[type=file]').setInputFiles({name:'second.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,ownerId,workType,estimatedHours\nSynthetic import row two,MASTER_DATA,demo_pm,BAU,8')});await expect(firstDialog).toContainText('Synthetic import row two');
 let downloads=0;other.on('download',()=>downloads++);await otherDialog.getByRole('button',{name:'Download results'}).click();await expect(otherDialog.getByRole('alert')).toBeVisible({timeout:3000});expect(downloads).toBe(0);expect(first.commandIds).toHaveLength(0);expect(second.commandIds).toHaveLength(0);expect(first.denied).toEqual([]);expect(second.denied).toEqual([]);await other.close();
});

test('file reading interrupted by refresh does not prepare a stale import',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 await page.evaluate(()=>{const original=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(){return original.call(this).then(buffer=>new Promise<ArrayBuffer>(resolve=>{window.__taskFileReached=true;window.__releaseTaskFile=()=>resolve(buffer);}));};});
 const before=f.dataReads();await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nSynthetic pending file,MASTER_DATA,BAU,8')});await expect.poll(()=>page.evaluate(()=>window.__taskFileReached)).toBe(true);
 const gate=f.hold('bootstrap');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{await page.evaluate(()=>window.__releaseTaskFile?.());await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));expect(f.dataReads()).toBe(before);}
 finally{gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Access or data changed while preparing the file. Select it again.');await expect(dialog.locator('.transfer-preview')).toHaveCount(0);expect(f.denied).toEqual([]);
});

test('an import aggregate response superseded by refresh cannot prepare a preview',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'}),data=f.hold('data');
 await dialog.locator('input[type=file]').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nSynthetic pending file,MASTER_DATA,BAU,8')});await data.request;
 const gate=f.hold('bootstrap');await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{data.release();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}finally{data.release();gate.release();}
 await expect(dialog).toBeVisible();await expect(dialog).toContainText('Access or data changed while preparing the file. Select it again.');await expect(dialog.locator('.transfer-preview')).toHaveCount(0);expect(f.denied).toEqual([]);
});

test('focus is not taken back after the user moves elsewhere during refresh',async({page})=>{
 const f=await fixture(page);await login(page);await page.getByRole('button',{name:'Synthetic previous task',exact:true}).focus();const gate=f.hold('bootstrap');f.fresh();
 await page.locator('.page-actions button').first().evaluate((element:HTMLButtonElement)=>element.click());await gate.request;
 try{await expect(page.getByTestId('task-scope-state')).toBeFocused();await page.locator('.global-search-trigger').focus();}finally{gate.release();}
 await expect(page.getByRole('button',{name:'Synthetic fresh task',exact:true})).toBeVisible();await expect(page.locator('.global-search-trigger')).toBeFocused();expect(f.denied).toEqual([]);
});

test('two refreshes with the same timestamp still re-read the task page',async({page})=>{
 const f=await fixture(page);await login(page);await page.evaluate(()=>{Date.prototype.toISOString=function(){return '2026-11-15T00:00:00.000Z';};});
 let reads=f.reads();f.setTitle('Synthetic first refresh');await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.getByRole('button',{name:'Synthetic first refresh',exact:true})).toBeVisible();expect(f.reads()).toBeGreaterThan(reads);
 reads=f.reads();f.setTitle('Synthetic second refresh');await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(page.getByRole('button',{name:'Synthetic second refresh',exact:true})).toBeVisible();expect(f.reads()).toBeGreaterThan(reads);expect(f.denied).toEqual([]);
});

test('a stale saved-view response cannot replace a newer scope',async({page})=>{
 const f=await fixture(page);await login(page);const trigger=page.getByRole('button',{name:'Save current view',exact:true});await expect(trigger).toBeEnabled();
 f.setPreference('Synthetic stale view');const stale=f.hold('preferences');await page.getByRole('button',{name:'Refresh',exact:true}).click();await stale.request;
 try{f.setPreference('Synthetic fresh view');await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(trigger).toBeEnabled();
  await page.getByRole('button',{name:'Saved views',exact:true}).click();await expect(page.getByRole('button',{name:'Synthetic fresh view',exact:true})).toBeVisible();
  stale.release();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await expect(page.getByRole('button',{name:'Synthetic stale view',exact:true})).toHaveCount(0);expect(f.denied).toEqual([]);
 }finally{stale.release();}
});
