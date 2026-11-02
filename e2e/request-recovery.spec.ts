import {test,expect} from '@playwright/test';
test('JOURNAL-A-01 retries an unsent request when an earlier marker remains',async({page})=>{
 test.setTimeout(120000);
 await page.addInitScript(()=>{
  const win=window as unknown as {failNextSidecar:boolean};win.failNextSidecar=false;
  const set=Storage.prototype.setItem;
  Storage.prototype.setItem=function(key,value){if(win.failNextSidecar&&key.startsWith('pm-journal-sidecar:v2:')){win.failNextSidecar=false;throw Error('Synthetic sidecar write failure');}return set.call(this,key,value);};
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const ids:string[]=[];await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json(),key='pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);
  localStorage.setItem('pm-journal-sidecar:v2:'+encodeURIComponent(key),JSON.stringify({version:2,state:'shape-acknowledged',requestId:'earlier-request-001'}));
  (window as unknown as {failNextSidecar:boolean}).failNextSidecar=true;});
 const title=`JOURNAL-A-01 unsent ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const second=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await second.getByLabel('ชื่องาน *').fill(title);await second.getByLabel('Work Type').selectOption('BAU');await second.getByLabel('Estimate hours').fill('8');await second.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();expect(ids).toHaveLength(0);
 await second.getByRole('button',{name:'ยกเลิก',exact:true}).click();await second.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(ids).toHaveLength(1);expect(ids[0]).not.toBe('earlier-request-001');const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});
test('JOURNAL-A-01 restores the original Workspace request after removal and a persistent read failure',async({page})=>{
 test.setTimeout(120000);
 await page.addInitScript(()=>{
  const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let armed=false;
  Storage.prototype.removeItem=function(key){const result=remove.call(this,key);if(key.startsWith('pm-request:v1:')&&sessionStorage.getItem('journal-a-workspace-fault')!=='yes'){sessionStorage.setItem('journal-a-workspace-fault','yes');armed=true;}return result;};
  Storage.prototype.getItem=function(key){if(armed&&(key.startsWith('pm-request:v1:')||key.startsWith('pm-journal-sidecar:v2:')))throw Error('Synthetic read failure after removal');return get.call(this,key);};
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const ids:string[]=[];await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 const title=`JOURNAL-A-01 reload ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();expect(ids).toHaveLength(1);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();await dialog.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
 await page.reload();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(ids).toHaveLength(2);expect(ids[1]).toBe(ids[0]);const {data}=await (await page.request.get('/api/data')).json();
 expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});
test('JOURNAL-A-01 does not replay an already accepted response after marker readback fails',async({page})=>{
 test.setTimeout(120000);
 await page.addInitScript(()=>{
  const win=window as unknown as {holdMarkerReads:boolean};win.holdMarkerReads=true;
  const get=Storage.prototype.getItem,set=Storage.prototype.setItem;let armed=false;
  Storage.prototype.setItem=function(key,value){set.call(this,key,value);if(key.startsWith('pm-journal-sidecar:v2:')){try{if(JSON.parse(value).state==='shape-acknowledged')armed=true;}catch{/* Ignore unrelated storage. */}}};
  Storage.prototype.getItem=function(key){if(armed&&win.holdMarkerReads&&(key.startsWith('pm-request:v1:')||key.startsWith('pm-journal-sidecar:v2:')))throw Error('Synthetic marker readback failure');return get.call(this,key);};
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const ids:string[]=[];await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 const title=`JOURNAL-A-01 marker ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();expect(ids).toHaveLength(1);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();await dialog.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
 await page.evaluate(()=>{(window as unknown as {holdMarkerReads:boolean}).holdMarkerReads=false;});
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();expect(ids).toHaveLength(1);
 const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});
test('a committed command with a lost response survives reload and retries once',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 const requestIds:string[]=[];
 await page.route('**/api/commands',async route=>{
  requestIds.push(route.request().postDataJSON().requestId);
  if(requestIds.length===1){const response=await route.fetch();expect(response.ok()).toBeTruthy();await route.abort('failed');}
  else await route.continue();
 });
 const title=`Recovery ${Date.now()}`;
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.reload();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(requestIds).toHaveLength(2);expect(requestIds[1]).toBe(requestIds[0]);
 const response=await page.request.get('/api/data');const {data}=await response.json();
 expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});

test('REC-UNKNOWN-01 retains a committed request across an actor switch and retries its original ID',async({page})=>{
 test.setTimeout(90000);
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 const ids:string[]=[];
 await page.route('**/api/commands',async route=>{
  ids.push(route.request().postDataJSON().requestId);
  if(ids.length===1){
   const committed=await route.fetch();expect(committed.status()).toBe(200);
   await route.fulfill({status:409,json:{error:{code:'SIMULATED_IDENTITY_UNKNOWN',message:'Synthetic unknown outcome',outcome:'unknown'}}});
  }else await route.continue();
 });
 const title=`REC-UNKNOWN-01 task ${Date.now()}`;
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 const journal=()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-request:v1:')).map(key=>({key,value:localStorage.getItem(key)})));
 const saved=await journal();expect(saved).toHaveLength(1);expect(JSON.parse(saved[0].value!).requestId).toBe(ids[0]);
 await page.reload();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 let confirmed=false;page.once('dialog',async prompt=>{confirmed=true;await prompt.accept();});
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'ออกจากระบบ',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();expect(confirmed).toBe(true);
 await page.getByRole('button',{name:/Mali · Demo/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Mali');
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toHaveCount(0);
 expect(ids).toHaveLength(1);expect(await journal()).toEqual(saved);
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'ออกจากระบบ',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(ids).toHaveLength(2);expect(ids[1]).toBe(ids[0]);expect(await journal()).toHaveLength(0);
 const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});

for(const outcome of [undefined,'not_committed'] as const){
 test(`REC-UNKNOWN-01 workspace keeps definite 409 rejection behavior (${outcome??'no outcome'})`,async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
  let requests=0;
  await page.route('**/api/commands',async route=>{requests++;await route.fulfill({status:409,json:{error:{code:'SIMULATED_REJECTION',message:'Synthetic definite rejection',...(outcome?{outcome}:{})}}});});
  const title=`REC-UNKNOWN-01 rejected task ${outcome??'none'} ${Date.now()}`;
  await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
  await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
  await expect(page.getByText('Synthetic definite rejection',{exact:true}).first()).toBeVisible();
  expect(requests).toBe(1);expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-request:v1:')))).toHaveLength(0);
  const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(0);
 });
}

for(const variant of [
 {name:'desktop TH missing result',payload:{},locale:'th',width:1440,height:960},
 {name:'mobile EN empty result',payload:{result:{}},locale:'en',width:390,height:844}
] as const){
 test(`REC-GUARD-01 workspace keeps the draft and journal for ${variant.name}`,async({page})=>{
  await page.setViewportSize({width:variant.width,height:variant.height});await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
  if(variant.locale==='en')await page.getByRole('button',{name:'English',exact:true}).click();
  const create=variant.locale==='en'?'Create task':'สร้างงาน',dialogName=variant.locale==='en'?'Create a task':'สร้างงานใหม่',titleLabel=variant.locale==='en'?'Task title *':'ชื่องาน *';
  const title=`REC-GUARD-01 malformed ${variant.name} ${Date.now()}`,ids:string[]=[];
  await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.fulfill({status:200,json:variant.payload});});
  await page.getByRole('button',{name:create,exact:true}).first().click();const dialog=page.getByRole('dialog',{name:dialogName});
  await dialog.getByLabel(titleLabel).fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');
  await dialog.getByRole('button',{name:create,exact:true}).click();
  await expect(page.getByText(variant.locale==='en'?'Previous request not confirmed':'ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
  await expect(dialog.getByLabel(titleLabel)).toHaveValue(title);
  const state=await page.evaluate(()=>({journals:Object.keys(localStorage).filter(key=>key.startsWith('pm-request:v1:')).map(key=>localStorage.getItem(key)),drafts:Object.keys(sessionStorage).filter(key=>key.startsWith('pm-owned-draft:v2:')).map(key=>sessionStorage.getItem(key))}));
  expect(state.journals).toHaveLength(1);expect(JSON.parse(state.journals[0]!).requestId).toBe(ids[0]);expect(state.drafts.some(value=>value?.includes(title))).toBe(true);
  const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(0);
 });
}

for(const phase of ['queued','inflight'] as const){
 test(`REC-GUARD-01 workspace does not complete an old owner's ${phase} request after account switch`,async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
  const oldKey=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return 'pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);});
  if(phase==='queued'){
   await page.evaluate(key=>{const win=window as unknown as {ready:boolean;release:()=>void};win.ready=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{win.release=resolve;win.ready=true;}));},oldKey);
   await expect.poll(()=>page.evaluate(()=>(window as unknown as {ready:boolean}).ready)).toBe(true);
  }
  let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),ids:string[]=[];
  await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await gate;await route.fulfill({status:200,json:{result:{id:'synthetic',version:1}}});});
  await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
  await dialog.getByLabel('ชื่องาน *').fill(`REC-GUARD-01 owner ${phase}`);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
  if(phase==='queued')await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),oldKey)).toBe(true);
  else await expect.poll(()=>ids.length).toBe(1);
  page.on('dialog',prompt=>prompt.accept());
  await page.getByTestId('desktop-sidebar').getByRole('button',{name:'ออกจากระบบ',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
  await page.getByRole('button',{name:/Mali · Demo/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Mali');
  const newKey=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return 'pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);});
  expect(newKey).not.toBe(oldKey);
  if(phase==='queued')await page.evaluate(()=>(window as unknown as {release:()=>void}).release());else release();
  await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).held.some(lock=>lock.name===key)||(await navigator.locks.query()).pending.some(lock=>lock.name===key),oldKey)).toBe(false);
  const journals=await page.evaluate(({oldKey,newKey})=>({old:localStorage.getItem(oldKey),current:localStorage.getItem(newKey)}),{oldKey,newKey});
  expect(journals.current).toBeNull();if(phase==='queued'){expect(ids).toHaveLength(0);expect(journals.old).toBeNull();}else{expect(JSON.parse(journals.old!).requestId).toBe(ids[0]);}
  await expect(page.getByText('บันทึกแล้ว',{exact:true})).toHaveCount(0);
 });
}

test('REC-GUARD-01 workspace queued request stops after another tab changes the session',async({page,context})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const owner=await page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json(),scope=session.workspaceId??session.mode,id=session.actor.id;return {request:'pm-request:v1:'+encodeURIComponent(scope)+':'+encodeURIComponent(id),draft:'pm-owned-draft:v2:'+encodeURIComponent(scope)+':'+encodeURIComponent(id)+':task:'+encodeURIComponent('new:')};});
 await page.evaluate(key=>{const win=window as unknown as {ready:boolean;release:()=>void};win.ready=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{win.release=resolve;win.ready=true;}));},owner.request);
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {ready:boolean}).ready)).toBe(true);
 let posts=0;await page.route('**/api/commands',async route=>{posts++;await route.fulfill({status:200,json:{result:{id:'synthetic',version:1}}});});
 const title=`REC-GUARD-01 cross-tab ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');
 await expect.poll(()=>page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null')?.payload?.fields?.title,owner.draft)).toBe(title);
 await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),owner.request)).toBe(true);
 const other=await context.newPage();await other.goto('/');await expect(other.locator('.sidebar-identity')).toContainText('Pakkad');
 await other.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await other.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();await other.getByRole('button',{name:/Mali · Demo/}).click();await expect(other.locator('.sidebar-identity')).toContainText('Mali');
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61000;});await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(page.locator('.sidebar-identity')).toContainText('Mali');
 await page.evaluate(()=>(window as unknown as {release:()=>void}).release());
 await expect.poll(()=>page.evaluate(async key=>(await navigator.locks.query()).held.some(lock=>lock.name===key)||(await navigator.locks.query()).pending.some(lock=>lock.name===key),owner.request)).toBe(false);
 expect(posts).toBe(0);expect(await page.evaluate(key=>localStorage.getItem(key),owner.request)).toBeNull();
 expect(await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null')?.payload?.fields?.title,owner.draft)).toBe(title);
 const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(0);
});

test('REC-GUARD-01 workspace preserves the request ID after post-removal storage read failure',async({page})=>{
 await page.addInitScript(()=>{
  const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let failNext=false;
  Storage.prototype.removeItem=function(key){const result=remove.call(this,key);if(key.startsWith('pm-request:v1:')&&sessionStorage.getItem('guard-storage-failed')!=='yes')failNext=true;return result;};
  Storage.prototype.getItem=function(key){if(failNext&&key.startsWith('pm-request:v1:')){failNext=false;sessionStorage.setItem('guard-storage-failed','yes');throw Error('Synthetic read failure after removal');}return get.call(this,key);};
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const ids:string[]=[];await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 const title=`REC-GUARD-01 storage recovery ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();await expect(dialog.getByLabel('ชื่องาน *')).toHaveValue(title);
 const saved=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-request:v1:')).map(key=>localStorage.getItem(key)));
 expect(saved).toHaveLength(1);expect(JSON.parse(saved[0]!).requestId).toBe(ids[0]);
 page.on('dialog',prompt=>prompt.accept());await page.reload();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(ids).toHaveLength(2);expect(ids[1]).toBe(ids[0]);const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});

test('JOURNAL-A-01 a stale workspace tab does not resend after another tab accepts the result',async({page,context})=>{
 const envelopes:Array<{requestId:string;command:unknown}>=[];
 await context.route('**/api/commands',async route=>{
  envelopes.push(route.request().postDataJSON());
  if(envelopes.length===1){const response=await route.fetch();expect(response.status()).toBe(200);await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});}
  else if(envelopes.length===2)await route.continue();
  else await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Third request intercepted',outcome:'unknown'}}});
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const title=`REC-GUARD-01 same-owner tabs ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();await dialog.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
 const second=await context.newPage();await second.goto('/');await expect(second.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();await second.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();
 await expect(second.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();expect(envelopes).toHaveLength(2);expect(envelopes[1].requestId).toBe(envelopes[0].requestId);
 await page.bringToFront();await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(envelopes).toHaveLength(2);
 const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});

test('REC-GUARD-01 workspace keeps the request in memory while storage remains unavailable',async({page})=>{
 await page.addInitScript(()=>{
  const win=window as unknown as {holdReads:boolean;readFailures:number};win.holdReads=true;win.readFailures=0;
  const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let armed=false;
  Storage.prototype.removeItem=function(key){const result=remove.call(this,key);if(key.startsWith('pm-request:v1:'))armed=true;return result;};
  Storage.prototype.getItem=function(key){if(armed&&win.holdReads&&key.startsWith('pm-request:v1:')){win.readFailures++;throw Error('Synthetic persistent read failure after removal');}return get.call(this,key);};
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 const ids:string[]=[];await page.route('**/api/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 const title=`REC-GUARD-01 blocked storage ${Date.now()}`;await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();await expect(dialog.getByLabel('ชื่องาน *')).toHaveValue(title);expect(ids).toHaveLength(1);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();await dialog.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
 const failures=()=>page.evaluate(()=>(window as unknown as {readFailures:number}).readFailures);const before=await failures();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect.poll(failures).toBeGreaterThan(before);expect(ids).toHaveLength(1);
 await page.evaluate(()=>{(window as unknown as {holdReads:boolean}).holdReads=false;});await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();expect(ids).toHaveLength(2);expect(ids[1]).toBe(ids[0]);
 const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});


for(const mode of ['persisted','volatile'] as const){
 test('REC-THREE-01 bilingual recovery warning and same-ID retry '+mode,async({page})=>{
  test.setTimeout(90000);
  if(mode==='volatile')await page.addInitScript(()=>{
   const win=window as unknown as {holdReads:boolean};win.holdReads=true;
   const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let armed=false;
   Storage.prototype.removeItem=function(key){const result=remove.call(this,key);if(key.startsWith('pm-request:v1:'))armed=true;return result;};
   Storage.prototype.getItem=function(key){if(armed&&win.holdReads&&key.startsWith('pm-request:v1:'))throw Error('Synthetic persistent storage read failure');return get.call(this,key);};
  });
  await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
  const ids:string[]=[];await page.route('**/api/commands',async route=>{
   ids.push(route.request().postDataJSON().requestId);
   if(ids.length===1){const response=await route.fetch();expect(response.status()).toBe(200);if(mode==='persisted')await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic lost result',outcome:'unknown'}}});else await route.fulfill({response});}
   else await route.continue();
  });
  const title='REC-THREE-01 warning '+mode+' '+Date.now();await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();const editor=page.getByRole('dialog',{name:'สร้างงานใหม่'});
  await editor.getByLabel('ชื่องาน *').fill(title);await editor.getByLabel('Work Type').selectOption('BAU');await editor.getByLabel('Estimate hours').fill('8');await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();
  await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
  const th='ยังไม่ยืนยันผลคำขอเดิม อย่ารีเฟรชหรือปิดหน้านี้ ลองคำขอเดิมเมื่อที่เก็บข้อมูลในเบราว์เซอร์พร้อมใช้งาน และอย่าสร้างคำขอใหม่';
  await expect(page.getByText(th,{exact:true})).toBeVisible();
  const keys=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm-request:v1:')));expect(keys).toHaveLength(mode==='persisted'?1:0);expect(ids).toHaveLength(1);
  await editor.getByRole('button',{name:'ยกเลิก',exact:true}).click();await editor.getByRole('button',{name:'ละทิ้งการแก้ไข',exact:true}).click();
  await page.getByRole('button',{name:'English',exact:true}).click();
  const en='The previous request is unconfirmed. Do not reload or close this page; retry the original request when browser storage is available. Do not create a new request.';
  await expect(page.getByText(en,{exact:true})).toBeVisible();await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await expect(page.getByText(th,{exact:true})).toBeVisible();
  if(mode==='volatile')await page.evaluate(()=>{(window as unknown as {holdReads:boolean}).holdReads=false;});
  await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
  expect(ids).toHaveLength(2);expect(ids[1]).toBe(ids[0]);
  const {data}=await (await page.request.get('/api/data')).json();expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
 });
}
