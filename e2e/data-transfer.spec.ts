import {test,expect,type Page} from '@playwright/test';

import {readFile} from 'node:fs/promises';
import type {Task,TaskUpdate} from '../src/domain/model';

for(const language of ['en','th'] as const)for(const mobile of [false,true]){
 test(`G3 UTF8 direct error/retry ${language} ${mobile?'mobile':'desktop'}`,async({page})=>{
  await login(page);
  if(language==='th')await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
  await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});
  await page.goto('/tasks');
  if(mobile)await page.getByRole('button',{name:language==='th'?'มุมมองและรับส่งไฟล์':'Views and transfer',exact:true}).click();
  const snapshot=await data(page),draftKey=`pm-import:${snapshot.session.workspaceId??snapshot.session.mode}:${snapshot.session.actor.id}:projects`;
  const draft=JSON.stringify({kind:'projects',rows:[],createdAt:'2026-01-01T00:00:00.000Z'});
  await page.evaluate(({key,value})=>localStorage.setItem(key,value),{key:draftKey,value:draft});
  const writes:string[]=[];page.on('request',request=>{if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());});
  await page.getByRole('button',{name:language==='th'?'นำเข้า':'Import',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:language==='th'?'นำเข้าข้อมูล':'Import data'}),input=dialog.locator('input[type=file]');
  const canary='PRIVATE_G3_FILE_CANARY';
  const badFiles=[Buffer.concat([Buffer.from('title\n'+canary),Buffer.from([0xc3,0x28])]),Buffer.from('title\na\0b'),Buffer.from([0xff,0xfe,0x61,0]),Buffer.from([0x50,0x4b,3,4])];
  for(const [i,buffer] of badFiles.entries()){
   await input.setInputFiles({name:`invalid-${i}.csv`,mimeType:'text/csv',buffer});
   const alert=dialog.getByRole('alert');await expect(alert).toBeVisible();await expect(alert).toContainText(/UTF-8|control/i);
   await expect(alert).not.toContainText(canary);await expect(alert).toContainText(/[ก-๙]/);await expect(input).toBeEnabled();
   await alert.scrollIntoViewIfNeeded();await expect(alert).toBeInViewport();expect(await alert.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   if(i===0&&language==='th'&&mobile)await page.screenshot({path:'.data/g3-direct-th-mobile-error.png'});
   await expect(dialog.locator('.transfer-preview')).toHaveCount(0);
   expect(await page.evaluate(key=>localStorage.getItem(key),draftKey)).toBe(draft);expect(writes).toEqual([]);
  }
  await input.focus();await expect(input).toBeFocused();
  const chooserEvent=page.waitForEvent('filechooser');await input.press('Enter');const chooser=await chooserEvent;
  const title=`G3 ทดสอบ ${language} ${mobile?'mobile':'desktop'}`;
  await chooser.setFiles({name:'valid.CSV',mimeType:'application/vnd.ms-excel',buffer:Buffer.from('\uFEFFtitle,workstream,description,workType,estimatedHours\r\n'+title+',MASTER_DATA,"ไทย, บรรทัดหนึ่ง\nบรรทัดสอง �",BAU,8')});
  await expect(dialog.getByRole('status')).toContainText(language==='th'?'พร้อม: 1':'Ready: 1');
  await expect(dialog.locator('.transfer-preview details')).toHaveCount(1);await expect(dialog).toContainText(title);
  await expect(dialog.getByRole('alert')).toHaveCount(0);expect(writes).toEqual([]);
  expect(await page.evaluate(key=>localStorage.getItem(key),draftKey)).toBe(draft);
  await expect(dialog.getByRole('button',{name:language==='th'?'นำเข้าแถวที่ใช้ได้ / ลองอีกครั้ง':'Import valid rows / retry',exact:true})).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.reload();
  if(mobile)await page.getByRole('button',{name:language==='th'?'มุมมองและรับส่งไฟล์':'Views and transfer',exact:true}).click();
  await page.getByRole('button',{name:language==='th'?'นำเข้า / ดำเนินการต่อ':'Import / resume',exact:true}).first().click();
  await expect(dialog.locator('.transfer-preview details')).toHaveCount(1);await expect(dialog).toContainText(title);expect(writes).toEqual([]);
 });
}

async function login(page:Page){await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();}
async function data(page:Page){return (await page.request.get('/api/data')).json();}
async function upload(page:Page,csv:string){await page.getByRole('button',{name:/^Import( \/ resume)?$/}).first().click();await page.getByRole('dialog',{name:'Import data'}).locator('input[type=file]').setInputFiles({name:'import.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});}


test('task preview supports partial success, persists results and exports only filtered rows',async({page})=>{
 await login(page);await page.goto('/tasks');const name='CSV task '+Date.now();
 await upload(page,`title,workstream,description,workType,estimatedHours\n${name},MASTER_DATA,"Thai ทดสอบ, multi\nline",BAU,8\nInvalid,missing,invalid,BAU,8`);
 const dialog=page.getByRole('dialog',{name:'Import data'});await expect(dialog).toContainText('Ready: 1');await expect(dialog).toContainText('Errors: 1');expect((await data(page)).data.tasks.some((t:Task)=>t.title===name)).toBe(false);
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');
 await page.reload();await page.getByRole('button',{name:'Import / resume'}).click();await expect(dialog).toContainText('Saved: 1');expect((await data(page)).data.tasks.filter((t:Task)=>t.title===name)).toHaveLength(1);
 await dialog.getByRole('button',{name:'Close dialog'}).click();await page.getByRole('textbox',{name:'Search tasks',exact:true}).fill(name);
 await page.locator('#format-tasks').selectOption('csv');const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export',exact:true}).click();const exported=await download;const text=await readFile((await exported.path())!,'utf8');expect(text).toContain(name);expect(text).toContain('workType');expect(text).toContain('estimatedHours');expect(text).not.toContain('Invalid');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();await page.screenshot({path:'.data/import-export-mobile.png'});
});

test('CSV project template, import and export remain usable without XLSX',async({page})=>{
 await login(page);await page.goto('/projects');const {session}=await data(page),name='CSV project '+Date.now();
 await page.getByRole('button',{name:'Import',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Import data'});
 const template=page.waitForEvent('download');await dialog.getByRole('button',{name:'Download CSV template'}).click();const templateFile=await template;
 expect(templateFile.suggestedFilename()).toBe('projects-template.csv');
 expect(await readFile((await templateFile.path())!,'utf8')).toContain('ownerId');
 await expect(dialog.locator('input[type=file]')).toHaveAttribute('accept','.csv');
 await dialog.locator('input[type=file]').setInputFiles({name:'projects.csv',mimeType:'text/csv',buffer:Buffer.from('title,ownerId,description\n'+name+','+session.actor.id+',รายละเอียด')});
 await expect(dialog).toContainText('Ready: 1');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');await dialog.getByRole('button',{name:'Close dialog'}).click();
 const dl=page.waitForEvent('download');await page.getByRole('button',{name:'Export',exact:true}).click();const downloaded=await dl;
 expect(downloaded.suggestedFilename()).toBe('projects.csv');expect(await readFile((await downloaded.path())!,'utf8')).toContain(name);
});

test('lost import response resumes the same request after reload without duplicate creation',async({page})=>{
 await login(page);await page.goto('/tasks');const name='Recovered import '+Date.now();await upload(page,`title,workstream,workType,estimatedHours\n${name},MASTER_DATA,BAU,8`);let drop=true;const ids:string[]=[];let markDropped!:()=>void;const dropped=new Promise<void>(resolve=>{markDropped=resolve;});
 await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);if(drop){drop=false;await route.fetch();await route.abort('failed');markDropped();}else await route.continue();});
 let dialog=page.getByRole('dialog',{name:'Import data'});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await dropped;await expect(dialog).toContainText('Checking: 1');await expect(dialog.getByRole('button',{name:'Import valid rows / retry'})).toBeEnabled();await page.reload();await page.getByRole('button',{name:'Import / resume'}).click();dialog=page.getByRole('dialog',{name:'Import data'});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');expect(new Set(ids).size).toBe(1);expect((await data(page)).data.tasks.filter((t:Task)=>t.title===name)).toHaveLength(1);
});

test('settings imports create workstreams and members; governance and review updates use normal commands',async({page})=>{
 await login(page);await page.goto('/settings');const suffix=Date.now();await page.locator('#workspace-workstreams').getByRole('button',{name:'Import',exact:true}).click();let dialog=page.getByRole('dialog',{name:'Import data'});await dialog.locator('input[type=file]').setInputFiles({name:'workstreams.csv',mimeType:'text/csv',buffer:Buffer.from(`teamId,name,description\nDATA_REPORT,Import stream ${suffix},Description`)});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');await dialog.getByRole('button',{name:'Close dialog'}).click();
 await page.getByRole('button',{name:'Import',exact:true}).click();dialog=page.getByRole('dialog',{name:'Import data'});await dialog.locator('input[type=file]').setInputFiles({name:'members.csv',mimeType:'text/csv',buffer:Buffer.from(`name,email,role\nImported member,import-${suffix}@example.com,MEMBER`)});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');await dialog.getByRole('button',{name:'Close dialog'}).click();
 const snapshot=await data(page);await page.goto('/governance');await upload(page,`kind,projectId,title,ownerId,description,mitigation,likelihood,impact,status\nRISK,${snapshot.data.projects[0].id},Imported risk,${snapshot.session.actor.id},Risk description,Mitigate,3,4,OPEN`);dialog=page.getByRole('dialog',{name:'Import data'});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');await dialog.getByRole('button',{name:'Close dialog'}).click();
 await page.goto('/reviews');await upload(page,`id,kind,message\n${snapshot.data.tasks[0].id},FOLLOW_UP,Imported follow up`);dialog=page.getByRole('dialog',{name:'Import data'});await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');expect((await data(page)).data.updates.some((u:TaskUpdate)=>u.message==='Imported follow up')).toBe(true);
});

test('activity export follows filters and fetches beyond the displayed page',async({page})=>{
 await login(page);const offsets:number[]=[];await page.route('**/api/activity?*',async route=>{const url=new URL(route.request().url()),offset=Number(url.searchParams.get('offset')),limit=Number(url.searchParams.get('limit'));if(limit===100)offsets.push(offset);const items=Array.from({length:Math.min(limit,125-offset)},(_,i)=>({id:'evt'+(offset+i),actorId:'pm',action:'TEST',entityId:'task',detail:'Export fixture',createdAt:new Date().toISOString()}));await route.fulfill({json:{items,total:125,actors:['pm'],actions:['TEST']}});});
 await page.goto('/activity');await page.locator('#format-activity').selectOption('csv');const dl=page.waitForEvent('download');await page.getByRole('button',{name:'Export',exact:true}).click();const content=await readFile((await (await dl).path())!,'utf8');expect(content).toContain('evt124');expect(offsets).toEqual([0,100]);expect(await page.getByRole('button',{name:'Import',exact:true}).count()).toBe(0);
});

test('KPI CSV import keeps preview/recovery and CSV-only export/template',async({page})=>{
 await login(page);await page.goto('/kpi');const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 await expect(frame.locator('#importFileInput')).toHaveAttribute('accept','.csv');
 await expect(frame.locator('#exportExcelBtn')).toHaveCount(0);
 const template=page.waitForEvent('download');await frame.locator('#templateCsvBtn').click();expect((await template).suggestedFilename()).toBe('kpi-template.csv');
 await frame.locator('#importFileInput').setInputFiles({name:'kpi.csv',mimeType:'text/csv',buffer:Buffer.from('KPI ID,KPI Name,Owner,Team,Target,Actual,Unit,Start Date,End Date\n,CSV KPI,PM,MASTER&ORDER ALLOCATION,100,10,%,2026-01-01,2026-12-31')});
 await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).toBeVisible();await frame.getByRole('button',{name:'Validate preview'}).click();await frame.getByRole('button',{name:'Import valid rows',exact:true}).click();await expect(frame.getByRole('dialog')).toContainText('created: 1');await frame.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
 const dl=page.waitForEvent('download');await frame.locator('#exportCsvBtn').click();expect((await dl).suggestedFilename()).toMatch(/\.csv$/);
 const many='KPI Name,Owner,Team,Target,Actual,Unit\n'+Array.from({length:201},(_,i)=>'Preview '+i+',PM,MASTER&ORDER ALLOCATION,100,0,%').join('\n');
 await frame.locator('#importFileInput').setInputFiles({name:'large-kpi.csv',mimeType:'text/csv',buffer:Buffer.from(many)});await expect(frame.getByRole('dialog',{name:'Preview KPI import'}).locator('tr')).toHaveCount(202);
});

test('member imports own edits, sees errors for another owner, and settings remains export-only',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Mali · Demo/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/mine');const snapshot=await data(page),own=snapshot.data.tasks.find((t:Task)=>t.ownerId===snapshot.session.actor.id&&t.status==='IN_PROGRESS'),other=snapshot.data.tasks.find((t:Task)=>t.ownerId!==snapshot.session.actor.id);
 await upload(page,`id,version,title\n${own.id},${own.version},Member imported edit\n${other.id},${other.version},Forbidden edit`);const dialog=page.getByRole('dialog',{name:'Import data'});await expect(dialog).toContainText('Ready: 1');await expect(dialog).toContainText('Errors: 1');await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();await expect(dialog).toContainText('Saved: 1');await dialog.getByRole('button',{name:'Close dialog'}).click();
 await page.goto('/settings');await expect(page.getByRole('button',{name:/^Import/})).toHaveCount(0);await expect(page.getByRole('button',{name:'Export',exact:true})).toHaveCount(2);
});

test('a change after preview fails the imported update instead of overwriting newer data',async({page})=>{
 await login(page);await page.goto('/tasks');const snapshot=await data(page),task=snapshot.data.tasks.find((t:Task)=>t.status==='IN_PROGRESS');await upload(page,`id,version,title\n${task.id},${task.version},Stale import`);
 const dialog=page.getByRole('dialog',{name:'Import data'});
 await expect(dialog.getByRole('status')).toContainText('Ready: 1');
 const response=await page.request.post('/api/commands',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':snapshot.session.csrf},data:{requestId:crypto.randomUUID(),command:{type:'UPDATE_TASK',id:task.id,version:task.version,patch:{title:'Concurrent change'}}}});expect(response.status()).toBe(200);
 const importedUpdate=page.waitForResponse(result=>new URL(result.url()).pathname==='/api/commands'&&result.request().method()==='POST');
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();
 expect((await importedUpdate).status()).toBe(409);
 await expect(dialog.getByRole('status')).toContainText('Errors: 1');
 expect((await data(page)).data.tasks.find((t:Task)=>t.id===task.id).title).toBe('Concurrent change');
});
