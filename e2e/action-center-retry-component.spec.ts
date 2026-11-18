import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect,type Page} from '@playwright/test';
import type {ActionItem,ActionPage} from '../src/domain/action-center';
import {buildActionCenterRetry} from '../tests/support/build-action-center-retry';
import type {} from '../tests/support/action-center-retry-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw Error('Synthetic component test requires Chromium');
 mkdirSync(workerInfo.project.outputDir,{recursive:true});bundle=path.join(workerInfo.project.outputDir,`action-center-${workerInfo.workerIndex}.js`);
 await buildActionCenterRetry(bundle);
});
test.beforeEach(async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{
  const request=route.request();
  return request.url()==='http://synthetic.invalid/actions'&&request.method()==='GET'?route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}):route.abort();
 });
 await page.goto('http://synthetic.invalid/actions');await page.evaluate(()=>localStorage.setItem('pm-language','en'));await page.addScriptTag({path:bundle});
 if(!await page.evaluate(()=>Boolean(window.__actionRetry)))throw Error('Synthetic harness did not initialize: '+errors.join('; '));
 await page.evaluate(()=>window.__actionRetry.start());
});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__actionRetry?.dispose());});

const item=(id:string):ActionItem=>({id,kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:`Synthetic ${id}`,summary:'Synthetic review',entityId:id,href:'/reviews'});
const result=(ids:string[],nextCursor:string|null):ActionPage=>({items:ids.map(item),nextCursor,counts:{all:3,task:3,fte:0,governance:0,access:0}});
const calls=(page:Page)=>page.evaluate(()=>window.__actionRetry.calls());
async function count(page:Page,n:number){await expect.poll(async()=>(await calls(page)).length).toBe(n);}
async function settle(page:Page,index:number,outcome:{page:ActionPage}|{error:string}){await page.evaluate(({index,outcome})=>window.__actionRetry.settle(index,outcome),{index,outcome});}
async function first(page:Page){await count(page,1);await settle(page,0,{page:result(['A'],'cursor-A')});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();}
const cursor=(url:string)=>new URL(url,'http://synthetic.invalid').searchParams.get('cursor');

test('a failed later page retries the exact cursor without losing loaded rows',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await count(page,2);
 expect(cursor((await calls(page))[1].url)).toBe('cursor-A');await settle(page,1,{error:'Synthetic page failure'});
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();await expect(page.getByText('Showing 1 of 3 actions')).toBeVisible();
 await page.getByRole('button',{name:/^Retry/}).click();await count(page,3);
 expect(cursor((await calls(page))[2].url)).toBe('cursor-A');await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();
 await settle(page,2,{page:result(['A','B'],null)});
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toHaveCount(1);await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Show more',exact:true})).toHaveCount(0);
});

test('first-page failure retries from the beginning',async({page})=>{
 await count(page,1);await settle(page,0,{error:'Synthetic first failure'});await page.getByRole('button',{name:/^Retry/}).click();await count(page,2);
 expect(cursor((await calls(page))[1].url)).toBeNull();await settle(page,1,{page:result(['A'],null)});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();
});

test('repeated page failures retain the cursor and rows',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await settle(page,1,{error:'Synthetic page failure'});
 await page.getByRole('button',{name:/^Retry/}).click();await count(page,3);await settle(page,2,{error:'Synthetic second failure'});
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();await page.getByRole('button',{name:/^Retry/}).click();await count(page,4);
 expect(cursor((await calls(page))[3].url)).toBe('cursor-A');await settle(page,3,{page:result(['B'],null)});await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
});

test('synchronous duplicate clicks do not issue duplicate page requests',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click();});await count(page,2);
 await settle(page,1,{error:'Synthetic page failure'});await page.getByRole('button',{name:/^Retry/}).evaluate((button:HTMLButtonElement)=>{button.click();button.click();});await count(page,3);
 await settle(page,2,{page:result(['B'],null)});await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
});

test('an old page cannot replace a newer category after abort',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await count(page,2);
 await page.getByRole('button',{name:/^FTE/}).click();await count(page,3);expect((await calls(page))[1].aborted).toBe(true);
 await settle(page,1,{page:result(['STALE'],null)});await expect(page.getByRole('status')).toContainText('Loading actions');
 await settle(page,2,{page:result(['C'],null)});
 await expect(page.getByRole('heading',{name:'Synthetic C'})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic STALE'})).toHaveCount(0);
});

test('an empty final page leaves previously loaded rows visible',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await settle(page,1,{page:result([],null)});
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();await expect(page.getByRole('button',{name:'Show more',exact:true})).toHaveCount(0);
});

test('an explicit refresh replaces a pending page and ignores its later failure',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await count(page,2);
 await page.evaluate(()=>window.__actionRetry.refresh());await count(page,3);expect((await calls(page))[1].aborted).toBe(true);
 await settle(page,1,{error:'Synthetic stale failure'});await expect(page.getByRole('status')).toContainText('Loading actions');
 await settle(page,2,{page:result(['C'],null)});await expect(page.getByRole('heading',{name:'Synthetic C'})).toBeVisible();await expect(page.getByRole('alert')).toHaveCount(0);
});

test('keyboard focus returns to the status when a paging control disappears',async({page})=>{
 await first(page);const more=page.getByRole('button',{name:'Show more',exact:true});await more.focus();await page.keyboard.press('Enter');
 await settle(page,1,{error:'Synthetic page failure'});const status=page.getByRole('status');await expect(status).toBeFocused();
 const retry=page.getByRole('button',{name:'Retry loading more actions'});await retry.focus();await page.keyboard.press('Enter');await expect(status).toBeFocused();
 await settle(page,2,{page:result(['B'],null)});await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
});

test('Thai later-page failure retains the first row and retries its cursor',async({page})=>{
 await first(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await page.getByRole('button',{name:'แสดงเพิ่ม',exact:true}).click();
 await settle(page,1,{error:'Synthetic page failure'});await expect(page.getByText('โหลดรายการเพิ่มเติมไม่สำเร็จ รายการที่โหลดแล้วยังคงแสดงอยู่:',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'ลองโหลดรายการเพิ่มเติมอีกครั้ง'}).click();await count(page,3);expect(cursor((await calls(page))[2].url)).toBe('cursor-A');
 await settle(page,2,{page:result(['B'],null)});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
});

test('a failure with an empty message still offers the same page retry',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await settle(page,1,{error:''});
 await expect(page.getByRole('alert')).toContainText('Could not load actions');await page.getByRole('button',{name:'Retry loading more actions'}).click();await count(page,3);
 expect(cursor((await calls(page))[2].url)).toBe('cursor-A');await settle(page,2,{page:result(['B'],null)});await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
});

test('a paging failure does not move focus when the user moved elsewhere',async({page})=>{
 await first(page);const more=page.getByRole('button',{name:'Show more',exact:true});await more.focus();await page.keyboard.press('Enter');
 const outside=page.getByRole('button',{name:'English',exact:true});await outside.focus();await settle(page,1,{error:'Synthetic page failure'});await expect(outside).toBeFocused();
});

test('the user can explicitly reload the first page after a persistent cursor failure',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await settle(page,1,{error:'Synthetic cursor expired'});
 await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();const reload=page.getByRole('button',{name:'Reload all actions'});await reload.focus();await page.keyboard.press('Enter');
 await count(page,3);expect(cursor((await calls(page))[2].url)).toBeNull();await expect(page.getByRole('status')).toBeFocused();
 await settle(page,2,{page:result(['C'],null)});await expect(page.getByRole('heading',{name:'Synthetic C'})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic A'})).toHaveCount(0);
});

test('a late old page cannot replace a newer category after it has loaded',async({page})=>{
 await first(page);await page.getByRole('button',{name:'Show more',exact:true}).click();await count(page,2);
 await page.getByRole('button',{name:/^FTE/}).click();await count(page,3);await settle(page,2,{page:result(['C'],null)});
 await settle(page,1,{page:result(['STALE'],null)});await expect(page.getByRole('heading',{name:'Synthetic C'})).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic STALE'})).toHaveCount(0);
});
