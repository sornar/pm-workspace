import path from 'node:path';
import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type {ActionItem,ActionPage} from '../src/domain/action-center';

const item=(id:string):ActionItem=>({id,kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:`Synthetic ${id}`,summary:'Synthetic review',entityId:id,href:'/reviews'});
const result=(ids:string[],nextCursor:string|null):ActionPage=>({items:ids.map(item),nextCursor,counts:{all:3,task:3,fte:0,governance:0,access:0}});

for(const {language,width} of [{language:'en',width:1280},{language:'th',width:320}] as const){
 test(`Action Center retains rows during a failed page retry at ${width}px in ${language}`,async({page})=>{
  const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('Loopback demo URL required');
  const base=new URL(baseURL);if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
  const denied:string[]=[],pageErrors:string[]=[],cursors:string[]=[];page.on('pageerror',error=>pageErrors.push(error.message));
  let releaseFirst!:()=>void;const held=new Promise<void>(resolve=>{releaseFirst=resolve;});
  await page.routeWebSocket('**/*',socket=>socket.close());
  await page.route('**/*',route=>{
   const request=route.request(),url=new URL(request.url());
   const allowed=url.origin===base.origin&&(request.method()==='GET'||url.pathname==='/api/auth/demo'&&request.method()==='POST');
   if(allowed)return route.fallback();denied.push(`${request.method()} ${url.origin}${url.pathname}`);return route.abort();
  });
  await page.route('**/api/actions?*',async route=>{
   const request=route.request(),url=new URL(request.url());
   if(url.origin!==base.origin||request.method()!=='GET'){denied.push('Unexpected actions request');return route.abort();}
   const cursor=url.searchParams.get('cursor');
   if(!cursor)return route.fulfill({status:200,json:result(['A'],'cursor-A')});
   cursors.push(cursor);
   if(cursors.length===1){await held;return route.fulfill({status:503,json:{error:{code:'SYNTHETIC_FAILURE',message:'Synthetic page failure'}}});}
   return route.fulfill({status:200,json:result(['A','B'],null)});
  });
  await page.addInitScript(value=>localStorage.setItem('pm-language',value),language);await page.setViewportSize({width,height:800});
  await page.goto('/actions');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  const first=page.getByRole('heading',{name:'Synthetic A'});await expect(first).toBeVisible();
  const more=page.getByRole('button',{name:language==='th'?'แสดงเพิ่ม':'Show more',exact:true});await more.focus();await page.keyboard.press('Enter');
  try{
   await expect(more).toHaveAttribute('aria-disabled','true');await expect.poll(()=>cursors.length).toBe(1);expect(Number(await more.evaluate(element=>getComputedStyle(element).opacity))).toBeLessThan(1);
   await page.keyboard.press('Enter');expect(cursors).toEqual(['cursor-A']);
  }
  finally{releaseFirst();}
  const alert=page.locator('.action-center [role="alert"]');await expect(alert).toContainText('Synthetic page failure');await expect(first).toBeVisible();
  const retry=page.getByRole('button',{name:language==='th'?'ลองโหลดรายการเพิ่มเติมอีกครั้ง':'Retry loading more actions',exact:true});await expect(retry).toBeVisible();
  await expect(page.locator('.action-center [role="status"]')).toBeFocused();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const accessibility=await new AxeBuilder({page}).include('.action-center').analyze();
  expect(accessibility.violations.filter(row=>row.impact==='critical'||row.impact==='serious')).toEqual([]);
  if(process.env.ACTION_RETRY_SCREENSHOT_DIR)await page.screenshot({path:path.join(process.env.ACTION_RETRY_SCREENSHOT_DIR,`action-retry-${width}-${language}.png`),animations:'disabled'});
  await retry.focus();await page.keyboard.press('Enter');await expect(first).toBeVisible();await expect(page.getByRole('heading',{name:'Synthetic B'})).toBeVisible();
  expect(cursors).toEqual(['cursor-A','cursor-A']);expect(denied).toEqual([]);expect(pageErrors).toEqual([]);
 });
}
