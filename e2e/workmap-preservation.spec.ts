import {test,expect} from './local-team-fixture';

test('Work Map presentation survives opening a task and its scoped refresh',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'3D workspace',exact:true}).click();
 const map=page.getByRole('region',{name:'Work overview map',exact:true});
 await expect(map).toBeVisible();
 await map.getByLabel('Map status').selectOption('');
 await map.getByRole('button',{name:'2D list',exact:true}).click();
 const task=map.locator('.workmap-task').first();await expect(task).toBeVisible();
 const title=await task.locator('strong').innerText();
 await task.click();
 const dialog=page.getByRole('dialog',{name:'Task details',exact:true});await expect(dialog).toContainText(title);
 await expect(map).toBeAttached();
 await expect(map.getByLabel('Map status')).toHaveValue('');
 await expect(map.getByRole('button',{name:'2D list',exact:true})).toHaveAttribute('aria-pressed','true');
});


test('Work Map hides old data during a held overview read and restores same-scope controls',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'3D workspace',exact:true}).click();const map=page.getByRole('region',{name:'Work overview map',exact:true});await expect(map).toBeVisible();
 await map.getByLabel('Map status').selectOption('');await map.getByRole('button',{name:'2D list',exact:true}).click();
 let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});
 try{
  await page.route('**/api/overview?*',async route=>{arrived();await gate;await route.continue();});
  const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/overview'&&r.status()===200);await page.getByRole('button',{name:'Refresh',exact:true}).click();await started;
  await expect(map).toHaveCount(0);release();await fresh;await expect(map).toBeVisible();await expect(map.getByLabel('Map status')).toHaveValue('');await expect(map.getByRole('button',{name:'2D list',exact:true})).toHaveAttribute('aria-pressed','true');
 }finally{release();}
});

test('Work Map discards saved controls after its authorization scope changes',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'3D workspace',exact:true}).click();const map=page.getByRole('region',{name:'Work overview map',exact:true});await expect(map).toBeVisible();
 await map.getByLabel('Map status').selectOption('');await map.getByRole('button',{name:'2D list',exact:true}).click();
 await page.route('**/api/bootstrap',async route=>{const response=await route.fetch();const body=await response.json();if(!body.actorScope.capabilities.length)throw Error('Synthetic scope requires a capability');body.actorScope.capabilities=body.actorScope.capabilities.slice(1);await route.fulfill({response,json:body});});
 const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/overview'&&r.status()===200);await page.getByRole('button',{name:'Refresh',exact:true}).click();await fresh;await expect(map).toBeVisible();
 await expect(map.getByLabel('Map status')).toHaveValue('IN_PROGRESS');
});
