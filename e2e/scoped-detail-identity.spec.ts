import {test,expect} from '@playwright/test';
import type {TaskDetailPage} from '../src/domain/task-detail-view';

// Local demo only: hold a scoped detail read to expose cross-task state ownership.
test('switching from a direct scoped detail to a list task does not reuse the previous scope or aggregate',async({page})=>{
 const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:3});
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/tasks');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 const first:TaskDetailPage=await (await page.request.get('/api/task-detail?taskId=demo_task_01')).json();
 const second:TaskDetailPage=await (await page.request.get('/api/task-detail?taskId=demo_task_03')).json();
 await page.route('**/api/task-detail?*',async route=>{
  const response=await route.fetch();const body:TaskDetailPage=await response.json();
  if(body.task?.id===first.task.id)body.updates=[...body.updates,{id:'first-task-only-note',taskId:first.task.id,authorId:first.task.ownerId,kind:'FOLLOW_UP',message:'First task scoped-only note',createdAt:new Date().toISOString()}];
  await route.fulfill({response,json:body});
 });
 await page.goto('/tasks?task='+first.task.id);
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer.locator('.note-item').getByText('First task scoped-only note',{exact:true})).toBeVisible();
 let aggregateReads=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/data')aggregateReads++;});
 let release!:()=>void,seen!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const requested=new Promise<void>(resolve=>{seen=resolve;});
 await page.route('**/api/bootstrap',async route=>{
  const response=await route.fetch();seen();await gate;
  await route.fulfill({response}).catch(()=>{}); // Superseded navigation may abort this read.
 });
 try{
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);await requested;release();
  await page.locator('.desktop-task-table').getByRole('button',{name:second.task.title,exact:true}).click();
  await expect(drawer.locator('.detail-title')).toHaveText(second.task.title);
  await expect(drawer.locator('.note-item').getByText('First task scoped-only note',{exact:true})).toHaveCount(0);
  expect(aggregateReads).toBe(0);
 }finally{release();}
});

test('fresh shared-data navigation does not reload the aggregate but explicit Refresh still does',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/activity');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('h1')).toHaveText('Activity log');
 let reads=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/data')reads++;});
 await page.getByTestId('desktop-sidebar').hover();
 await page.getByTestId('desktop-sidebar').getByRole('link',{name:'Governance',exact:true}).click();
 await expect(page).toHaveURL(/\/governance$/);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const refresh=page.locator('.page-actions').getByRole('button',{name:'Refresh',exact:true});
 await expect(refresh).toBeEnabled();
 expect(reads).toBe(0);
 const reloaded=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.ok());
 await refresh.click();await reloaded;
 await expect(refresh).toBeEnabled();expect(reads).toBe(1);
});

test('creating from the task table still opens the saved task drawer',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','th'));
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
 const editor=page.getByRole('dialog',{name:'สร้างงานใหม่',exact:true}),title='Saved table task '+Date.now();
 await editor.getByLabel('ชื่องาน *').fill(title);await editor.getByLabel('Work Type').selectOption('BAU');await editor.getByLabel('Estimate hours').fill('8');
 await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(editor).not.toBeVisible();
 const drawer=page.getByRole('dialog',{name:'รายละเอียดงาน',exact:true});
 await expect(drawer.locator('.detail-title')).toHaveText(title);
 await page.keyboard.press('Escape');await expect(drawer).toHaveCount(0);
});
