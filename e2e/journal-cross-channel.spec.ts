import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 return page.evaluate(async()=>{const {session}=await (await fetch('/api/bootstrap')).json();return {scope:session.workspaceId??session.mode,actor:session.actor.id};});
}

for(const channel of ['workspace','classic','period','bau'] as const){
 test(`JOURNAL-A-01 logout warns and keeps a sidecar-only ${channel} request`,async({page})=>{
  test.setTimeout(120000);const owner=await login(page);
  const side=await page.evaluate(({scope,actor,channel})=>{
   const primary=channel==='workspace'?`pm-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`:
    channel==='classic'?`pm:kpi:pending:${location.origin}:${scope}:${actor}`:
    channel==='period'?`pm-period-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`:
    `pm-bau-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`;
   const command=channel==='workspace'?{type:'CREATE_TASK',fields:{title:'Synthetic pending',workstream:'ORDERING',workType:'BAU',estimatedHours:8}}:
    channel==='classic'?{type:'delete',ids:[1]}:
    channel==='period'?{type:'SUBMIT_KPI_CYCLE',version:1}:
    {type:'SET_BAU_SCHEDULE_STATE',scheduleId:'schedule-a',version:1,status:'PAUSED'};
   const envelope={requestId:'journal-a-request-001',...(channel==='period'?{cycleId:'cycle-a'}:{}),command};
   const key='pm-journal-sidecar:v2:'+encodeURIComponent(primary);localStorage.setItem(key,JSON.stringify({version:2,state:'pending',envelope}));return key;
  },{...owner,channel});
  let prompted=false;page.once('dialog',async dialog=>{prompted=true;await dialog.dismiss();});
  await page.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await page.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();
  await expect.poll(()=>prompted).toBe(true);await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
  const saved=await page.evaluate(key=>localStorage.getItem(key),side);expect(saved).toContain('journal-a-request-001');
  page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'เมนูบัญชี',exact:true}).click();await page.getByRole('menuitem',{name:'ออกจากระบบ',exact:true}).click();
  await expect(page.getByRole('button',{name:/Pakkad · Demo PM/})).toBeVisible();expect(await page.evaluate(key=>localStorage.getItem(key),side)).toBe(saved);
 });
}

test('JOURNAL-A-01 KPI Period detects a sidecar-only request after reload',async({page})=>{
 test.setTimeout(120000);const owner=await login(page);
 await page.evaluate(({scope,actor})=>{
  const key=`pm-period-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`;
  localStorage.setItem('pm-journal-sidecar:v2:'+encodeURIComponent(key),JSON.stringify({version:2,state:'pending',envelope:{requestId:'journal-period-001',cycleId:'cycle-a',command:{type:'SUBMIT_KPI_CYCLE',version:1}}}));
 },owner);
 await page.reload();await expect(page.getByRole('status',{name:'KPI pending request'})).toContainText('journal-period-001');
});

test('JOURNAL-A-01 BAU observes a sidecar-only request written in another tab',async({page,context})=>{
 test.setTimeout(120000);
 await context.route('**/api/bootstrap',async route=>{
  const response=await route.fetch();if(response.status()!==200)return route.fulfill({response});
  const body=await response.json();body.features.recurringBau=true;await route.fulfill({response,json:body});
 });
 await context.route('**/api/recurring-bau**',async route=>{
  expect(route.request().method()).toBe('GET');const url=new URL(route.request().url());
  await route.fulfill({status:200,json:url.pathname.endsWith('/context')?{owners:[]}:{items:[],total:0,limit:20,offset:0}});
 });
 const owner=await login(page);await page.goto('/tasks/recurring');
 await expect(page.getByRole('region',{name:'งานประจำตามรอบ'})).toBeVisible();
 const other=await context.newPage();await other.goto('/');
 await other.evaluate(({scope,actor})=>{
  const key=`pm-bau-request:v1:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}`;
  localStorage.setItem('pm-journal-sidecar:v2:'+encodeURIComponent(key),JSON.stringify({version:2,state:'pending',envelope:{requestId:'journal-bau-001',command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'schedule-a',version:1,status:'PAUSED'}}}));
 },owner);
 await expect(page.getByRole('status',{name:'คำขอ BAU ที่ค้างอยู่'})).toContainText('journal-bau-001');
 await expect(page.getByRole('button',{name:'สร้างตารางงานใหม่'})).toBeDisabled();
});
