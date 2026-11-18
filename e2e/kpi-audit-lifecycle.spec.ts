import {test,expect} from '@playwright/test';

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
