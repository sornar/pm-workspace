import {test,expect,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';

declare global {interface Window {__syntheticTopbarLock?:{key:string;held:boolean;release:()=>void}}}
const result=(title:string)=>({items:[{id:'synthetic',kind:'task',title,subtitle:'Synthetic',href:'/tasks?task=synthetic'}]});
const note=(title:string,read=false)=>({items:[{id:'note_synthetic',recipientId:'demo_pm',ruleId:'rule_synthetic',occurrenceId:'occ_synthetic',
 subjectKey:'task:synthetic',title,summary:'Synthetic notification',href:'/tasks?task=synthetic',severity:'REMINDER',
 createdAt:'2026-09-19T03:00:00.000Z',readAt:read?'2026-09-19T03:05:00.000Z':null,version:read?2:1}],nextCursor:null,unreadCount:read?0:1});

async function fixture(page:Page){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL);
 let searchTitle='Synthetic previous result',noteTitle='Synthetic previous notification',read=false;
 let pending:{reached:()=>void;wait:Promise<void>;status:200|503}|null=null;
 let pendingCommand:{reached:()=>void;wait:Promise<void>}|null=null;
 const commands:unknown[]=[],denied:string[]=[];
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{const request=route.request(),url=new URL(request.url());
  if(url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname)))return route.fallback();
  denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();});
 await page.route('**/api/bootstrap',async route=>{
  const response=await route.fetch({maxRedirects:0}),current=pending;pending=null;
  if(current){current.reached();await current.wait;if(current.status===503){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic access unavailable'}}});return;}}
  await route.fulfill({response});
 });
 await page.route('**/api/search?*',route=>route.fulfill({json:result(searchTitle)}));
 await page.route('**/api/notifications?*',route=>route.fulfill({json:note(noteTitle,read)}));
 await page.route('**/api/commands',async route=>{commands.push(route.request().postDataJSON());const current=pendingCommand;pendingCommand=null;
  if(current){current.reached();await current.wait;}read=true;await route.fulfill({json:{result:{id:'note_synthetic',version:2}}});});
 function hold(status:200|503=200){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});
  pending={reached,wait,status};return {request,release};}
 function holdCommand(){let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});
  pendingCommand={reached,wait};return {request,release};}
 return {hold,holdCommand,commands,denied,setSearch:(value:string)=>{searchTitle=value;},setNote:(value:string)=>{noteTitle=value;}};
}
async function login(page:Page,member='Pakkad · Demo PM',language:'en'|'th'='en'){
 await page.goto('/');await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();if(language==='en')await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.locator('.page-actions button').first()).toBeEnabled();
}
async function openSearch(page:Page){
 await page.keyboard.press('Control+K');const dialog=page.getByRole('dialog',{name:'Search workspace'}),input=dialog.getByRole('combobox',{name:'Search workspace'});
 await input.fill('synthetic');await expect(dialog.getByRole('option',{name:/Synthetic previous result/})).toBeVisible();return {dialog,input};
}
async function openNotifications(page:Page){
 await page.getByRole('button',{name:'Notifications'}).click();const panel=page.getByRole('dialog',{name:'Notifications'});
 await expect(panel.getByText('Synthetic previous notification')).toBeVisible();return panel;
}

test('search is suspended by the real shell refresh and preserves the same-owner query',async({page})=>{
 const f=await fixture(page);await login(page);const {dialog,input}=await openSearch(page),scope=f.hold();
 await page.evaluate(()=>{const refresh=document.querySelector<HTMLButtonElement>('.page-actions button'),old=document.querySelector<HTMLButtonElement>('[role="option"]');
  if(!refresh||!old)throw Error('Missing synthetic controls');refresh.click();old.click();});
 await scope.request;
 try{
  await expect(dialog.getByRole('option',{name:/Synthetic previous result/})).toHaveCount(0);await expect(input).toHaveValue('');
  await expect(input).toHaveAttribute('readonly','');await expect(dialog.getByRole('status').filter({hasText:/checking/i})).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');f.setSearch('Synthetic fresh result');
 }finally{scope.release();}
 await expect(input).toHaveValue('synthetic');await expect(dialog.getByRole('option',{name:/Synthetic fresh result/})).toBeVisible();expect(f.denied).toEqual([]);
});

test('notification actions and rows are suspended by the real shell refresh',async({page})=>{
 const f=await fixture(page);await login(page);const panel=await openNotifications(page),scope=f.hold();
 await page.evaluate(()=>{const refresh=document.querySelector<HTMLButtonElement>('.page-actions button'),old=[...document.querySelectorAll<HTMLButtonElement>('.notification-item button')][0];
  if(!refresh||!old)throw Error('Missing synthetic controls');refresh.click();old.click();});
 await scope.request;
 try{await expect(panel.getByText('Synthetic previous notification')).toHaveCount(0);await expect(page.locator('.notification-badge')).toHaveCount(0);
  await expect(panel.getByRole('status').filter({hasText:/checking/i})).toBeVisible();expect(f.commands).toEqual([]);f.setNote('Synthetic fresh notification');
 }finally{scope.release();}
 await expect(panel.getByText('Synthetic fresh notification')).toBeVisible();expect(f.commands).toEqual([]);expect(f.denied).toEqual([]);
});

test('failed shell validation offers a retry before notification data returns',async({page})=>{
 const f=await fixture(page);await login(page);const panel=await openNotifications(page),scope=f.hold(503);
 await page.locator('.page-actions button').first().click();await scope.request;scope.release();
 await expect(panel.getByText('Unable to verify your access.')).toBeVisible();await expect(panel.getByText('Synthetic previous notification')).toHaveCount(0);
 f.setNote('Synthetic restored notification');await panel.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(panel.getByText('Synthetic restored notification')).toBeVisible();expect(f.commands).toEqual([]);expect(f.denied).toEqual([]);
});

test('a successful mark-read waits for real shell refresh before showing fresh notifications',async({page})=>{
 const f=await fixture(page);await login(page);const panel=await openNotifications(page),scope=f.hold();
 await panel.getByRole('button',{name:'Mark read'}).click();await scope.request;
 try{await expect(panel.getByText('Synthetic previous notification')).toHaveCount(0);expect(f.commands).toHaveLength(1);f.setNote('Synthetic marked notification');}
 finally{scope.release();}
 await expect(panel.getByText('Synthetic marked notification')).toBeVisible();await expect(page.locator('.notification-badge')).toHaveCount(0);expect(f.denied).toEqual([]);
});

test('a mark-read queued behind the real request lock cannot dispatch after scope invalidation',async({page})=>{
 const f=await fixture(page);await login(page);const panel=await openNotifications(page);
 await page.evaluate(async()=>{
  const shell=await (await fetch('/api/bootstrap')).json(),session=shell.session;
  const key=`pm-request:v1:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}`;
  window.__syntheticTopbarLock={key,held:false,release:()=>{}};
  void navigator.locks.request(key,async()=>{await new Promise<void>(resolve=>{window.__syntheticTopbarLock!.held=true;window.__syntheticTopbarLock!.release=resolve;});});
 });
 await expect.poll(()=>page.evaluate(()=>window.__syntheticTopbarLock?.held)).toBe(true);
 const scope=f.hold();
 try{
  await panel.getByRole('button',{name:'Mark read'}).click();await page.locator('.page-actions button').first().click();await scope.request;
  await page.evaluate(async()=>{const lock=window.__syntheticTopbarLock;if(!lock)throw Error('Missing synthetic lock');lock.release();await navigator.locks.request(lock.key,()=>{});});
  expect(f.commands).toEqual([]);await expect(panel.getByText('Synthetic previous notification')).toHaveCount(0);
 }finally{await page.evaluate(()=>window.__syntheticTopbarLock?.release());scope.release();}
 await expect(panel.getByText('Synthetic previous notification')).toBeVisible();await expect(panel.getByRole('alert')).toContainText('could not be confirmed');expect(f.denied).toEqual([]);
});

test('an already sent mark is reconciled after an intervening shell refresh',async({page})=>{
 const f=await fixture(page);await login(page);const panel=await openNotifications(page),command=f.holdCommand();
 await panel.getByRole('button',{name:'Mark read'}).click();await command.request;const scope=f.hold();
 try{
  await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+120000;try{window.dispatchEvent(new Event('focus'));}finally{Date.now=now;}});
  await scope.request;await expect(panel.getByText('Synthetic previous notification')).toHaveCount(0);scope.release();
  await expect(panel.getByText('Synthetic previous notification')).toBeVisible();expect(f.commands).toHaveLength(1);
  f.setNote('Synthetic confirmed notification');command.release();
  await expect(panel.getByText('Synthetic confirmed notification')).toBeVisible();await expect(page.locator('.notification-badge')).toHaveCount(0);
 }finally{scope.release();command.release();}
 expect(f.commands).toHaveLength(1);expect(f.denied).toEqual([]);
});

test('signing in as another demo account does not reopen the previous search',async({page})=>{
 const f=await fixture(page);await login(page);await openSearch(page);
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();await page.getByRole('button',{name:/Mali · Demo/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();await expect(page.getByRole('dialog',{name:'Search workspace'})).toHaveCount(0);expect(f.denied).toEqual([]);
});

test('Thai mobile notification checking status remains visible within the viewport',async({page})=>{
 await page.setViewportSize({width:320,height:800});const f=await fixture(page);await login(page,'Pakkad · Demo PM','th');
 await page.getByRole('button',{name:'การแจ้งเตือน'}).click();const panel=page.getByRole('dialog',{name:'การแจ้งเตือน'});
 await expect(panel.getByText('Synthetic previous notification')).toBeVisible();const scope=f.hold();
 await page.locator('.page-actions button').first().click();await scope.request;
 try{await expect(panel.getByRole('status').filter({hasText:'กำลังตรวจสอบสิทธิ์'})).toBeVisible();
  const box=await panel.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(320);
  const results=await new AxeBuilder({page}).include('.notification-panel').analyze();
  expect(results.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);}
 finally{scope.release();}
 await expect(panel.getByText('Synthetic previous notification')).toBeVisible();expect(f.denied).toEqual([]);
});
