import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {isolate,setup,onlineAfterTimeout,controls} from '../tests/support/kpi-period-synthetic-fixture';

test('same-owner refresh and collapsing the editor retain an unsaved measurement',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-unsaved');await slot.getByLabel('Value',{exact:true}).fill('7');await slot.getByLabel('I attest this source').check();
 await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(slot).not.toBeVisible();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-unsaved');
 const reads=c.value.editorReads;await onlineAfterTimeout(page);await expect.poll(()=>c.value.editorReads).toBeGreaterThan(reads);await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-unsaved');await expect(slot.getByLabel('Value',{exact:true})).toHaveValue('7');await expect(slot.getByLabel('I attest this source')).toBeChecked();
 await page.keyboard.press('Escape');const choice=page.getByRole('alertdialog',{name:'Unsaved drafts'});await expect(choice).toBeVisible();await expect(choice.getByRole('button',{name:'Stay'})).toBeFocused();await choice.getByRole('button',{name:'Stay'}).click();await expect(dialog).toBeVisible();await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-unsaved');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('a failed scope refresh hides the draft and a matching retry restores it',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-held');c.value.bootstrapFail=true;await onlineAfterTimeout(page);
 const state=page.getByTestId('kpi-period-scope-state');await expect(state).toContainText('Unable to verify access');await expect(dialog).not.toBeVisible();await expect(slot).not.toBeVisible();c.value.bootstrapFail=false;await state.getByRole('button',{name:'Retry'}).click();await expect(dialog).toBeVisible();await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-held');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('a changed period version quarantines the draft until matching data returns or the user discards it',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-older');await slot.getByLabel('Value',{exact:true}).fill('7');await slot.getByLabel('Evidence reference').fill('synthetic-evidence');await slot.getByLabel('SHA-256 content hash').fill('a'.repeat(64));await expect(slot.getByRole('button',{name:'Save measurement'})).toBeEnabled();
 await slot.getByRole('button',{name:'Save measurement'}).evaluate(button=>{(window as unknown as {oldSave:HTMLElement}).oldSave=button as HTMLElement;});const editor=dialog.getByRole('region',{name:'KPI input editor'}),hiddenSlot=dialog.locator('[aria-label="monthly measurement"]'),reads=c.value.editorReads;c.value.version=4;await onlineAfterTimeout(page);await expect.poll(()=>c.value.editorReads).toBeGreaterThan(reads);await expect(editor.getByRole('alert')).toContainText('Data or access changed');await expect(hiddenSlot).not.toBeVisible();await page.evaluate(()=>(window as unknown as {oldSave:HTMLElement}).oldSave.click());expect(c.value.posts).toBe(0);
 const later=c.value.editorReads;c.value.version=3;await onlineAfterTimeout(page);await expect.poll(()=>c.value.editorReads).toBeGreaterThan(later);await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-older');await expect(slot.getByRole('button',{name:'Save measurement'})).toBeEnabled();
 c.value.version=4;await onlineAfterTimeout(page);await expect(editor.getByRole('alert')).toContainText('Data or access changed');await page.evaluate(()=>{window.confirm=()=>true;});await editor.getByRole('button',{name:'Discard drafts and load current data'}).click();await expect(editor.getByRole('alert')).toHaveCount(0);await expect(editor.getByRole('button',{name:'Edit measurement'})).toBeVisible();expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('a same-owner scope reduction hides a draft and restores it only after matching revalidation',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-private-draft');const reads=c.value.editorReads;
 c.value.changedScope=true;c.value.hideSlot=true;await onlineAfterTimeout(page);await expect.poll(()=>c.value.editorReads).toBeGreaterThan(reads);await expect(slot).not.toBeVisible();expect(c.value.posts).toBe(0);
 const later=c.value.editorReads;c.value.changedScope=false;c.value.hideSlot=false;await onlineAfterTimeout(page);await expect.poll(()=>c.value.editorReads).toBeGreaterThan(later);await expect(slot.getByLabel('Source key')).toHaveValue('synthetic-private-draft');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('keep, stay and discard handle independent measurement and amendment drafts',async({page,context})=>{
 const denied=await isolate(context),c=controls();c.value.multiple=true;const {dialog,slot}=await setup(page,c.value),second=dialog.getByRole('group',{name:'second-monthly measurement'}),amendment=dialog.getByRole('region',{name:'Pending amendment'});
 await slot.getByLabel('Source key').fill('first-draft');await slot.getByLabel('Value',{exact:true}).fill('7');await slot.getByLabel('I attest this source').check();await second.getByRole('button',{name:'Edit measurement'}).click();await second.getByLabel('Source key').fill('second-draft');await amendment.getByLabel('Decision reason').fill('draft reason');
 await dialog.getByRole('button',{name:'Close dialog'}).click();let choice=page.getByRole('alertdialog',{name:'Unsaved drafts'});await expect(choice).toBeVisible();await choice.getByRole('button',{name:'Keep in this page'}).click();await expect(dialog).not.toBeVisible();
 expect(await page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});return !window.dispatchEvent(event);})).toBe(true);
 await page.getByRole('button',{name:'Open period 2026-10'}).click();await expect(dialog).toBeVisible();await expect(dialog.getByRole('status').filter({hasText:'3 draft(s) kept'})).toBeVisible();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();
 await expect(slot.getByLabel('Source key')).toHaveValue('first-draft');await expect(slot.getByLabel('Value',{exact:true})).toHaveValue('7');await expect(slot.getByLabel('I attest this source')).toBeChecked();await expect(second.getByLabel('Source key')).toHaveValue('second-draft');await expect(amendment.getByLabel('Decision reason')).toHaveValue('draft reason');
 await dialog.getByRole('button',{name:'Close dialog'}).click();choice=page.getByRole('alertdialog',{name:'Unsaved drafts'});await choice.getByRole('button',{name:'Discard unsent drafts'}).click();await expect(dialog).not.toBeVisible();await page.getByRole('button',{name:'Open period 2026-10'}).click();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(dialog.getByRole('button',{name:'Edit measurement'})).toHaveCount(2);await expect(amendment.getByLabel('Decision reason')).toHaveValue('');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('discarding one decision draft leaves another form intact',async({page,context})=>{
 const denied=await isolate(context),c=controls();c.value.multiple=true;const {dialog,slot}=await setup(page,c.value),amendment=dialog.getByRole('region',{name:'Pending amendment'});await slot.getByLabel('Source key').fill('independent-measurement');await amendment.getByLabel('Decision reason').fill('independent-reason');
 const discard=amendment.getByRole('button',{name:'Discard decision draft'});await discard.click();await expect(amendment.getByLabel('Decision reason')).toHaveValue('independent-reason');await page.evaluate(()=>{window.confirm=()=>true;});await discard.click();await expect(amendment.getByLabel('Decision reason')).toHaveValue('');await expect(slot.getByLabel('Source key')).toHaveValue('independent-measurement');await expect(dialog.getByRole('status').filter({hasText:'1 draft(s) kept'})).toBeVisible();expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('a kept draft survives same-document navigation only for its original validated context',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('route-draft');
 await page.evaluate(()=>{const url=new URL(window.location.href);url.searchParams.delete('period');window.history.pushState(null,'',url.pathname+url.search);window.dispatchEvent(new PopStateEvent('popstate'));});await expect(dialog).not.toBeVisible();
 c.value.version=4;await page.getByRole('button',{name:'Open period 2026-10'}).click();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(dialog.getByRole('region',{name:'KPI input editor'}).getByRole('alert')).toContainText('Data or access changed');await expect(slot).not.toBeVisible();
 c.value.version=3;await onlineAfterTimeout(page);await expect(slot.getByLabel('Source key')).toHaveValue('route-draft');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('changing owner purges the old draft before a new actor can edit',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('only-owner-a');c.value.actorOverride='synthetic-actor-b';await onlineAfterTimeout(page);
 await expect(dialog).toBeVisible();await expect(page.locator('.warning-banner').filter({hasText:'KPI period draft(s) kept'})).toHaveCount(0);await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await slot.getByRole('button',{name:'Edit measurement'}).click();await expect(slot.getByLabel('Source key')).toHaveValue('');await slot.getByLabel('Source key').fill('only-owner-b');
 c.value.actorOverride='';await onlineAfterTimeout(page);await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await slot.getByRole('button',{name:'Edit measurement'}).click();await expect(slot.getByLabel('Source key')).toHaveValue('');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('a kept draft survives navigation away from and back to the period page',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('different-route-draft');
 await dialog.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('alertdialog',{name:'Unsaved drafts'}).getByRole('button',{name:'Keep in this page'}).click();await expect(page.getByRole('status').filter({hasText:'1 KPI period draft(s) kept'})).toBeVisible();
 await page.evaluate(()=>{window.history.pushState(null,'','/actions');window.dispatchEvent(new PopStateEvent('popstate'));});await expect(page).toHaveURL(/\/actions$/);
 await page.evaluate(()=>{window.history.pushState(null,'','/kpi/periods?month=2026-10&period=synthetic-cycle');window.dispatchEvent(new PopStateEvent('popstate'));});await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(slot.getByLabel('Source key')).toHaveValue('different-route-draft');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('canceling sign-out preserves a kept in-memory draft',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('draft-before-signout');await dialog.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('alertdialog',{name:'Unsaved drafts'}).getByRole('button',{name:'Keep in this page'}).click();
 await page.getByRole('button',{name:'Account menu'}).click();await page.getByRole('menuitem',{name:'Sign out'}).click();expect(await page.evaluate(()=>(window as unknown as {syntheticConfirms:number}).syntheticConfirms)).toBe(1);await page.getByRole('button',{name:'Open period 2026-10'}).click();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await expect(slot.getByLabel('Source key')).toHaveValue('draft-before-signout');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('the close decision is keyboard accessible on a narrow screen',async({page,context})=>{
 await page.setViewportSize({width:390,height:844});const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('accessible-draft');
 const close=dialog.getByRole('button',{name:'Close dialog'});await close.click();const choice=page.getByRole('alertdialog',{name:'Unsaved drafts'}),stay=choice.getByRole('button',{name:'Stay'}),keep=choice.getByRole('button',{name:'Keep in this page'}),discard=choice.getByRole('button',{name:'Discard unsent drafts'});
 await expect(stay).toBeFocused();await expect(keep).toBeInViewport();await expect(discard).toBeInViewport();await page.keyboard.press('Tab');await expect(keep).toBeFocused();await page.keyboard.press('Tab');await expect(discard).toBeFocused();await page.keyboard.press('Tab');await expect(stay).toBeFocused();
 const audit=await new AxeBuilder({page}).include('dialog[role="alertdialog"]').withTags(['wcag2a','wcag2aa']).analyze();expect(audit.violations).toEqual([]);await page.screenshot({path:test.info().outputPath('draft-close-mobile.png')});
 await page.keyboard.press('Escape');await expect(choice).not.toBeVisible();await expect(close).toBeFocused();expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});
