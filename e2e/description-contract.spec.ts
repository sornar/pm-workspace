import {test,expect} from '@playwright/test';

test('task and project descriptions save at 4000, stop typing beyond the limit, and reject oversized API commands',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const description='ก'.repeat(4000);
 for(const entity of ['task','project']){
  if(entity==='project')await page.goto('/projects');
  const title=`Description boundary ${entity} ${Date.now()}`;
  await page.getByRole('button',{name:entity==='task'?'Create task':'Create project',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:entity==='task'?'Create a task':'Create a project',exact:true});const field=dialog.locator('textarea');
  await dialog.locator('input[maxlength="180"]').fill(title);
  if(entity==='task'){await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');}
  await expect(field).toHaveAttribute('maxlength','4000');
  await field.fill(description);await field.press('End');await field.pressSequentially('x');
  await expect(field).toHaveValue(description);
  await expect(dialog.getByText('4,000 / 4,000 characters',{exact:true})).toBeVisible();
  await page.screenshot({path:`.data/description-${entity}-boundary.png`});
  await dialog.getByRole('button',{name:entity==='task'?'Create task':'Save project',exact:true}).click();
  await expect(dialog).not.toBeVisible();await page.reload();
  const workspace=await (await page.request.get('/api/data')).json();
  const row=workspace.data[entity==='task'?'tasks':'projects'].find((r:{title:string})=>r.title===title);
  expect(row.description).toBe(description);
  const response=await page.request.post('/api/commands',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':workspace.session.csrf},data:{requestId:crypto.randomUUID(),command:{type:entity==='task'?'UPDATE_TASK':'UPDATE_PROJECT',id:row.id,version:row.version,patch:{description:description+'x'}}}});
  expect(response.status()).toBe(400);
  const after=await (await page.request.get('/api/data')).json();
  expect(after.data[entity==='task'?'tasks':'projects'].find((r:{id:string})=>r.id===row.id).description).toBe(description);
 }
});
