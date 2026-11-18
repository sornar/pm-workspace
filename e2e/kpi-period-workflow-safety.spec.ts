import {test,expect,type Locator,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {isolate,onlineAfterTimeout} from '../tests/support/kpi-period-synthetic-fixture';
import {deferred,goAwayAndBack,holdPeriodLock,setupWorkflow,workflowControls} from '../tests/support/kpi-period-workflow-fixture';
import {parseKpiPeriodEnvelope} from '../src/domain/kpi-period-envelope';
import {envelopeDigest} from '../src/lib/bound-envelope-digest';

async function openBackfill(page:Page){await page.getByRole('button',{name:'Backfill certified source',exact:true}).click();const form=page.getByRole('region',{name:'KPI backfill'});await expect(form.getByLabel('Source key')).toBeVisible();return form;}
async function completeBackfill(form:Locator){
 await form.getByLabel('Period scheme ID').fill('synthetic-scheme');await form.getByLabel('KPI ID').fill('1');await form.getByLabel('Input key').fill('monthly');await form.getByLabel('Aggregation').selectOption('SUM');await form.getByLabel('Value',{exact:true}).fill('5');await form.getByLabel('Source key').fill('original-source');await form.getByLabel('Evidence reference').fill('synthetic-evidence');await form.getByLabel('SHA-256 content hash').fill('a'.repeat(64));await form.getByLabel('Correction reason').fill('synthetic reason');await form.getByLabel('I attest this source').check();
}
async function openCreate(page:Page){await page.getByRole('button',{name:'Create KPI period',exact:true}).click();const form=page.getByRole('region',{name:'Create KPI period'});await expect(form.getByRole('button',{name:'Add Synthetic 1',exact:true})).toBeVisible();return form;}
async function completeCreate(form:Locator){
 await form.getByLabel('Period scheme ID').fill('synthetic-scheme');await form.getByRole('button',{name:'Add Synthetic 1',exact:true}).click();const row=form.getByRole('group',{name:'Synthetic 1 · items'});await row.getByLabel('Aggregation').selectOption('SUM');await row.getByLabel('Direction').selectOption('HIGHER_IS_BETTER');await row.getByLabel('Weight (basis points)').fill('10000');await row.getByLabel('Assigned editor').selectOption('synthetic-editor');await row.getByLabel('Input key').fill('monthly');await row.getByLabel('Source contract').fill('original-contract');return row;
}
async function keep(page:Page,form:Locator){await form.getByRole('button',{name:'Cancel'}).click();const choice=page.getByRole('alertdialog',{name:'Unsaved drafts'});await expect(choice).toBeVisible();await choice.getByRole('button',{name:'Keep in this page'}).click();await expect(form).not.toBeVisible();}

test('an incomplete backfill draft reopens only after Team-read access is rechecked',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);let form=await openBackfill(page);await form.getByLabel('Source key').fill('partial-source');await keep(page,form);await goAwayAndBack(page);const before=control.accessReads,gate=deferred();control.accessGate=gate;await page.getByRole('button',{name:'Backfill certified source',exact:true}).click();form=page.getByRole('region',{name:'KPI backfill'});try{await gate.requested;await expect(form.getByLabel('Source key')).toHaveCount(0);control.accessGate=null;gate.release();await expect(form.getByLabel('Source key')).toHaveValue('partial-source');}finally{gate.release();}expect(control.accessReads).toBeGreaterThan(before);expect(control.previews).toBe(0);
 control.accessDenied=true;await onlineAfterTimeout(page);await expect(form.getByRole('alert')).toContainText('Synthetic access denied');await expect(form.getByLabel('Source key')).not.toBeVisible();control.accessDenied=false;await form.getByRole('button',{name:'Retry access check'}).click();await expect(form.getByLabel('Source key')).toHaveValue('partial-source');expect(control.previews).toBe(0);expect(control.posts).toBe(0);expect(denied).toEqual([]);
});

test('a backfill preview and held confirmation cannot use an edited draft',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openBackfill(page);await completeBackfill(form);const gate=deferred();control.previewGate=gate;
 try{await form.getByRole('button',{name:'Preview backfill'}).click();await gate.requested;await form.getByLabel('Source key').fill('after-preview-start');control.previewGate=null;gate.release();await expect(form.getByRole('region',{name:'Backfill preview result'})).toHaveCount(0);await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('button',{name:'Confirm this source'})).toBeEnabled();
  const lock=await holdPeriodLock(page);try{await form.getByRole('button',{name:'Confirm this source'}).click();await expect(form.getByRole('button',{name:'Saving…'})).toBeDisabled();await form.getByLabel('Source key').fill('after-confirm-click');await lock.release();await page.waitForTimeout(300);expect(control.posts).toBe(0);expect(await page.evaluate(name=>localStorage.getItem(name),lock.key)).toBeNull();}finally{await lock.release();}
  await form.getByRole('button',{name:'Preview backfill'}).click();await form.getByRole('button',{name:'Confirm this source'}).click();await expect.poll(()=>control.posts).toBe(1);const sent=control.sent[0] as {command:{observation:{sourceKey:string}}};expect(sent.command.observation.sourceKey).toBe('after-confirm-click');expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a creation draft selected from two pages is hidden until each page is rechecked',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);let form=await openCreate(page);await form.getByRole('button',{name:'Add Synthetic 1',exact:true}).click();const first=form.getByRole('group',{name:'Synthetic 1 · items'});await first.getByLabel('Source contract').fill('first-private-contract');await form.getByRole('button',{name:'Next',exact:true}).click();await form.getByRole('button',{name:'Add Synthetic 21',exact:true}).click();const second=form.getByRole('group',{name:'Synthetic 21 · items'});await second.getByLabel('Source contract').fill('second-private-contract');await keep(page,form);await goAwayAndBack(page);
 const gate=deferred();control.catalogGate=gate;await page.getByRole('button',{name:'Create KPI period',exact:true}).click();form=page.getByRole('region',{name:'Create KPI period'});try{await gate.requested;await expect(form.getByText('first-private-contract')).toHaveCount(0);await expect(form.getByLabel('Source contract')).toHaveCount(0);control.catalogGate=null;gate.release();await expect(first.getByLabel('Source contract')).toHaveValue('first-private-contract');await expect(second.getByLabel('Source contract')).toHaveValue('second-private-contract');expect(control.catalogReads).toContain(20);
  control.changedDefinition=true;await onlineAfterTimeout(page);await expect(form.getByRole('alert')).toContainText('catalog or access changed');await expect(form.getByLabel('Source contract')).toHaveCount(0);control.changedDefinition=false;await onlineAfterTimeout(page);await expect(first.getByLabel('Source contract')).toHaveValue('first-private-contract');await expect(second.getByLabel('Source contract')).toHaveValue('second-private-contract');
  control.missingSecond=true;await onlineAfterTimeout(page);await expect(form.getByRole('alert')).toContainText('catalog or access changed');await expect(form.getByLabel('Source contract')).toHaveCount(0);control.missingSecond=false;await onlineAfterTimeout(page);await expect(second.getByLabel('Source contract')).toHaveValue('second-private-contract');
  control.catalogDenied=true;await onlineAfterTimeout(page);await expect(form.getByRole('alert')).toContainText('KPI catalog access is unavailable');await expect(form.getByLabel('Source contract')).toHaveCount(0);control.catalogDenied=false;await form.getByRole('button',{name:'Retry'}).click();await expect(first.getByLabel('Source contract')).toHaveValue('first-private-contract');expect(control.posts).toBe(0);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('unavailable catalog selections can be removed without losing other draft fields',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page);
 await form.getByRole('button',{name:'Add Synthetic 1',exact:true}).click();const first=form.getByRole('group',{name:'Synthetic 1 · items'});await first.getByLabel('Source contract').fill('keep-this-contract');
 await form.getByRole('button',{name:'Next',exact:true}).click();await form.getByRole('button',{name:'Add Synthetic 21',exact:true}).click();control.changedDefinition=true;await onlineAfterTimeout(page);
 const alert=form.getByRole('alert');await expect(alert).toContainText('catalog or access changed');const remove=alert.getByRole('button',{name:'Remove unavailable selections'});await expect(remove).toBeVisible();await remove.click();await expect(alert).toBeVisible();
 await page.evaluate(()=>{window.confirm=()=>true;});await remove.click();await expect(first.getByLabel('Source contract')).toHaveValue('keep-this-contract');await expect(form.getByRole('group',{name:'Synthetic 21 · items'})).toHaveCount(0);expect(control.posts).toBe(0);expect(denied).toEqual([]);
});

test('a preview denial hides the retained input until access is explicitly retried',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openBackfill(page);await completeBackfill(form);control.previewDenied=true;await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('alert')).toContainText('Team read access is unavailable');await expect(form.getByLabel('Source key')).toHaveCount(0);expect(control.posts).toBe(0);
 control.previewDenied=false;await form.getByRole('button',{name:'Retry access check'}).click();await expect(form.getByLabel('Source key')).toHaveValue('original-source');await expect(form.getByRole('region',{name:'Backfill preview result'})).toHaveCount(0);expect(control.previews).toBe(1);expect(denied).toEqual([]);
});

test('a preview for a different month is rejected instead of becoming a confirmation',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openBackfill(page);await completeBackfill(form);control.invalidPreview=true;await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('alert')).toContainText('Unable to verify the backfill preview');await expect(form.getByRole('button',{name:'Confirm this source'})).toHaveCount(0);expect(control.posts).toBe(0);
 control.invalidPreview=false;await form.getByRole('button',{name:'Retry',exact:true}).click();await expect(form.getByRole('button',{name:'Confirm this source'})).toBeEnabled();expect(control.previews).toBe(2);expect(denied).toEqual([]);
});

test('a denied in-flight backfill hides newer edits and retains its original journal',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openBackfill(page);await completeBackfill(form);await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('button',{name:'Confirm this source'})).toBeEnabled();
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`,gate=deferred();control.commandGate=gate;control.commandDenied=true;
 try{await form.getByRole('button',{name:'Confirm this source'}).click();await gate.requested;const original=await page.evaluate(name=>localStorage.getItem(name),key);expect(original).not.toBeNull();await form.getByLabel('Source key').fill('newer-input');control.commandGate=null;gate.release();await expect(form.getByRole('alert')).toContainText('Team read access is unavailable');await expect(form.getByLabel('Source key')).toHaveCount(0);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);
  control.commandDenied=false;await form.getByRole('button',{name:'Retry access check'}).click();await expect(form.getByLabel('Source key')).toHaveValue('newer-input');await expect(form.getByRole('region',{name:'Backfill preview result'})).toHaveCount(0);expect(control.posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a denied in-flight create hides newer edits and retains its original journal',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page),row=await completeCreate(form),bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`,gate=deferred();control.commandGate=gate;control.commandDenied=true;
 try{await form.getByRole('button',{name:'Create cycle'}).click();await gate.requested;const original=await page.evaluate(name=>localStorage.getItem(name),key);expect(original).not.toBeNull();await row.getByLabel('Source contract').fill('newer-contract');control.commandGate=null;gate.release();await expect(form.getByRole('alert')).toContainText('KPI catalog access is unavailable');await expect(form.getByLabel('Source contract')).toHaveCount(0);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);
  control.commandDenied=false;await form.getByRole('button',{name:'Retry'}).click();await expect(row.getByLabel('Source contract')).toHaveValue('newer-contract');expect(control.posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a late denial for one owner cannot hide or alter a new owner’s draft',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);let form=await openBackfill(page);await completeBackfill(form);await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('button',{name:'Confirm this source'})).toBeEnabled();const gate=deferred();control.commandGate=gate;control.commandDenied=true;
 try{await form.getByRole('button',{name:'Confirm this source'}).click();await gate.requested;control.actorOverride='synthetic-other-owner';await onlineAfterTimeout(page);await expect(form).not.toBeVisible();form=await openBackfill(page);await expect(form.getByLabel('Source key')).toHaveValue('');await form.getByLabel('Source key').fill('new-owner-draft');control.commandGate=null;gate.release();await page.waitForTimeout(400);await expect(form.getByLabel('Source key')).toHaveValue('new-owner-draft');await expect(form.getByRole('alert')).toHaveCount(0);expect(control.posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('discarding all working drafts never deletes an already-dispatched journal',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openBackfill(page);await completeBackfill(form);await form.getByRole('button',{name:'Preview backfill'}).click();await expect(form.getByRole('button',{name:'Confirm this source'})).toBeEnabled();const bootstrap=await(await page.request.get('/api/bootstrap')).json(),key=`pm-period-request:v1:${encodeURIComponent(bootstrap.session.workspaceId??bootstrap.session.mode)}:${encodeURIComponent(bootstrap.session.actor.id)}`,gate=deferred();control.commandGate=gate;
 try{await form.getByRole('button',{name:'Confirm this source'}).click();await gate.requested;const original=await page.evaluate(name=>localStorage.getItem(name),key);expect(original).not.toBeNull();await keep(page,form);await page.evaluate(()=>{window.confirm=()=>true;});await page.getByRole('button',{name:'Discard all KPI period drafts'}).click();await expect(page.getByRole('button',{name:'Discard all KPI period drafts'})).toHaveCount(0);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);control.commandGate=null;gate.release();await page.waitForTimeout(300);expect(await page.evaluate(name=>localStorage.getItem(name),key)).toBe(original);expect(control.posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a held create command cannot dispatch after an input changes',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page),row=await completeCreate(form),create=form.getByRole('button',{name:'Create cycle'});await expect(create).toBeEnabled();const lock=await holdPeriodLock(page);
 try{await create.click();await expect(form.getByRole('button',{name:'Creating cycle…'})).toBeDisabled();await row.getByLabel('Source contract').fill('changed-after-click');await lock.release();await page.waitForTimeout(300);expect(control.posts).toBe(0);expect(await page.evaluate(name=>localStorage.getItem(name),lock.key)).toBeNull();
  await create.click();await expect.poll(()=>control.posts).toBe(1);const sent=control.sent[0] as {command:{manifest:Array<{slots:Array<{sourceContract:string}>}>}};expect(sent.command.manifest[0].slots[0].sourceContract).toBe('changed-after-click');expect(denied).toEqual([]);
 }finally{await lock.release();}
});

test('confirmed create preserves newer edits and requires explicit preparation of a separate draft',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page),row=await completeCreate(form),gate=deferred();
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id};
 const sent:Array<ReturnType<typeof parseKpiPeriodEnvelope>>=[];let outcomeGate:ReturnType<typeof deferred>|null=null;
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected command');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());sent.push(envelope);if(sent.length===1){gate.seen();await gate.promise;await route.fulfill({json:{id:envelope.command.type==='CREATE_KPI_CYCLE'?envelope.command.id:'invalid',version:1}}).catch(()=>{});}else await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic response'}}}).catch(()=>{});});
 await page.route('**/api/kpi-periods/outcome/check',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected outcome');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());if(envelope.command.type!=='CREATE_KPI_CYCLE')throw Error('Unexpected outcome command');const waiting=outcomeGate;if(waiting){waiting.seen();await waiting.promise;}await route.fulfill({json:{status:'completed',...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),result:{id:envelope.command.id,version:1}}}).catch(()=>{});});
 try{
  await form.getByRole('button',{name:'Create cycle'}).click();await gate.requested;await row.getByLabel('Source contract').fill('newer-contract');gate.release();
  const pending=page.getByRole('status',{name:'KPI pending request'});await expect(pending).toBeVisible();await pending.getByRole('button',{name:'Check original result'}).click();await expect(pending).toContainText('Original request confirmed');
  await keep(page,form);await page.evaluate(()=>{Object.defineProperty(navigator,'locks',{value:undefined,configurable:true});});await page.getByRole('button',{name:'Create KPI period',exact:true}).click();
  await expect(form.getByRole('button',{name:'Review previous create result'})).toBeDisabled();await expect(form).toContainText('Web Locks are required to verify the original request.');
  await keep(page,form);await page.evaluate(()=>{delete (navigator as unknown as {locks?:LockManager}).locks;});await page.getByRole('button',{name:'Create KPI period',exact:true}).click();
  await form.getByRole('button',{name:'Review previous create result'}).click();await expect(form.getByRole('status').filter({hasText:'The original period was created'})).toBeVisible();
  await page.setViewportSize({width:390,height:844});const recoveryBanner=form.locator('.warning-banner').filter({hasText:'The original period was created'}),reviewButton=recoveryBanner.getByRole('button',{name:'Review previous create result'}),openButton=recoveryBanner.getByRole('button',{name:'Open created period'}),prepareButton=recoveryBanner.getByRole('button',{name:'Prepare a separate draft'});
  await recoveryBanner.scrollIntoViewIfNeeded();await reviewButton.focus();await page.keyboard.press('Tab');await expect(openButton).toBeFocused();await page.keyboard.press('Tab');await expect(prepareButton).toBeFocused();
  const box=await recoveryBanner.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(390);
  const audit=await new AxeBuilder({page}).include('section[aria-label="Create KPI period"] > .warning-banner').withTags(['wcag2a','wcag2aa']).analyze();expect(audit.violations).toEqual([]);await page.screenshot({path:test.info().outputPath('create-recovery-mobile.png')});await page.setViewportSize({width:1440,height:960});
  await expect(form.getByRole('button',{name:'Create cycle'})).toBeDisabled();await expect(row.getByLabel('Source contract')).toHaveValue('newer-contract');
  const prepare=form.getByRole('button',{name:'Prepare a separate draft'});await prepare.click();await expect(prepare).toBeVisible();expect(sent).toHaveLength(1);
  await page.evaluate(()=>{window.confirm=()=>true;});const verifyGate=deferred();outcomeGate=verifyGate;
  try{await prepare.click();await verifyGate.requested;await row.getByLabel('Source contract').fill('edited-during-verification');outcomeGate=null;verifyGate.release();await expect(prepare).toBeEnabled();await expect(form.getByRole('button',{name:'Create cycle'})).toBeDisabled();expect(sent).toHaveLength(1);}finally{verifyGate.release();}
  await prepare.click();await expect(row.getByLabel('Source contract')).toHaveValue('edited-during-verification');await expect(form.getByRole('button',{name:'Create cycle'})).toBeEnabled();expect(sent).toHaveLength(1);
  await form.getByRole('button',{name:'Create cycle'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[0].command.type).toBe('CREATE_KPI_CYCLE');expect(sent[1].command.type).toBe('CREATE_KPI_CYCLE');
  if(sent[0].command.type!=='CREATE_KPI_CYCLE'||sent[1].command.type!=='CREATE_KPI_CYCLE')throw Error('Unexpected create envelopes');expect(sent[1].command.id).not.toBe(sent[0].command.id);expect(sent[1].command.manifest[0].slots[0].sourceContract).toBe('edited-during-verification');expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a denied create-result recheck hides the draft and never prepares or sends another command',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page),row=await completeCreate(form),gate=deferred();
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id};let posts=0,recheckDenied=false;
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected command');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());if(envelope.command.type!=='CREATE_KPI_CYCLE')throw Error('Unexpected command');posts++;gate.seen();await gate.promise;await route.fulfill({json:{id:envelope.command.id,version:1}}).catch(()=>{});});
 await page.route('**/api/kpi-periods/outcome/check',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected outcome');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());if(envelope.command.type!=='CREATE_KPI_CYCLE')throw Error('Unexpected outcome');if(recheckDenied)return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'Synthetic revoked access'}}}).catch(()=>{});await route.fulfill({json:{status:'completed',...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),result:{id:envelope.command.id,version:1}}}).catch(()=>{});});
 try{
  await form.getByRole('button',{name:'Create cycle'}).click();await gate.requested;await row.getByLabel('Source contract').fill('unsent-after-dispatch');gate.release();
  const pending=page.getByRole('status',{name:'KPI pending request'});await pending.getByRole('button',{name:'Check original result'}).click();await expect(pending).toContainText('Original request confirmed');recheckDenied=true;
  await form.getByRole('button',{name:'Review previous create result'}).click();await expect(form.getByRole('alert')).toContainText('KPI catalog access is unavailable');await expect(form.getByLabel('Source contract')).toHaveCount(0);
  await expect(form.getByRole('button',{name:'Prepare a separate draft'})).toHaveCount(0);expect(posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});

test('a bound rejection keeps the edited draft and does not offer a success-only fork',async({page,context})=>{
 const denied=await isolate(context),control=workflowControls();await setupWorkflow(page,control);const form=await openCreate(page),row=await completeCreate(form),gate=deferred();
 const bootstrap=await(await page.request.get('/api/bootstrap')).json(),owner={workspaceId:bootstrap.session.workspaceId??bootstrap.session.mode,actorId:bootstrap.session.actor.id};let posts=0;
 await page.route('**/api/kpi-periods/commands',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected command');posts++;gate.seen();await gate.promise;await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic response'}}}).catch(()=>{});});
 await page.route('**/api/kpi-periods/outcome/check',async route=>{const request=route.request();if(new URL(request.url()).origin!==test.info().project.use.baseURL||request.method()!=='POST')throw Error('Unexpected outcome');const envelope=parseKpiPeriodEnvelope(request.postDataJSON());await route.fulfill({json:{status:'rejected',...owner,requestId:envelope.requestId,bindingVersion:1,commandHash:await envelopeDigest('period',envelope),error:{code:'CONFLICT',status:409}}}).catch(()=>{});});
 try{
  await form.getByRole('button',{name:'Create cycle'}).click();await gate.requested;await row.getByLabel('Source contract').fill('retained-after-rejection');gate.release();
  const pending=page.getByRole('status',{name:'KPI pending request'});await pending.getByRole('button',{name:'Check original result'}).click();await expect(pending).toContainText('The KPI period changed');
  await form.getByRole('button',{name:'Review previous create result'}).click();await expect(form.getByRole('status').filter({hasText:'The original create request was rejected'})).toBeVisible();
  await expect(row.getByLabel('Source contract')).toHaveValue('retained-after-rejection');await expect(form.getByRole('button',{name:'Create cycle'})).toBeEnabled();await expect(form.getByRole('button',{name:'Prepare a separate draft'})).toHaveCount(0);expect(posts).toBe(1);expect(denied).toEqual([]);
 }finally{gate.release();}
});
