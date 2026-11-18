import {test,expect} from '@playwright/test';
import {isolate,setup,onlineAfterTimeout,controls} from '../tests/support/kpi-period-synthetic-fixture';

test('diagnostic: collapsing the parent editor discards an unsaved measurement without prompting',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{dialog,slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-unsaved');
 await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await dialog.getByRole('button',{name:'Input editor',exact:true}).click();await slot.getByRole('button',{name:'Edit measurement'}).click();
 await expect(slot.getByLabel('Source key')).toHaveValue('');expect(await page.evaluate(()=>(window as unknown as {syntheticConfirms:number}).syntheticConfirms)).toBe(0);expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('diagnostic: a same-owner background refresh discards an unsaved measurement',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-unsaved');await onlineAfterTimeout(page);
 await expect(slot.getByRole('button',{name:'Edit measurement'})).toBeVisible();await slot.getByRole('button',{name:'Edit measurement'}).click();await expect(slot.getByLabel('Source key')).toHaveValue('');expect(c.value.posts).toBe(0);expect(denied).toEqual([]);
});

test('diagnostic: an old editor can dispatch a synthetic POST while bootstrap revalidation is held',async({page,context})=>{
 const denied=await isolate(context),c=controls(),{slot}=await setup(page,c.value);await slot.getByLabel('Source key').fill('synthetic-source');await slot.getByLabel('Value',{exact:true}).fill('5');await slot.getByLabel('Evidence reference').fill('synthetic-evidence');await slot.getByLabel('SHA-256 content hash').fill('a'.repeat(64));
 const save=slot.getByRole('button',{name:'Save measurement'});await expect(save).toBeEnabled();c.value.hold=true;
 try{await onlineAfterTimeout(page);await c.requested;await expect(slot).toBeVisible();await save.click();await expect.poll(()=>c.value.posts).toBe(1);expect(denied).toEqual([]);}finally{c.release();}
});
