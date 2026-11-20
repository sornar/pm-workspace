import {test,expect} from '@playwright/test';

test('changing language keeps a pending demo sign-in valid',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 let release!:()=>void,seen!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const requested=new Promise<void>(resolve=>{seen=resolve;});
 let configRequests=0;
 page.on('request',request=>{
  if(new URL(request.url()).pathname==='/api/auth/config')configRequests++;
 });
 await page.route('**/api/auth/demo',async route=>{seen();await gate;await route.continue();});
 await page.goto('/tasks');
 const signIn=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/demo'&&response.request().method()==='POST');
 try{
  await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await requested;
  const initialConfigRequests=configRequests;
  expect(initialConfigRequests).toBeGreaterThan(0);
  await page.getByRole('button',{name:'English',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Sign in to your workspace',exact:true})).toBeVisible();
  expect((await page.request.get('/api/data')).status()).toBe(401);
  expect(configRequests).toBe(initialConfigRequests);
 }finally{release();}
 expect((await signIn).status()).toBe(200);
 await expect(page.getByRole('button',{name:'Gantt Chart view',exact:true})).toBeVisible();
 await expect(await page.request.get('/api/data')).toBeOK();
});

test('English controls across routes, task forms and Gantt preserve user text and Thai can be restored',async({page})=>{
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('heading',{name:'งานทั้งหมดของทีม',exact:true})).toBeVisible();await page.getByRole('button',{name:'English',exact:true}).click();
 const body=await(await page.request.get('/api/data')).json();const content=new Set<string>([...body.data.tasks.map((x:{title:string})=>x.title),...body.data.projects.map((x:{title:string})=>x.title),...body.data.members.map((x:{name:string})=>x.name)]);
 for(const route of ['/','/mine','/tasks','/projects','/reviews','/settings','/governance']){
  await page.goto(route);await expect(page.getByRole('button',{name:'English',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.locator('.page-heading h1')).toBeVisible();
  for(const button of await page.getByRole('button').all()){
   const value=(await button.innerText()).trim(),containsUserContent=[...content].some(text=>value.includes(text));if(!containsUserContent)expect(value,`${route}: untranslated button`).not.toMatch(/[ก-๙]/);
  }
 }
 await page.goto('/tasks');await page.getByRole('button',{name:'Create task',exact:true}).click();const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();const labels=await dialog.locator('.form-field > span').allTextContents();expect(labels.join(' ')).not.toMatch(/[ก-๙]/);
 const title='งานทดสอบภาษาไทย '+Date.now();await dialog.locator('input[maxlength="180"]').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'Create task',exact:true}).click();await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();await page.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await expect(page.getByRole('button',{name:title,exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'งานทั้งหมดของทีม',exact:true})).toBeVisible();await page.getByRole('button',{name:'English',exact:true}).click();await page.getByRole('button',{name:/Gantt Chart/}).click();await expect(page.getByRole('region',{name:'Gantt Chart',exact:true})).toBeVisible();
 await expect(page.locator('.gantt-tick').first()).not.toContainText('ก.ย.');await expect(page.locator('.gantt-legend')).not.toContainText('วันนี้');
});

test('Smart KPI follows the shell language without changing KPI data',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('html')).toHaveAttribute('lang','th');
 await expect(frame.getByRole('heading',{name:'ติดตาม KPI ทีม',exact:true})).toBeVisible();
 await expect(frame.locator('#addKpiBtn')).toHaveText('เพิ่ม KPI');
 await expect(frame.getByRole('heading',{name:'สรุปแดชบอร์ด',exact:true})).toBeVisible();
 await expect(frame.locator('#searchInput')).toHaveAttribute('placeholder','ค้นหาชื่อ KPI ผู้รับผิดชอบ ทีม หรือกลุ่มงาน...');
 await expect(frame.locator('.density-toggle')).toHaveAttribute('aria-label','ความหนาแน่นของแถว');
 await frame.locator('#addKpiBtn').click();
 await frame.locator('#kpiForm').evaluate(form=>{(form as HTMLFormElement).noValidate=true;});
 await frame.locator('#kpiForm button[type="submit"]').click();
 await expect(frame.locator('#formFeedback')).toHaveText('กรอกข้อมูลที่จำเป็นซึ่งมีเครื่องหมายดอกจันให้ครบก่อนบันทึก');
 await frame.locator('#closeModalBtn').click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(frame.locator('html')).toHaveAttribute('lang','en');
 await expect(frame.getByRole('heading',{name:'Team KPI Tracking',exact:true})).toBeVisible();
 await expect(frame.locator('#addKpiBtn')).toHaveText('Add KPI');
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(frame.locator('html')).toHaveAttribute('lang','th');
 await expect(frame.getByRole('heading',{name:'ติดตาม KPI ทีม',exact:true})).toBeVisible();
});

test('KPI locale updates an open form and validation without rewriting the draft',async({page},testInfo)=>{
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#addKpiBtn')).toHaveText('Add KPI');
 const before=(await page.request.get('/api/kpi/records')).json();let writes=0;
 page.on('request',request=>{if(request.method()!=='GET'&&/\/api\/(kpi\/commands|commands)$/.test(new URL(request.url()).pathname))writes++;});
 await frame.locator('#addKpiBtn').click();
 await frame.locator('#kpiName').fill('All Teams');
 await frame.locator('#kpiOwner').fill('เจ้าของข้อมูลเดิม');
 await frame.locator('#kpiForm').evaluate(form=>{(form as HTMLFormElement).noValidate=true;});
 await frame.locator('#kpiForm button[type="submit"]').click();
 await expect(frame.locator('#formFeedback')).toContainText('Fill in all required fields');
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(frame.locator('#modalTitle')).toHaveText('เพิ่ม KPI ใหม่');
 await expect(frame.locator('label[for="kpiName"]')).toHaveText('ชื่อ KPI *');
 await expect(frame.locator('#closeModalBtn')).toHaveAttribute('aria-label','ปิดฟอร์ม KPI');
 await expect(frame.locator('#formFeedback')).toHaveText('กรอกข้อมูลที่จำเป็นซึ่งมีเครื่องหมายดอกจันให้ครบก่อนบันทึก');
 await expect(frame.locator('#kpiName')).toHaveValue('All Teams');
 await expect(frame.locator('#kpiOwner')).toHaveValue('เจ้าของข้อมูลเดิม');
 await page.screenshot({path:testInfo.outputPath('kpi-form-th.png'),fullPage:true});
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(frame.locator('#modalTitle')).toHaveText('Add New KPI');
 await expect(frame.locator('#formFeedback')).toContainText('Fill in all required fields');
 await expect(frame.locator('label[for="kpiName"]')).toHaveText('KPI Name *');
 await frame.locator('#closeModalBtn').click();
 expect(await (await page.request.get('/api/kpi/records')).json()).toEqual(await before);
 expect(writes).toBe(0);
});

test('delayed KPI bridge receives the latest shell locale when it becomes ready',async({page})=>{
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 let release!:()=>void,seen!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});const requested=new Promise<void>(resolve=>{seen=resolve;});
 await page.route('**/api/kpi-app/pm-bridge.js',async route=>{seen();await gate;await route.continue();});
 await page.goto('/kpi',{waitUntil:'domcontentloaded'});await requested;
 try{
  await page.getByRole('button',{name:'English',exact:true}).click();
  await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
  await page.getByRole('button',{name:'English',exact:true}).click();release();
  const frame=page.frameLocator('iframe[title="Smart KPI"]');
  await expect(frame.locator('html')).toHaveAttribute('lang','en');
  await expect(frame.locator('#addKpiBtn')).toHaveText('Add KPI');
 }finally{release();}
});
