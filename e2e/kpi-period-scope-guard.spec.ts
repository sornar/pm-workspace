import {test,expect,type Page,type Locator} from '@playwright/test';
import {isolate,setup,controls} from '../tests/support/kpi-period-synthetic-fixture';
import {envelopeDigest} from '../src/lib/bound-envelope-digest';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope';

async function completeMeasurement(slot:Locator){await slot.getByLabel('Source key').fill('synthetic-source');await slot.getByLabel('Value',{exact:true}).fill('5');await slot.getByLabel('Evidence reference').fill('synthetic-evidence');await slot.getByLabel('SHA-256 content hash').fill('a'.repeat(64));const save=slot.getByRole('button',{name:'Save measurement'});await expect(save).toBeEnabled();return save;}
async function advance(page:Page){const now=await page.evaluate(()=>Date.now());await page.clock.setFixedTime(new Date(now+120_000));}

test('a same-turn click cannot start a new request after scope revalidation begins',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value),save=await completeMeasurement(slot);c.value.hold=true;
 try{await advance(page);await save.evaluate(button=>{window.dispatchEvent(new Event('online'));(button as HTMLButtonElement).click();});await c.requested;await expect(dialog).not.toBeVisible();await expect(page.getByTestId('kpi-period-scope-state')).toContainText('Checking access');await page.waitForTimeout(300);expect(c.value.posts).toBe(0);expect(denied).toEqual([]);}finally{c.release();}
});

test('a command waiting for the owner lock cannot dispatch after scope invalidation',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`;
 await page.evaluate(async name=>{let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});(window as unknown as {releaseSyntheticLock:()=>void}).releaseSyntheticLock=release;await new Promise<void>(resolve=>{void navigator.locks.request(name,async()=>{resolve();await gate;});});},key);
 try{await save.click();await expect(slot.getByRole('button',{name:'Saving…'})).toBeDisabled();c.value.hold=true;await advance(page);await page.evaluate(()=>window.dispatchEvent(new Event('online')));await c.requested;await page.evaluate(()=>(window as unknown as {releaseSyntheticLock:()=>void}).releaseSyntheticLock());await page.waitForTimeout(300);expect(c.value.posts).toBe(0);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBeNull();expect(denied).toEqual([]);}finally{await page.evaluate(()=>(window as unknown as {releaseSyntheticLock:()=>void}).releaseSyntheticLock());c.release();}
});

test('an in-flight request retains its original journal across revalidation without replay',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value),save=await completeMeasurement(slot);let seen!:()=>void,release!:()=>void;const requested=new Promise<void>(resolve=>{seen=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});const sent:string[]=[];
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected command');sent.push(request.postDataJSON().requestId);seen();await gate;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic response'}}}).catch(()=>{});});
 try{await save.click();await requested;expect(sent).toHaveLength(1);c.value.hold=true;await advance(page);await page.evaluate(()=>window.dispatchEvent(new Event('online')));await c.requested;c.release();release();await expect.poll(async()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-period-request:v1:')).map(key=>JSON.parse(localStorage.getItem(key)!).requestId))).toEqual([sent[0]]);await page.waitForTimeout(300);expect(sent).toHaveLength(1);expect(denied).toEqual([]);}finally{release();c.release();}
});

test('a same-turn period navigation prevents the old editor from starting a request',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 await save.evaluate(button=>{const url=new URL(window.location.href);url.searchParams.set('period','other-synthetic-cycle');window.history.replaceState(null,'',url.pathname+url.search);(button as HTMLButtonElement).click();});
 await page.waitForTimeout(300);expect(c.value.posts).toBe(0);expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-period-request:v1:')))).toEqual([]);expect(denied).toEqual([]);
});

test('an authorized double click sends exactly one command and confirms its bound receipt',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id};
 const key=`pm-period-request:v1:${encodeURIComponent(owner.workspaceId)}:${encodeURIComponent(owner.actorId)}`;
 let seen!:()=>void,release!:()=>void;const requested=new Promise<void>(resolve=>{seen=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),sent:string[]=[];
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected command');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());sent.push(envelope.requestId);seen();await gate;c.value.version=4;await route.fulfill({json:{id:'synthetic-cycle',version:4}}).catch(()=>{});});
 await page.route('**/api/kpi-periods/outcome/check',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected outcome');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());await route.fulfill({json:{status:'completed',...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),result:{id:'synthetic-cycle',version:4}}});});
 try{await save.evaluate(button=>{(button as HTMLButtonElement).click();(button as HTMLButtonElement).click();});await requested;expect(sent).toHaveLength(1);release();await expect.poll(async()=>page.evaluate(name=>localStorage.getItem(name),key)).toBeNull();await expect(page.getByRole('dialog',{name:'KPI period 2026-10'})).toContainText('Version 4');await page.waitForTimeout(300);expect(sent).toHaveLength(1);expect(denied).toEqual([]);}finally{release();}
});

test('discarding an unsent draft does not erase an already dispatched journal',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`;
 let seen!:()=>void,release!:()=>void;const requested=new Promise<void>(resolve=>{seen=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),sent:string[]=[];
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected command');sent.push(request.postDataJSON().requestId);seen();await gate;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic response'}}}).catch(()=>{});});
 try{await save.click();await requested;const original=await page.evaluate(name=>localStorage.getItem(name),key);expect(original).not.toBeNull();await dialog.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('alertdialog',{name:'Unsaved drafts'}).getByRole('button',{name:'Discard unsent drafts'}).click();await expect(dialog).not.toBeVisible();release();await page.waitForTimeout(300);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);expect(sent).toHaveLength(1);expect(denied).toEqual([]);}finally{release();}
});

test('typing while a command is in flight retains the newer draft and original journal',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`;
 let seen!:()=>void,release!:()=>void;const requested=new Promise<void>(resolve=>{seen=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),sent:string[]=[];
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected command');sent.push(request.postDataJSON().requestId);seen();await gate;await route.fulfill({json:{id:'synthetic-cycle',version:4}}).catch(()=>{});});
 try{await save.click();await requested;const original=await page.evaluate(name=>localStorage.getItem(name),key);expect(original).not.toBeNull();await slot.getByLabel('Source key').fill('typed-after-dispatch');release();await page.waitForTimeout(300);await expect(slot.getByLabel('Source key')).toHaveValue('typed-after-dispatch');expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);expect(sent).toHaveLength(1);expect(denied).toEqual([]);}finally{release();}
});

test('journal storage failure refuses dispatch and leaves the working draft in memory',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value),save=await completeMeasurement(slot);
 await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('pm-period-request:v1:'))throw new DOMException('Synthetic storage blocked','QuotaExceededError');return original.call(this,key,value);};});
 await save.click();await expect(slot.locator('.kpi-period-submit [role="status"]')).toContainText('Synthetic storage blocked');expect(c.value.posts).toBe(0);
 await dialog.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('alertdialog',{name:'Unsaved drafts'}).getByRole('button',{name:'Keep in this page'}).click();await page.getByRole('button',{name:'Open period 2026-10'}).click();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-source');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('an authorized decision settles its receipt while a different old-version draft is quarantined',async({page,context})=>{
 const denied=await isolate(context),c=controls();c.value.multiple=true;c.value.allowDecision=true;const {dialog,slot}=await setup(page,c.value),amendment=dialog.getByRole('region',{name:'Pending amendment'});
 await slot.getByLabel('Source key').fill('different-unsent-draft');await amendment.getByLabel('Decision reason').fill('synthetic approval');
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id},key=`pm-period-request:v1:${encodeURIComponent(owner.workspaceId)}:${encodeURIComponent(owner.actorId)}`,sent:string[]=[];
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected command');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());if(envelope.command.type!=='DECIDE_KPI_AMENDMENT'||!envelope.command.approved)throw Error('Unexpected decision');sent.push(envelope.requestId);c.value.version=4;await route.fulfill({json:{id:'synthetic-cycle',version:4}});});
 await page.route('**/api/kpi-periods/outcome/check',async route=>{const request=route.request(),base=test.info().project.use.baseURL;if(new URL(request.url()).origin!==base||request.method()!=='POST')throw Error('Unexpected outcome');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());await route.fulfill({json:{status:'completed',...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),result:{id:'synthetic-cycle',version:4}}});});
 await amendment.getByRole('button',{name:'Approve amendment'}).click();await expect.poll(async()=>page.evaluate(name=>localStorage.getItem(name),key)).toBeNull();await expect(dialog.getByRole('region',{name:'KPI input editor'}).getByRole('alert')).toContainText('Data or access changed');await expect(slot).not.toBeVisible();await expect(dialog.getByRole('status').filter({hasText:'1 draft(s) kept'})).toBeVisible();expect(sent).toHaveLength(1);expect(denied).toEqual([]);
});
