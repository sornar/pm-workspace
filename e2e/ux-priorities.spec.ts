import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 await page.getByRole('button',{name:'English',exact:true}).click();
});

test('task draft survives reload and dismiss requires a decision',async({page})=>{
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 const editor=page.getByRole('dialog');
 await editor.locator('input[maxlength="180"]').fill('Protected draft');
 await page.keyboard.press('Escape');
 await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();
 await editor.getByRole('button',{name:'Keep editing'}).click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('Protected draft');
 page.once('dialog',d=>d.accept());await page.reload();
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('Protected draft');
 await editor.getByRole('button',{name:'Close dialog'}).click();
 await editor.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(editor).not.toBeVisible();
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('');
});

test('dashboard queues, visible filters, owners and navigation work on desktop and mobile',async({page},testInfo)=>{
 await page.screenshot({path:testInfo.outputPath('ux-priorities-desktop.png')});
 const metric=page.locator('a.metric-card[href="/tasks?queue=overdue"]');
 const expected=Number(await metric.locator('strong').innerText());await metric.click();
 await expect(page.locator('.result-count')).toContainText(String(expected));
 await expect(page.getByLabel('Active filters')).toBeVisible();
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await page.locator('.advanced-filters select').first().selectOption('HIGH');
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await expect(page.getByLabel('Active filters')).toContainText('High');
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await page.getByRole('button',{name:'Board view',exact:true}).click();
 await expect(page.locator('.board-owner').first()).toBeVisible();
 await expect(page.locator('.board-owner > span:last-child').first()).not.toBeEmpty();
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Open menu',exact:true}).click();
 const menu=page.getByRole('dialog',{name:'Main menu'});
 await expect(menu.getByRole('group',{name:'Management',exact:true})).toBeVisible();
 await menu.getByText('Getting started',{exact:true}).click();
 await expect(menu.getByText(/Start with follow-up work/)).toBeVisible();
 await menu.getByRole('link',{name:'Reviews',exact:true}).last().scrollIntoViewIfNeeded();
 await page.screenshot({path:testInfo.outputPath('ux-priorities-mobile.png')});
});

test('task detail exposes the existing next action before secondary detail sections',async({page},testInfo)=>{
 await page.goto('/tasks');
 await page.locator('.task-title').first().click();
 const dialog=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(dialog).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('task-detail-before-next-action.png')});
 const nextAction=dialog.getByTestId('task-next-action');
 await expect(nextAction).toBeVisible();
 await nextAction.click();
 await expect(dialog.locator('#task-next-action-controls')).toBeInViewport();
});


async function recThreeDraftKey(page:import('@playwright/test').Page){
 return page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return 'pm-owned-draft:v2:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id)+':task:'+encodeURIComponent('new:');});
}
for(const locale of ['th','en'] as const)for(const viewport of ['desktop','mobile'] as const){
 test('REC-THREE-01 numeric task draft survives reload '+locale+' '+viewport,async({page})=>{
  let posts=0;await page.route('**/api/commands',async route=>{posts++;await route.abort();});
  if(locale==='th')await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
  if(viewport==='mobile')await page.setViewportSize({width:390,height:844});
  const create=locale==='th'?'สร้างงาน':'Create task',dialogName=locale==='th'?'สร้างงานใหม่':'Create a task';
  const key=await recThreeDraftKey(page),title='REC-THREE-01 numeric '+locale+' '+viewport;
  await page.getByRole('button',{name:create,exact:true}).first().click();
  let editor=page.getByRole('dialog',{name:dialogName});await editor.locator('input[maxlength="180"]').fill(title);await editor.getByLabel('Estimate hours').fill('8');
  await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.estimatedHours,key)).toBe(8);
  page.on('dialog',prompt=>prompt.accept());await page.reload();
  await page.getByRole('button',{name:create,exact:true}).first().click();editor=page.getByRole('dialog',{name:dialogName});
  await expect(editor.locator('input[maxlength="180"]')).toHaveValue(title);await expect(editor.getByLabel('Estimate hours')).toHaveValue('8');
  expect(posts).toBe(0);
 });
}
test('REC-THREE-01 null estimate remains a restorable new-task draft',async({page})=>{
 let posts=0;await page.route('**/api/commands',async route=>{posts++;await route.abort();});
 const key=await recThreeDraftKey(page),title='REC-THREE-01 null control';
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();let editor=page.getByRole('dialog',{name:'Create a task'});await editor.locator('input[maxlength="180"]').fill(title);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.title,key)).toBe(title);
 expect(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.estimatedHours,key)).toBeNull();
 page.on('dialog',prompt=>prompt.accept());await page.reload();await page.getByRole('button',{name:'Create task',exact:true}).first().click();editor=page.getByRole('dialog',{name:'Create a task'});
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue(title);await expect(editor.getByLabel('Estimate hours')).toHaveValue('');expect(posts).toBe(0);
});
test('REC-THREE-01 numeric draft from a stale version requires review',async({page})=>{
 let posts=0;await page.route('**/api/commands',async route=>{posts++;await route.abort();});
 const key=await recThreeDraftKey(page),title='REC-THREE-01 stale control';
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();let editor=page.getByRole('dialog',{name:'Create a task'});await editor.locator('input[maxlength="180"]').fill(title);await editor.getByLabel('Estimate hours').fill('8');
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.estimatedHours,key)).toBe(8);
 page.on('dialog',prompt=>prompt.accept());await page.reload();
 await page.evaluate(k=>{const saved=JSON.parse(sessionStorage.getItem(k)||'null');saved.payload.version=99;sessionStorage.setItem(k,JSON.stringify(saved));},key);
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();editor=page.getByRole('dialog',{name:'Create a task'});
 await expect(editor.getByText('A saved draft belongs to an earlier task version. The task has changed. Review the draft before using it.',{exact:true})).toBeVisible();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('');expect(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.title,key)).toBe(title);expect(posts).toBe(0);
});
test('REC-THREE-01 finite invalid estimate is restored but remains invalid for submission',async({page})=>{
 let posts=0;await page.route('**/api/commands',async route=>{posts++;await route.abort();});
 const key=await recThreeDraftKey(page),title='REC-THREE-01 invalid estimate';
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();let editor=page.getByRole('dialog',{name:'Create a task'});await editor.locator('input[maxlength="180"]').fill(title);await editor.getByLabel('Estimate hours').fill('-1');
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)||'null')?.payload?.fields?.estimatedHours,key)).toBe(-1);
 page.on('dialog',prompt=>prompt.accept());await page.reload();await page.getByRole('button',{name:'Create task',exact:true}).first().click();editor=page.getByRole('dialog',{name:'Create a task'});
 const estimate=editor.getByLabel('Estimate hours');await expect(editor.locator('input[maxlength="180"]')).toHaveValue(title);await expect(estimate).toHaveValue('-1');
 expect(await estimate.evaluate((input:HTMLInputElement)=>input.validity.rangeUnderflow)).toBe(true);
 await editor.getByRole('button',{name:'Create task',exact:true}).click();expect(posts).toBe(0);
});
