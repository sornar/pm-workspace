import {test,expect} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

test('closing Task Detail aborts an outstanding scoped FTE read',async({page})=>{
 await page.goto('/tasks');
 await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();
 const data=await page.request.get('/api/data');
 await expect(data).toBeOK();
 const workspace=await data.json();
 const taskId=workspace.data.tasks[0]?.id as string;
 expect(taskId).toBeTruthy();

 let started!:()=>void,release!:()=>void;
 const requested=new Promise<void>(resolve=>{started=resolve;});
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/fte/task?taskId=*',async route=>{
  if(new URL(route.request().url()).searchParams.get('taskId')!==taskId){await route.continue();return;}
  started();
  await held;
  await route.continue().catch(()=>{});
 });
 await page.goto('/tasks?task='+encodeURIComponent(taskId));
 const detail=page.getByRole('dialog',{name:'Task details'});
 await expect(detail).toBeVisible();
 await requested;
 const aborted=page.waitForEvent('requestfailed',{predicate:request=>
  new URL(request.url()).pathname==='/api/fte/task'&&new URL(request.url()).searchParams.get('taskId')===taskId,
  timeout:3000
 });
 await detail.locator('.dialog-header .icon-button').click();
 await expect(detail).toHaveCount(0);
 try{
  const failed=await aborted;
  expect(failed.failure()?.errorText).toMatch(/ERR_ABORTED|NS_BINDING_ABORTED/);
 }finally{release();}
});
