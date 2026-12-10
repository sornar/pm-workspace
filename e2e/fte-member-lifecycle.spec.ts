import {test,expect} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

test('closing FTE member detail aborts its pending scoped read',async({page})=>{
 await page.goto('/');
 await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.goto('/fte');
 const table=page.getByRole('table',{name:'Member Capacity',exact:true});
 await expect(table).toBeVisible();

 let signalStarted!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{signalStarted=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/fte/member?**',async route=>{
  if(new URL(route.request().url()).searchParams.get('memberId')!=='demo_pm')return route.continue();
  signalStarted();
  await held;
  await route.continue().catch(()=>{});
 });
 await table.getByRole('button',{name:'Pakkad · Demo PM',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'FTE member detail',exact:true});
 await expect(dialog).toBeVisible();
 await started;
 try{
  const aborted=page.waitForEvent('requestfailed',{predicate:request=>
   new URL(request.url()).pathname==='/api/fte/member'&&new URL(request.url()).searchParams.get('memberId')==='demo_pm',timeout:4500
  });
  await dialog.getByRole('button',{name:'Close FTE member detail',exact:true}).click();
  await expect(dialog).not.toBeVisible();
  const request=await aborted;
  expect(request.failure()?.errorText).toMatch(/ERR_ABORTED|NS_BINDING_ABORTED/);
 }finally{release();}
});
