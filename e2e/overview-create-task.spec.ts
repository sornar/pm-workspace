import {expect,test} from '@playwright/test';

test('Overview shows form loading and opens the confirmed task directly',async({page})=>{
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const create=page.getByRole('button',{name:'Create task',exact:true});
 await expect(create).toBeEnabled();

 let release!:()=>void;
 const ready=new Promise<void>(resolve=>{release=resolve;});
 let formReads=0;
 await page.route('**/api/data',async route=>{
  formReads++;
  await ready;
  await route.continue();
 });
 try{
  await create.click();
  await expect(create).toBeDisabled();
  await expect(create).toHaveAttribute('aria-busy','true');
  await expect(create).toHaveText('Opening task form…');
  await expect(create).toBeFocused();
  await page.keyboard.press('Space');
 }finally{release();}

 const editor=page.getByRole('dialog');
 const title=editor.locator('input[maxlength="180"]');
 await expect(title).toBeFocused();
 await page.keyboard.press('Escape');
 await expect(editor).not.toBeVisible();
 await expect(create).toBeFocused();
 expect(formReads).toBe(1);

 await create.click();
 await expect(title).toBeFocused();
 const taskTitle='Overview direct task '+Date.now();
 await title.fill(taskTitle);
 await editor.getByLabel('Estimate hours').fill('2');
 await editor.getByRole('button',{name:'Create task',exact:true}).click();
 await expect(editor).not.toBeVisible();
 expect(formReads).toBe(2);

 const status=page.getByText('Saved',{exact:true});
 await expect(status).toHaveAttribute('role','status');
 await page.getByRole('link',{name:'Open created task',exact:true}).click();
 await expect(page.getByRole('dialog').getByRole('heading',{name:taskTitle,exact:true})).toBeVisible();
 await expect(page).toHaveURL(/\/\?task=[^&]+$/);
});

test('Overview can retry a form read superseded by a refresh',async({page})=>{
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const create=page.getByRole('button',{name:'Create task',exact:true});
 await expect(create).toBeEnabled();

 let release!:()=>void;
 const ready=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/data',async route=>{
  await ready;
  await route.continue();
 },{times:1});
 try{
  await create.click();
  await expect(create).toHaveAttribute('aria-busy','true');
  const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/overview'&&response.ok());
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await refreshed;
 }finally{release();}

 const formIssue=page.getByRole('alert').filter({hasText:'Could not open the task form. Try again.'});
 await expect(formIssue).toBeVisible();
 await expect(page.getByRole('dialog')).toHaveCount(0);
 await create.click();
 await expect(page.getByRole('dialog').locator('input[maxlength="180"]')).toBeFocused();
 await expect(formIssue).toHaveCount(0);
});
