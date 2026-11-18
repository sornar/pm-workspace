import path from 'node:path';
import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type {ActionItem,ActionPage} from '../src/domain/action-center';

const item:ActionItem={id:'A',kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:'Synthetic A',summary:'Synthetic review',entityId:'A',href:'/reviews'};
const result=(filtered:boolean):ActionPage=>({items:filtered?[]:[item],nextCursor:null,counts:{all:3,task:3,fte:0,governance:0,access:0}});

for(const {language,width} of [{language:'en',width:1280},{language:'th',width:320}] as const){
 test(`Action Center explains a filtered empty state at ${width}px in ${language}`,async({page})=>{
  const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo URL required');
  const base=new URL(baseURL);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
  const denied:string[]=[],pageErrors:string[]=[];page.on('pageerror',error=>pageErrors.push(error.message));
  await page.routeWebSocket('**/*',socket=>socket.close());
  await page.route('**/*',route=>{
   const request=route.request(),url=new URL(request.url());
   const allowed=url.origin===base.origin&&(request.method()==='GET'||url.pathname==='/api/auth/demo'&&request.method()==='POST');
   if(allowed)return route.fallback();denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();
  });
  await page.route('**/api/actions?*',route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected actions request');return route.abort();}
   return route.fulfill({status:200,json:result(url.searchParams.get('category')==='fte')});
  });
  await page.addInitScript(value=>localStorage.setItem('pm-language',value),language);await page.setViewportSize({width,height:800});
  await page.goto('/actions?keep=sample#context');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();await page.getByRole('button',{name:/^FTE/}).click();
  await expect(page.getByRole('heading',{name:language==='th'?'ไม่มีรายการในหมวดนี้':'No actions in this category'})).toBeVisible();
  const url=new URL(page.url());expect(url.searchParams.get('keep')).toBe('sample');expect(url.searchParams.get('category')).toBe('fte');expect(url.hash).toBe('#context');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const accessibility=await new AxeBuilder({page}).include('.action-center').analyze();
  expect(accessibility.violations.filter(row=>row.impact==='critical'||row.impact==='serious')).toEqual([]);
  if(process.env.ACTION_RETRY_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.ACTION_RETRY_SCREENSHOT_DIR,`action-filter-${width}-${language}.png`),animations:'disabled'});
  const clear=page.getByRole('button',{name:language==='th'?'แสดงรายการทั้งหมด':'Show all actions',exact:true});await clear.focus();await page.keyboard.press('Enter');
  await expect(page.locator('.action-center-filters button').first()).toBeFocused();await expect(page.getByRole('heading',{name:'Synthetic A'})).toBeVisible();
  const cleared=new URL(page.url());expect(cleared.searchParams.has('category')).toBe(false);expect(cleared.searchParams.get('keep')).toBe('sample');expect(cleared.hash).toBe('#context');
  expect(denied).toEqual([]);expect(pageErrors).toEqual([]);
 });
}
