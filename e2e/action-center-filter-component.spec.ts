import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect,type Page} from '@playwright/test';
import type {ActionItem,ActionPage} from '../src/domain/action-center';
import {buildActionCenterRetry} from '../tests/support/build-action-center-retry';
import type {} from '../tests/support/action-center-retry-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{
 if(browserName!=='chromium')throw Error('Synthetic component test requires Chromium');
 mkdirSync(workerInfo.project.outputDir,{recursive:true});bundle=path.join(workerInfo.project.outputDir,`action-filter-${workerInfo.workerIndex}.js`);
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

const item:ActionItem={id:'A',kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:'Synthetic A',summary:'Synthetic review',entityId:'A',href:'/reviews'};
const counts={all:3,task:3,fte:0,governance:0,access:0};
const result=(items:ActionItem[],values=counts,nextCursor:string|null=null):ActionPage=>({items,counts:values,nextCursor});
const calls=(page:Page)=>page.evaluate(()=>window.__actionRetry.calls());
async function count(page:Page,n:number){await expect.poll(async()=>(await calls(page)).length).toBe(n);}
async function settle(page:Page,index:number,outcome:{page:ActionPage}|{error:string}){await page.evaluate(({index,outcome})=>window.__actionRetry.settle(index,outcome),{index,outcome});}
async function first(page:Page){await count(page,1);await settle(page,0,{page:result([item])});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();}
async function filteredEmpty(page:Page){await first(page);await page.getByRole('button',{name:/^FTE/}).click();await count(page,2);await settle(page,1,{page:result([])});}

test('a confirmed filtered zero explains the category and offers show all',async({page})=>{
 await filteredEmpty(page);await expect(page.getByRole('heading',{name:'No actions in this category'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Show all actions'})).toBeVisible();await expect(page.getByRole('heading',{name:'No actions need attention'})).toHaveCount(0);
});

test('clearing the category preserves query and fragment and returns keyboard focus',async({page})=>{
 await page.evaluate(()=>history.replaceState(null,'','/actions?keep=sample#context'));await filteredEmpty(page);
 expect(new URL(page.url()).searchParams.get('keep')).toBe('sample');expect(new URL(page.url()).hash).toBe('#context');
 const clear=page.getByRole('button',{name:'Show all actions'});await clear.focus();await page.keyboard.press('Enter');await count(page,3);
 const url=new URL(page.url());expect(url.searchParams.has('category')).toBe(false);expect(url.searchParams.get('keep')).toBe('sample');expect(url.hash).toBe('#context');
 await expect(page.getByRole('button',{name:/^All/})).toBeFocused();await settle(page,2,{page:result([item])});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();
});

test('clearing programmatically does not move focus from another control',async({page})=>{
 await filteredEmpty(page);const outside=page.getByRole('button',{name:'English',exact:true});await outside.focus();
 await page.getByRole('button',{name:'Show all actions'}).evaluate((button:HTMLButtonElement)=>button.click());await count(page,3);await expect(outside).toBeFocused();
});

test('an unfiltered confirmed zero retains the all-clear',async({page})=>{
 await count(page,1);await settle(page,0,{page:result([],{all:0,task:0,fte:0,governance:0,access:0})});
 await expect(page.getByRole('heading',{name:'No actions need attention'})).toBeVisible();await expect(page.getByRole('button',{name:'Show all actions'})).toHaveCount(0);
});

test('an empty page with a positive selected count does not claim zero',async({page})=>{
 await first(page);await page.getByRole('button',{name:/^FTE/}).click();await count(page,2);await settle(page,1,{page:result([],{...counts,fte:1})});
 await expect(page.getByRole('heading',{name:'No actions returned on this page'})).toBeVisible();await expect(page.getByRole('heading',{name:'No actions in this category'})).toHaveCount(0);
});

test('an empty response with another cursor does not claim a confirmed zero',async({page})=>{
 await first(page);await page.getByRole('button',{name:/^FTE/}).click();await count(page,2);await settle(page,1,{page:result([],counts,'cursor-next')});
 await expect(page.getByRole('heading',{name:'No actions returned on this page'})).toBeVisible();await expect(page.getByRole('button',{name:'Show more',exact:true})).toBeVisible();
});

test('loading and failed reads do not display a no-actions conclusion',async({page})=>{
 await count(page,1);await expect(page.getByRole('status')).toContainText('Loading actions');
 await expect(page.getByRole('heading',{name:/No actions/})).toHaveCount(0);await settle(page,0,{error:'Synthetic read failure'});
 await expect(page.getByRole('alert')).toContainText('Synthetic read failure');await expect(page.getByRole('heading',{name:/No actions/})).toHaveCount(0);
});

test('Thai filtered zero offers a localized clear action',async({page})=>{
 await filteredEmpty(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(page.getByRole('heading',{name:'ไม่มีรายการในหมวดนี้'})).toBeVisible();await expect(page.getByRole('button',{name:'แสดงรายการทั้งหมด'})).toBeVisible();
});

test('an unfiltered empty page with a positive count is not an all-clear',async({page})=>{
 await count(page,1);await settle(page,0,{page:result([],counts)});
 await expect(page.getByRole('heading',{name:'No actions returned on this page'})).toBeVisible();await expect(page.getByRole('heading',{name:'No actions need attention'})).toHaveCount(0);
});

test('missing counts do not produce a confirmed no-actions message',async({page})=>{
 await count(page,1);await settle(page,0,{page:{items:[],nextCursor:null} as unknown as ActionPage});
 await expect(page.getByRole('heading',{name:'No actions returned on this page'})).toBeVisible();await expect(page.getByRole('heading',{name:'No actions need attention'})).toHaveCount(0);
});

test('a late empty response does not describe a newer category',async({page})=>{
 await first(page);await page.getByRole('button',{name:/^FTE/}).click();await count(page,2);
 await page.getByRole('button',{name:/^Tasks/}).click();await count(page,3);expect((await calls(page))[1].aborted).toBe(true);
 await settle(page,1,{page:result([])});await expect(page.getByRole('heading',{name:/No actions/})).toHaveCount(0);
 await settle(page,2,{page:result([item])});await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();
});
