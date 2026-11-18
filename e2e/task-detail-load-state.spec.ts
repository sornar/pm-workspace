import {test,expect,type BrowserContext,type Page} from '@playwright/test';

type Gate={reached:Promise<void>;release:()=>void;wait:Promise<void>;arrive:()=>void};
function gate():Gate{let arrive!:()=>void,release!:()=>void;const reached=new Promise<void>(r=>{arrive=r;}),wait=new Promise<void>(r=>{release=r;});return {reached,release,wait,arrive};}

async function setup(page:Page,context:BrowserContext){
 const value=test.info().project.use.baseURL;if(typeof value!=='string')throw Error('Loopback demo required');const base=new URL(value);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname)||base.username||base.password)throw Error('Loopback demo required');
 const writes:string[]=[];let nextData:{gate:Gate;result:'ok'|'error'|'missing'}|null=null,nextDetail:{gate:Gate;result:'ok'|'error'|'missing'|'unauthorized'}|null=null,nextBootstrap:Gate|null=null;
 await context.routeWebSocket('**/*',socket=>socket.close());
 await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),auth=['/api/auth/demo','/api/auth/logout'].includes(url.pathname)&&request.method()==='POST';if(url.origin===base.origin&&(request.method()==='GET'||auth))return route.fallback();writes.push(`${request.method()} ${url.pathname}`);return route.abort('blockedbyclient');});
 await page.route('**/api/bootstrap',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected bootstrap');const held=nextBootstrap;nextBootstrap=null;if(!held)return route.fallback();held.arrive();await held.wait;return route.fulfill({status:503,json:{error:{code:'SYNTHETIC_BOOTSTRAP_FAILURE',message:'Synthetic bootstrap failed'}}});});
 await page.route('**/api/data',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected aggregate');const held=nextData;nextData=null;if(!held)return route.fallback();const response=await route.fetch({maxRedirects:0});held.gate.arrive();await held.gate.wait;if(held.result==='error')return route.fulfill({status:503,json:{error:{code:'SYNTHETIC_FAILURE',message:'Synthetic read failed'}}});if(held.result==='missing'){const body=await response.json();body.data.tasks=body.data.tasks.filter((task:{id:string})=>task.id!=='demo_task_03');return route.fulfill({response,json:body});}return route.fulfill({response,headers:{...response.headers(),'x-synthetic-held':'true'}});});
 await page.route('**/api/task-detail?*',async route=>{const request=route.request();if(new URL(request.url()).origin!==base.origin||request.method()!=='GET')throw Error('Unexpected detail');const held=nextDetail;nextDetail=null;if(!held)return route.fallback();const response=await route.fetch({maxRedirects:0});held.gate.arrive();await held.gate.wait;if(held.result!=='ok')return route.fulfill({status:held.result==='error'?503:held.result==='unauthorized'?401:404,json:{error:{code:'SYNTHETIC_FAILURE',message:'Synthetic detail read failed'}}});return route.fulfill({response});});
 return {writes,holdBootstrap:()=>{const held=gate();nextBootstrap=held;return held;},holdData:(result:'ok'|'error'|'missing'='ok')=>{const held=gate();nextData={gate:held,result};return held;},holdDetail:(result:'ok'|'error'|'missing'|'unauthorized'='ok')=>{const held=gate();nextDetail={gate:held,result};return held;}};
}
async function openDetail(page:Page){
 await page.goto('/tasks?task=demo_task_03');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();return detail;
}

test('Detail reports pending access through aggregate and detail reads and retains a typed note',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic retained note');const aggregate=f.holdData(),freshDetail=f.holdDetail();
 try{
  await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;
  const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('กำลังตรวจสอบ');await expect(detail).not.toBeVisible();await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);
  aggregate.release();await freshDetail.reached;await expect(state).toContainText('กำลังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);
  freshDetail.release();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Synthetic retained note');await expect(detail.getByLabel('ค้นหางานเพื่อเชื่อมโยง')).toBeVisible();expect(f.writes).toEqual([]);
 }finally{aggregate.release();freshDetail.release();}
});

test('Detail offers a read-only retry after aggregate failure without losing a typed note',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic retry note');const aggregate=f.holdData('error');
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;aggregate.release();const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('ยังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Synthetic retry note');expect(f.writes).toEqual([]);}finally{aggregate.release();}
});

test('Detail reports unavailable only after a current aggregate confirms the task is missing',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page),aggregate=f.holdData('missing');
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;await expect(page.getByTestId('task-detail-scope-state')).toContainText('กำลังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);aggregate.release();await expect(page.getByTestId('entity-unavailable')).toBeVisible();await expect(detail).not.toBeVisible();expect(f.writes).toEqual([]);}finally{aggregate.release();}
});

for(const result of ['error','missing'] as const)test(`Detail distinguishes a ${result} response from its follow-up read`,async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic detail read note');const freshDetail=f.holdDetail(result);
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await freshDetail.reached;await expect(page.getByTestId('task-detail-scope-state')).toContainText('กำลังตรวจสอบ');freshDetail.release();
  if(result==='missing'){await expect(page.getByTestId('entity-unavailable')).toBeVisible();await expect(page.getByTestId('task-detail-scope-state')).toHaveCount(0);}
  else{const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('ยังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Synthetic detail read note');}
  expect(f.writes).toEqual([]);
 }finally{freshDetail.release();}
});

test('Closing a paused detail prevents its late read from reopening the old task',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic previous task note');const aggregate=f.holdData();
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;await page.getByTestId('task-detail-scope-state').getByRole('button',{name:'ปิดรายละเอียดงาน'}).click();await expect.poll(()=>new URL(page.url()).searchParams.has('task')).toBe(false);const late=page.waitForResponse(response=>response.headers()['x-synthetic-held']==='true');aggregate.release();await late;await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));await expect(detail).toHaveCount(0);await expect(page.getByText('Synthetic previous task note',{exact:true})).toHaveCount(0);await expect(page.getByTestId('task-detail-scope-state')).toHaveCount(0);expect(f.writes).toEqual([]);}finally{aggregate.release();}
});

test('Retry requires fresh bootstrap before restoring Detail after an aggregate error',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic bootstrap note');const aggregate=f.holdData('error');
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;aggregate.release();const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('ยังตรวจสอบ');const bootstrap=f.holdBootstrap();try{await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await bootstrap.reached;await expect(state).toContainText('กำลังตรวจสอบ');await expect(detail).not.toBeVisible();bootstrap.release();await expect(state).toContainText('ยังตรวจสอบ');await expect(detail).not.toBeVisible();}finally{bootstrap.release();}
  await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Synthetic bootstrap note');expect(f.writes).toEqual([]);
 }finally{aggregate.release();}
});

test('An old aggregate cannot restore a paused detail after the demo owner changes',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic owner A note');const second=await context.newPage();await second.goto('/');await expect(second.locator('.sidebar-identity')).toContainText('Pakkad');await page.bringToFront();const aggregate=f.holdData();
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;await expect(page.getByTestId('task-detail-scope-state')).toContainText('กำลังตรวจสอบ');
  await second.bringToFront();await second.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await second.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();await second.getByRole('button',{name:/Mali · Demo/}).click();await expect(second.locator('.sidebar-identity')).toContainText('Mali');await page.bringToFront();const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/bootstrap'&&response.status()===200);await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await refreshed;await expect(page.locator('.sidebar-identity')).toContainText('Mali');
  const late=page.waitForResponse(response=>response.headers()['x-synthetic-held']==='true');aggregate.release();await late;await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));await expect(page.getByText('Synthetic owner A note',{exact:true})).toHaveCount(0);await expect(page.getByTestId('task-detail-scope-state')).toHaveCount(0);expect(f.writes).toEqual([]);
 }finally{aggregate.release();await second.close();}
});

test('Dashboard shows an English loading state on a narrow screen while Detail is paused',async({page,context})=>{
 await page.setViewportSize({width:320,height:740});await page.addInitScript(()=>localStorage.setItem('pm-language','en'));const f=await setup(page,context);await page.goto('/?task=demo_task_03');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();const detail=page.getByRole('dialog',{name:'Task details'});await expect(detail).toBeVisible();await detail.getByLabel('Update note').fill('Synthetic mobile note');const aggregate=f.holdData();
 try{await detail.getByRole('button',{name:'Edit links'}).click();await aggregate.reached;const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('Checking access to this task');await expect(page.getByTestId('route-data-state')).toContainText('Loading data');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);const box=await state.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(321);aggregate.release();await expect(detail).toBeVisible();await expect(detail.getByLabel('Update note')).toHaveValue('Synthetic mobile note');expect(f.writes).toEqual([]);}finally{aggregate.release();}
});

test('Explicit logout clears a paused in-memory Detail note for the same demo owner',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic note before logout');const aggregate=f.holdData();
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await aggregate.reached;await expect(page.getByTestId('task-detail-scope-state')).toContainText('กำลังตรวจสอบ');await page.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await page.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();const login=page.getByRole('button',{name:/Pakkad · Demo PM/});await expect(login).toBeVisible();const late=page.waitForResponse(response=>response.headers()['x-synthetic-held']==='true');aggregate.release();await late;await login.click();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('');expect(f.writes).toEqual([]);}finally{aggregate.release();}
});

test('A different demo owner cannot see the retained note after a session denial',async({page,context})=>{
 const f=await setup(page,context);let blockAuth=false;await page.route('**/api/auth/status',route=>blockAuth?route.fulfill({status:401,json:{error:{code:'SYNTHETIC_AUTH',message:'Synthetic signed out'}}}):route.fallback());const detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic private owner note');const denial=f.holdDetail('unauthorized');
 try{await detail.getByRole('button',{name:'แก้ไขการเชื่อมโยง'}).click();await denial.reached;blockAuth=true;denial.release();await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();blockAuth=false;await page.getByRole('button',{name:/Mali · Demo/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Mali');await expect.poll(()=>page.locator('textarea').evaluateAll(nodes=>nodes.map(node=>node instanceof HTMLTextAreaElement?node.value:''))).not.toContain('Synthetic private owner note');await expect(page.getByText('Synthetic private owner note',{exact:true})).toHaveCount(0);expect(f.writes).toEqual([]);}finally{denial.release();}
});

test('A direct Detail refresh failure is not reported as a missing task',async({page,context})=>{
 const f=await setup(page,context),detail=await openDetail(page);await detail.getByLabel('ข้อความบันทึก').fill('Synthetic direct refresh note');const read=f.holdDetail('error');
 try{await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;window.dispatchEvent(new Event('focus'));});await read.reached;const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('กำลังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);read.release();await expect(state).toContainText('ยังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(detail).toBeVisible();await expect(detail.getByLabel('ข้อความบันทึก')).toHaveValue('Synthetic direct refresh note');expect(f.writes).toEqual([]);}finally{read.release();}
});

for(const result of ['error','missing'] as const)test(`Initial direct Detail ${result} is reported accurately`,async({page,context})=>{
 const f=await setup(page,context);await page.goto('/tasks?task=demo_task_03');const read=f.holdDetail(result);
 try{await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await read.reached;await expect(page.getByTestId('task-detail-scope-state')).toContainText('กำลังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);read.release();
  if(result==='missing'){await expect(page.getByTestId('entity-unavailable')).toBeVisible();await expect(page.getByTestId('task-detail-scope-state')).toHaveCount(0);}
  else{const state=page.getByTestId('task-detail-scope-state');await expect(state).toContainText('ยังตรวจสอบ');await expect(page.getByTestId('entity-unavailable')).toHaveCount(0);await state.getByRole('button',{name:'ลองอีกครั้ง'}).click();await expect(page.getByRole('dialog',{name:'รายละเอียดงาน'})).toBeVisible();}
  expect(f.writes).toEqual([]);
 }finally{read.release();}
});
