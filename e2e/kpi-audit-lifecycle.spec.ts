import {test,expect} from '@playwright/test';
import {readDemoAccess,withPreparedDemoScope} from './support/demo-access-scope';

test('leaving KPI audit aborts its pending page read',async({page})=>{
 test.setTimeout(60000);
 await page.goto('/',{waitUntil:'domcontentloaded'});
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.goto('/activity',{waitUntil:'domcontentloaded'});
 await expect(page.getByRole('button',{name:'KPI audit & imports',exact:true})).toBeVisible();

 let started!:()=>void,release!:()=>void;
 const readStarted=new Promise<void>(resolve=>{started=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/kpi/audit?*',async route=>{
  if(new URL(route.request().url()).searchParams.get('offset')!=='0')return route.continue();
  started();await held;await route.continue().catch(()=>{});
 });
 await page.getByRole('button',{name:'KPI audit & imports',exact:true}).click();
 await readStarted;
 try{
  const failed=page.waitForEvent('requestfailed',{predicate:request=>
   new URL(request.url()).pathname==='/api/kpi/audit'&&new URL(request.url()).searchParams.get('offset')==='0',
   timeout:4500
  });
  await page.getByRole('button',{name:'PM activity',exact:true}).click();
  await expect(page.getByRole('button',{name:'PM activity',exact:true})).toHaveClass(/primary/);
  const request=await failed;
  expect(request.failure()?.errorText).toMatch(/ERR_ABORTED|NS_BINDING_ABORTED/);
 }finally{release();}
});

test('KPI audit preserves page offsets and refresh resets the page',async({page})=>{
 test.setTimeout(60000);
 await page.goto('/',{waitUntil:'domcontentloaded'});
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.goto('/activity',{waitUntil:'domcontentloaded'});

 const offsets:number[]=[];
 await page.route('**/api/kpi/audit?*',async route=>{
  const offset=Number(new URL(route.request().url()).searchParams.get('offset'));
  offsets.push(offset);
  const entries=Array.from({length:offset===0?100:1},(_,index)=>({
   id:`audit-${offset+index}`,actorId:'pm',actorName:'Test PM',action:'UPDATE',
   kpiId:offset+index+1,createdAt:'2026-09-14T03:04:05.000Z',before:null,after:{}
  }));
  await route.fulfill({json:entries});
 });
 await page.getByRole('button',{name:'KPI audit & imports',exact:true}).click();
 const audit=page.locator('summary').filter({hasText:'Test PM'});
 await expect(audit).toHaveCount(100);
 expect(offsets.length).toBeGreaterThan(0);
 expect(offsets.every(offset=>offset===0)).toBe(true);
 const initialRequests=offsets.length;
 await page.getByRole('button',{name:'Load more',exact:true}).click();
 await expect(audit).toHaveCount(101);
 expect(offsets.slice(initialRequests)).toEqual([100]);
 await page.locator('section.activity-tracking').getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(audit).toHaveCount(100);
 expect(offsets.slice(initialRequests)).toEqual([100,0]);
});

test('KPI audit follows the current Workspace Admin scope after refresh',async({page,browser,baseURL})=>{
 test.setTimeout(90_000);
 const origin=new URL(baseURL??'about:blank');
 if(origin.protocol!=='http:'||!['127.0.0.1','localhost'].includes(origin.hostname))throw Error('Loopback demo URL required');
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.settings-stack')).toBeVisible();
 const baseline=(await readDemoAccess(page)).access;
 const context=await browser.newContext({baseURL:origin.origin,viewport:{width:390,height:844},serviceWorkers:'block'});
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin.origin?route.fallback():route.abort());
 try {
  await withPreparedDemoScope(page,async enableEnforced=>{
   const member=await context.newPage();
   await member.goto('/activity');
   await member.getByRole('button',{name:/Mali · Demo/}).click();
   const audit=member.getByRole('button',{name:'KPI audit & imports',exact:true});
   await audit.click();
   await expect(audit).toHaveAttribute('aria-pressed','true');
   await expect(member.getByRole('heading',{name:'KPI audit trail',exact:true})).toBeVisible();

   await enableEnforced();
   await member.locator('.page-actions').getByRole('button',{name:'Refresh',exact:true}).click();
   await expect(member.locator('section.activity-tracking').getByRole('heading',{name:'Activity log',exact:true})).toBeVisible();
   await expect(audit).toHaveCount(0);
   await expect(member.getByRole('heading',{name:'KPI audit trail',exact:true})).toHaveCount(0);
   expect((await member.request.get('/api/kpi/audit?offset=0')).status()).toBe(403);

   await page.goto('/activity');
   await page.getByRole('button',{name:'KPI audit & imports',exact:true}).click();
   await expect(page.getByRole('heading',{name:'KPI audit trail',exact:true})).toBeVisible();
   expect((await page.request.get('/api/kpi/audit?offset=0')).status()).toBe(200);
  });
  const restored=(await readDemoAccess(page)).access;
  expect(restored.mode).toBe(baseline.mode);
  expect(restored.preflight).toEqual(baseline.preflight);
 } finally {
  await context.close();
 }
});
