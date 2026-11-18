import {test,expect} from '@playwright/test';

test('late aggregate import context cannot replace a newer route refresh',async({page})=>{
 await page.goto('/tasks');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const teamCount=page.locator('.team-count');
 const initial=await teamCount.textContent();

 let release!:()=>void,seen!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const requested=new Promise<void>(resolve=>{seen=resolve;});
 let requestCount=0;
 await page.route('**/api/data',async route=>{
  requestCount++;
  const response=await route.fetch();
  if(requestCount===1){
   seen();
   await gate;
   await route.fulfill({response});
   return;
  }
  const body=await response.json();
  body.data.members=[...body.data.members,{...body.data.members[0],id:'fresh-member',name:'Fresh Member',active:true}];
  await route.fulfill({status:response.status(),headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 });

 await page.getByRole('button',{name:/^Import( \/ resume)?$/}).first().click();
 await page.getByRole('dialog',{name:'Import data'}).locator('input[type=file]').setInputFiles({
  name:'race.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nRace import,MASTER_DATA,BAU,8')
 });
 await requested;

 await page.locator('a[href="/mine"]').evaluate((link:HTMLAnchorElement)=>link.click());
 await expect(page.getByRole('heading',{name:'My tasks',exact:true})).toBeVisible();
 await expect(teamCount).not.toHaveText(initial??'');
 const refreshed=await teamCount.textContent();

 release();
 await expect(teamCount).toHaveText(refreshed??'');
});

test('late import response after sign-out cannot restore the previous actor or persist their preview',async({page})=>{
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 let release!:()=>void,seen!:()=>void,finished!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});const requested=new Promise<void>(resolve=>{seen=resolve;});const fulfilled=new Promise<void>(resolve=>{finished=resolve;});
 await page.route('**/api/data',async route=>{const response=await route.fetch();seen();await gate;try{await route.fulfill({response});}finally{finished();}});
 await page.getByRole('button',{name:/^Import( \/ resume)?$/}).first().click();
 await page.getByRole('dialog',{name:'Import data'}).locator('input[type=file]').setInputFiles({name:'signed-out.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nOld actor preview,MASTER_DATA,BAU,8')});
 await requested;
 try{
  // Exercise the real shell sign-out during an in-flight import context read.
  await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();
  await page.getByRole('button',{name:/Mali · Demo/}).click();
  await expect(page.locator('.sidebar-identity')).toContainText('Mali');
  const consumed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
  release();await fulfilled;await consumed;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.locator('.sidebar-identity')).toContainText('Mali');
  expect((await (await page.request.get('/api/bootstrap')).json()).session.actor.name).toContain('Mali');
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-import:')).length)).toBe(0);
 }finally{release();}
});

test('superseded import context is rejected before a stale preview is persisted',async({page})=>{
 await page.goto('/tasks');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByRole('heading',{name:'All team tasks',exact:true})).toBeVisible();
 let release!:()=>void,seen!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const requested=new Promise<void>(resolve=>{seen=resolve;});
 let first=true,commands=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')commands++;});
 await page.route('**/api/data',async route=>{
  const response=await route.fetch();
  if(first){first=false;seen();await gate;}
  await route.fulfill({response});
 });
 const file={name:'stale-preview.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nStale preview,MASTER_DATA,BAU,8')};
 await page.getByRole('button',{name:/^Import( \/ resume)?$/}).first().click();
 const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles(file);
 await requested;
 try{
  const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-context'&&response.ok());
  // Simulate a concurrent workspace refresh while a file's context read is in flight.
  await page.getByRole('button',{name:'Refresh',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await refreshed;
  release();
  await expect(dialog.getByRole('alert')).toContainText('Access or data changed while preparing the file. Select it again.');
  await expect(dialog.locator('.transfer-preview')).toHaveCount(0);
  expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-import:')).length)).toBe(0);
  await dialog.locator('input[type=file]').setInputFiles([]);
  await dialog.locator('input[type=file]').setInputFiles(file);
  await expect(dialog.locator('.transfer-preview')).toContainText('Stale preview');
  await expect(dialog.getByRole('status')).toContainText('Ready: 1');
  expect(commands).toBe(0);
 }finally{release();}
});
