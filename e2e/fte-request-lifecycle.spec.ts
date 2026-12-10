import {test,expect} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

test('leaving FTE Requests aborts its pending scoped read',async({page})=>{
 await page.goto('/');
 await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();

 let signalStarted!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{signalStarted=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/fte/requests?**',async route=>{
  if(new URL(route.request().url()).searchParams.get('weekStart')!=='2026-09-14')return route.continue();
  signalStarted();
  await held;
  await route.continue().catch(()=>{});
 });
 await page.goto('/fte?section=requests&week=2026-09-14');
 await expect(page.getByRole('heading',{name:'FTE Requests',exact:true})).toBeVisible();
 await started;
 try{
  const aborted=page.waitForEvent('requestfailed',{predicate:request=>
   new URL(request.url()).pathname==='/api/fte/requests'&&new URL(request.url()).searchParams.get('weekStart')==='2026-09-14',
   timeout:4000
  });
  await page.getByRole('button',{name:'Reviews',exact:true}).click();
  await expect(page.getByRole('heading',{name:'FTE Reviews',exact:true})).toBeVisible();
  const request=await aborted;
  expect(request.failure()?.errorText).toMatch(/ERR_ABORTED|NS_BINDING_ABORTED/);
 }finally{release();}
});
