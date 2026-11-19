import {test,expect,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';

const row=(id:string)=>({id,title:`Synthetic task ${id}`,description:'',workstream:'MASTER_DATA',projectId:'',ownerId:'demo_pm',priority:'NORMAL',plannedStartDate:'',dueDate:'2026-09-30',status:'NOT_STARTED',requiresReview:false,workType:'BAU',estimatedHours:1,version:1,createdBy:'demo_pm',createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z',effort:{actual:0,plan:0}});
const firstPage={items:[row('first')],total:2,nextCursor:'next/+'};
const secondPage={items:[row('second')],total:2,nextCursor:null};

async function login(page:Page){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;
 const denied:string[]=[];await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{const req=route.request(),url=new URL(req.url());if(url.origin===base&&(req.method()==='GET'||req.method()==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${req.method()} ${url.origin}${url.pathname}`);return route.abort();});
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.workspace-layout')).toBeVisible();await page.getByRole('button',{name:'English',exact:true}).click();return denied;
}

test('first-page failure does not claim zero tasks or an empty result',async({page})=>{
 const denied=await login(page);let failFirst=true;await page.route('**/api/tasks?*',route=>failFirst?route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic unavailable'}}}):route.fulfill({json:{items:[],total:0,nextCursor:null}}));
 await page.goto('/tasks?view=table');const panel=page.locator('.task-list-panel');await expect(panel.getByRole('alert')).toContainText('Synthetic unavailable');
 await expect(panel.getByText('No tasks in this view')).toHaveCount(0);await expect(panel.locator('.result-count')).not.toContainText('0 tasks');
 failFirst=false;await panel.getByRole('button',{name:'Retry',exact:true}).click();await expect(panel.getByText('No tasks in this view')).toBeVisible();await expect(panel.locator('.result-count')).toContainText('0');expect(denied).toEqual([]);
});

test('retrying a failed later page keeps rows and uses the same cursor and filters',async({page})=>{
 const denied=await login(page);
 // Start request recording with a fresh document for the filtered view.
 await page.goto('about:blank');
 const calls:string[]=[];let releases:()=>void=()=>{};const held=new Promise<void>(resolve=>{releases=resolve;});let later=0;
 await page.route('**/api/tasks?*',async route=>{const url=new URL(route.request().url()),cursor=url.searchParams.get('cursor');calls.push(url.search);
  if(!cursor)return route.fulfill({json:firstPage});later++;if(later===1)return route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic next page failure'}}});
  await held;return route.fulfill({json:secondPage});});
 await page.goto('/tasks?view=table&status=NOT_STARTED');const panel=page.locator('.task-list-panel');await expect(panel.locator('.task-table tbody tr')).toHaveCount(1);
 const more=panel.getByRole('button',{name:'Show more tasks',exact:true});await more.focus();await more.press('Enter');await expect(panel.getByRole('alert')).toContainText('Synthetic next page failure');await expect(panel.locator('.result-count')).toBeFocused();
 await expect(panel.locator('.task-table tbody tr')).toHaveCount(1);const retry=panel.getByRole('button',{name:'Retry page',exact:true});await retry.focus();await retry.press('Enter');await expect(panel.locator('.result-count')).toBeFocused();
 await expect(panel.getByRole('status').filter({hasText:'Loading more tasks'})).toBeVisible();await expect(panel.locator('.task-table tbody tr')).toHaveCount(1);
 expect(calls.filter(value=>new URLSearchParams(value).get('cursor')==='next/+')).toHaveLength(2);expect(calls.every(value=>new URLSearchParams(value).get('status')==='NOT_STARTED')).toBe(true);
 const search=page.getByLabel('Search tasks');await search.focus();releases();await expect(panel.locator('.task-table tbody tr')).toHaveCount(2);await expect(search).toBeFocused();expect(denied).toEqual([]);
});

test('Thai mobile paging errors keep the list usable without horizontal overflow',async({page})=>{
 await page.setViewportSize({width:320,height:800});const denied=await login(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();let later=0;
 await page.route('**/api/tasks?*',route=>{const cursor=new URL(route.request().url()).searchParams.get('cursor');if(!cursor)return route.fulfill({json:firstPage});later++;return later===1?route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic page failure'}}}):route.fulfill({json:secondPage});});
 await page.goto('/tasks?view=table');const panel=page.locator('.task-list-panel');await panel.getByRole('button',{name:'แสดงงานเพิ่ม',exact:true}).click();await expect(panel.getByRole('alert')).toContainText('Synthetic page failure');
 await expect(panel.getByRole('button',{name:'เริ่มใหม่จากหน้าแรก',exact:true})).toBeVisible();await page.screenshot({path:test.info().outputPath('task-page-mobile-retry.png')});await panel.getByRole('button',{name:'ลองโหลดหน้านี้อีกครั้ง',exact:true}).click();await expect(panel.locator('.mobile-task-title')).toHaveCount(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);const accessibility=await new AxeBuilder({page}).include('.task-list-panel').analyze();expect(accessibility.violations.filter(item=>item.impact==='serious'||item.impact==='critical')).toEqual([]);
 await page.screenshot({path:test.info().outputPath('task-page-mobile.png')});expect(denied).toEqual([]);
});

test('an expired cursor can restart the list without clearing filters',async({page})=>{
 const denied=await login(page);const calls:string[]=[];let restarting=false;
 await page.route('**/api/tasks?*',route=>{const url=new URL(route.request().url()),cursor=url.searchParams.get('cursor');calls.push(url.search);if(cursor)return route.fulfill({status:400,json:{error:{code:'SYNTHETIC',message:'Synthetic invalid cursor'}}});return route.fulfill({json:restarting?{items:[row('fresh')],total:1,nextCursor:null}:firstPage});});
 await page.goto('/tasks?view=table&status=NOT_STARTED');const panel=page.locator('.task-list-panel');await panel.getByRole('button',{name:'Show more tasks',exact:true}).click();await expect(panel.getByRole('alert')).toContainText('Synthetic invalid cursor');
 restarting=true;await panel.getByRole('button',{name:'Restart from first page',exact:true}).click();await expect(panel.locator('.desktop-task-table .task-title').filter({hasText:'Synthetic task fresh'})).toBeVisible();
 expect(new URLSearchParams(calls.at(-1)).has('cursor')).toBe(false);expect(new URLSearchParams(calls.at(-1)).get('status')).toBe('NOT_STARTED');expect(denied).toEqual([]);
});
