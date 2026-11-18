import {test,expect,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';

const notification=(id:string,title:string)=>({id,recipientId:'demo_pm',ruleId:'synthetic-rule',occurrenceId:'synthetic-occurrence',subjectKey:'task:synthetic',title,summary:'Synthetic notification',href:'/tasks?task=synthetic',severity:'REMINDER',createdAt:'2026-09-19T03:00:00.000Z',readAt:null,version:1});

async function fixture(page:Page){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL);
 const denied:string[]=[],requests:string[]=[],errors:string[]=[],preAuthConsole:string[]=[],failures:{path:string;status:number;authenticated:boolean}[]=[];let authenticated=false;
 page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')(authenticated?errors:preAuthConsole).push(message.text());});
 page.on('response',response=>{if(response.status()>=400)failures.push({path:new URL(response.url()).pathname,status:response.status(),authenticated});});
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{const request=route.request(),url=new URL(request.url());
  if(url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname)))return route.fallback();
  denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();});
 await page.route('**/api/notifications?*',route=>{
  const cursor=new URL(route.request().url()).searchParams.get('cursor');requests.push(cursor??'first');
  if(cursor==='note_one')return route.fulfill({json:{items:[notification('note_two','Synthetic older notification')],nextCursor:null,unreadCount:1}});
  if(cursor!==null)return route.fulfill({status:400,json:{error:{code:'VALIDATION',message:'Invalid synthetic cursor'}}});
  return route.fulfill({json:{items:[notification('note_one','Synthetic newest notification')],nextCursor:'note_one',unreadCount:2}});
 });
 return {base,denied,requests,errors,preAuthConsole,failures,authenticated:()=>{authenticated=true;}};
}

for(const viewport of ['desktop','mobile'] as const)test(`${viewport}: load older notifications in the demo workspace`,async({page})=>{
 if(viewport==='mobile')await page.setViewportSize({width:320,height:800});
 const f=await fixture(page);await page.goto('/');await expect(page).toHaveTitle('PM Workspace | Supply Chain Development');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();f.authenticated();
 if(viewport==='desktop')await page.getByRole('button',{name:'English',exact:true}).click();
 const trigger=page.getByRole('button',{name:viewport==='mobile'?'การแจ้งเตือน':'Notifications',exact:true});await trigger.click();
 const panel=page.getByRole('dialog',{name:viewport==='mobile'?'การแจ้งเตือน':'Notifications'});
 await expect(panel.getByText('Synthetic newest notification')).toBeVisible();
 await panel.getByRole('button',{name:viewport==='mobile'?'โหลดรายการก่อนหน้า':'Load older',exact:true}).click();
 await expect(panel.getByText('Synthetic older notification')).toBeVisible();await expect(panel.locator('.notification-item')).toHaveCount(2);
 expect(f.requests.filter(value=>value==='note_one')).toHaveLength(1);
 const box=await panel.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(viewport==='mobile'?320:1440);
 const accessibility=await new AxeBuilder({page}).include('.notification-panel').analyze();
 expect(accessibility.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);
 await page.screenshot({path:test.info().outputPath(`notifications-${viewport}.png`)});
 expect(f.denied).toEqual([]);expect(f.errors).toEqual([]);
 expect(f.failures.sort((a,b)=>a.path.localeCompare(b.path))).toEqual([{path:'/api/auth/status',status:401,authenticated:false},{path:'/api/bootstrap',status:401,authenticated:false}]);
 expect(f.preAuthConsole).toEqual(Array(2).fill('Failed to load resource: the server responded with a status of 401 (Unauthorized)'));
 expect(new URL(page.url()).origin).toBe(f.base.origin);
});
