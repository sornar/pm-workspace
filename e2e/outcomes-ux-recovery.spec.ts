import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
}
const item=(id:number)=>({kpiId:id,kpi:{id,name:'Synthetic '+id,teamId:'synthetic',workstreamId:null,target:100,actual:50,unit:'%',ratingGrade:3},availability:'AVAILABLE',links:[],delivery:{linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0}});
const pageBody=(items:unknown[],total:number,nextCursor:string|null)=>({items,total,nextCursor});
const outage={error:{code:'DEPENDENCY_UNAVAILABLE',message:'Temporary outcome outage'}};

test('initial outage is not zero; retry can confirm a true or filtered empty',async({page})=>{
 await login(page);let fail=true;
 await page.route('**/api/outcomes?**',async route=>{
  if(route.request().method()!=='GET')return route.fallback();
  await route.fulfill({status:fail?503:200,json:fail?outage:pageBody([],0,null)});
 });
 await page.goto('/outcomes');
 const portfolio=page.getByRole('region',{name:'Outcome Portfolio',exact:true});
 await expect(portfolio.getByRole('alert')).toContainText('Temporary outcome outage');
 await expect(portfolio.getByRole('status')).toHaveText('Outcome count unavailable');
 await expect(portfolio.getByText('No outcomes',{exact:true})).toHaveCount(0);
 fail=false;await portfolio.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(portfolio.getByText('No outcomes',{exact:true})).toBeVisible();
 await portfolio.getByRole('searchbox',{name:'Search outcomes'}).fill('missing');
 await expect(portfolio.getByText('No outcomes match these filters',{exact:true})).toBeVisible();
});

test('failed page retains items and retries its cursor only once concurrently',async({page})=>{
 await login(page);const cursors:string[]=[];let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/outcomes?**',async route=>{
  if(route.request().method()!=='GET')return route.fallback();
  const cursor=new URL(route.request().url()).searchParams.get('cursor')??'';cursors.push(cursor);
  if(!cursor)return route.fulfill({json:pageBody([item(1)],2,'kpi:1')});
  if(cursors.filter(value=>value==='kpi:1').length===1)return route.fulfill({status:503,json:outage});
  await gate;await route.fulfill({json:pageBody([item(2)],2,null)}).catch(()=>{});
 });
 try{
  await page.goto('/outcomes');
  const portfolio=page.getByRole('region',{name:'Outcome Portfolio',exact:true});
  await expect(page.getByTestId('outcome-1')).toBeVisible();
  const more=page.getByRole('button',{name:'Show more outcomes'});
  await more.focus();await page.keyboard.press('Enter');
  await expect(portfolio.getByRole('alert')).toContainText('Temporary outcome outage');
  await expect(page.getByTestId('outcome-1')).toBeVisible();
  await expect(portfolio.getByRole('status')).toBeFocused();
  const retry=page.getByRole('button',{name:'Retry loading more outcomes'});
  await expect(retry).toBeVisible({timeout:8000});
  await retry.focus();
  await retry.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  await expect(portfolio.getByRole('status')).toBeFocused();
  await expect.poll(()=>cursors.filter(value=>value==='kpi:1').length).toBe(2);
  release();await expect(page.getByTestId('outcome-2')).toBeVisible();
  expect(cursors.filter(value=>value==='kpi:1')).toEqual(['kpi:1','kpi:1']);
  await expect(page.getByTestId('outcome-1')).toHaveCount(1);
  await expect(page.getByRole('button',{name:'Show more outcomes'})).toHaveCount(0);
 }finally{release();}
});

test('changing filters and switching back cannot show an old pending response',async({page})=>{
 await login(page);let first=true,release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 let markFinished!:()=>void;const finished=new Promise<void>(resolve=>{markFinished=resolve;});
 const seen:string[]=[];
 await page.route('**/api/outcomes?**',async route=>{
  if(route.request().method()!=='GET')return route.fallback();
  const search=new URL(route.request().url()).searchParams.get('search')??'';seen.push(search);
  if(first){first=false;try{await gate;await route.fulfill({json:pageBody([item(1)],1,null)}).catch(()=>{});}finally{markFinished();}return;}
  await route.fulfill({json:pageBody([item(search?2:3)],1,null)}).catch(()=>{});
 });
 try{
  await page.goto('/outcomes',{waitUntil:'domcontentloaded'});
  await expect.poll(()=>seen.length).toBeGreaterThan(0);
  const search=page.getByRole('searchbox',{name:'Search outcomes'});
  await search.fill('new');await expect(page.getByTestId('outcome-2')).toBeVisible();
  await search.fill('');await expect(page.getByTestId('outcome-3')).toBeVisible();
  release();await finished;await expect(page.getByTestId('outcome-1')).toHaveCount(0);
  await expect(page.getByTestId('outcome-3')).toBeVisible();
 }finally{release();}
});

test('empty error messages remain actionable and first-page retry is deduplicated',async({page})=>{
 await login(page);let retryRequests=0,failInitial=true,release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/outcomes?**',async route=>{
  if(route.request().method()!=='GET')return route.fallback();
  if(failInitial)return route.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:''}}}).catch(()=>{});
  retryRequests++;
  await gate;await route.fulfill({json:pageBody([],0,null)}).catch(()=>{});
 });
 try{
  await page.goto('/outcomes');
  const portfolio=page.getByRole('region',{name:'Outcome Portfolio',exact:true});
  await expect(portfolio.getByRole('alert')).toContainText('Could not load outcomes');
  const retry=portfolio.getByRole('button',{name:'Retry',exact:true});
  failInitial=false;
  await retry.focus();await retry.evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  await expect.poll(()=>retryRequests).toBe(1);
  release();await expect(portfolio.getByText('No outcomes',{exact:true})).toBeVisible();
  expect(retryRequests).toBe(1);
 }finally{release();}
});

test('an empty initial cursor page does not claim the whole portfolio is empty',async({page})=>{
 await login(page);
 await page.route('**/api/outcomes?**',route=>route.fulfill({json:pageBody([],5,null)}));
 await page.goto('/outcomes?cursor=kpi%3A1');
 const portfolio=page.getByRole('region',{name:'Outcome Portfolio',exact:true});
 await expect(portfolio.getByText('No outcomes on this page',{exact:true})).toBeVisible();
 await expect(portfolio.getByRole('status')).toContainText('5');
});
