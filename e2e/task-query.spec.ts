import {test,expect,type Page} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

async function login(page:Page){
 await page.goto('/tasks');
 await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();
}

const taskRow=(i:number)=>({
 id:`paged-${i}`,title:`Paged task ${i}`,description:'',workstream:'MASTER_DATA',projectId:'',ownerId:'demo_pm',
 priority:'NORMAL',plannedStartDate:'',dueDate:'2026-09-30',status:'NOT_STARTED',requiresReview:false,
 workType:'BAU',estimatedHours:1,version:1,createdBy:'demo_pm',
 createdAt:'2026-09-19T00:00:00.000Z',updatedAt:'2026-09-19T00:00:00.000Z'
});

test('table mode uses server total and loads the next page without changing filters',async({page})=>{
 await login(page);
 const calls:string[]=[];
 await page.route('**/api/tasks?**',async route=>{
  const url=new URL(route.request().url()),cursor=url.searchParams.get('cursor');calls.push(url.search);
  const start=cursor?50:0,count=cursor?5:50;
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
   items:Array.from({length:count},(_,i)=>taskRow(start+i)),total:55,nextCursor:cursor?null:'paged-49'
  })});
 });
 await page.goto('/tasks?view=table&status=NOT_STARTED');
 await expect(page.locator('.result-count')).toContainText('55');
 const before=await page.locator('.task-table tbody tr').count();
 expect(before).toBe(50);
 await page.getByRole('button',{name:'Show more tasks',exact:true}).click();
 await expect(page.locator('.task-table tbody tr')).toHaveCount(55);
 expect(calls.some(value=>value.includes('status=NOT_STARTED'))).toBe(true);
 expect(calls.some(value=>value.includes('cursor=paged-49'))).toBe(true);
});

test('superseded task reads are aborted and table errors are retryable without breaking Board',async({page})=>{
 await login(page);
 let calls=0;
 await page.route('**/api/tasks?**',async route=>{
  calls++;
  const url=new URL(route.request().url()),status=url.searchParams.get('status');
  if(status==='BLOCKED')await new Promise(resolve=>setTimeout(resolve,250));
  if(status==='DONE')return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:{code:'INTERNAL',message:'temporary'}})});
  return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[taskRow(calls)],total:1,nextCursor:null})});
 });
 await page.goto('/tasks?view=table');
 const status=page.getByLabel('Filter status');
 await status.selectOption('BLOCKED');
 await status.selectOption('DONE');
 await expect(page.locator('.error-banner[role="alert"]')).toContainText('temporary');
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Board view',exact:true}).click();
 await expect(page.locator('.board').first()).toBeVisible();
});

test('saved filters reset the first server page while task deep links still open aggregate detail',async({page},testInfo)=>{
 const viewName='Overdue compatibility '+testInfo.repeatEachIndex;
 await login(page);
 await page.goto('/tasks?queue=overdue');
 await page.getByRole('button',{name:'Save current view'}).click();
 await page.getByLabel('View name').fill(viewName);
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Save current view'})).toHaveCount(0);
 const workspace=await (await page.request.get('/api/data')).json();
 const taskId=workspace.data.tasks[0].id as string;
 const calls:string[]=[];
 await page.route('**/api/tasks?**',async route=>{
  const url=new URL(route.request().url());calls.push(url.search);
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[],total:0,nextCursor:null})});
 });
 await page.goto(`/tasks?queue=overdue&task=${encodeURIComponent(taskId)}`);
 const detail=page.getByRole('dialog',{name:/Task details|รายละเอียดงาน/});
 await expect(detail).toBeVisible();
 await detail.locator('.dialog-header .icon-button').click();
 await expect(detail).toHaveCount(0);
 await page.getByLabel('Filter status').selectOption('DONE');
 await expect.poll(()=>calls.at(-1)??'').toContain('status=DONE');
 await page.getByRole('button',{name:'Saved views'}).click();
 const beforeRestore=calls.length;
 await page.getByRole('button',{name:viewName,exact:true}).click();
 await expect(page).toHaveURL(/queue=overdue/);
 await expect(page).not.toHaveURL(/task=/);
 await expect(page).not.toHaveURL(/status=/);
 await expect.poll(()=>calls.slice(beforeRestore).at(-1)??'').toContain('queue=overdue');
 expect(calls.at(-1)).not.toContain('status=');
 expect(calls.at(-1)).not.toContain('cursor=');
 expect(calls.every(value=>!value.includes('task='))).toBe(true);
});

test('mobile Member sees the first task and primary controls without scrolling in Thai and English',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/tasks');await page.getByRole('button',{name:/Mali · Demo/}).click();
 await expect(page.getByLabel('Search tasks')).toBeVisible();
 await expect(page.getByLabel('Filter status')).toBeVisible();
 await expect(page.locator('.mobile-task-title').first()).toBeInViewport({ratio:1});
 await expect(page.getByRole('button',{name:'Views and transfer',exact:true})).toHaveAttribute('aria-expanded','false');
 await expect(page.getByRole('button',{name:'Import',exact:true})).not.toBeVisible();
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(page.getByLabel('ค้นหางาน')).toBeVisible();
 await expect(page.locator('.mobile-task-title').first()).toBeInViewport({ratio:1});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('mobile advanced filters, saved view and import preview survive disclosure, reload and back',async({page})=>{
 await page.setViewportSize({width:390,height:844});await login(page);
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await page.locator('.advanced-filters select').first().selectOption('HIGH');
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await expect(page.getByLabel('Active filters')).toContainText('High');
 const tools=page.getByRole('button',{name:'Views and transfer',exact:true});
 await tools.focus();await page.keyboard.press('Enter');
 await expect(tools).toHaveAttribute('aria-expanded','true');
 await page.getByRole('button',{name:'Save current view',exact:true}).click();
 await page.getByLabel('View name').fill('Mobile high priority');
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Save current view'})).toHaveCount(0);
 await page.getByRole('button',{name:'Import',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Import data',exact:true});
 await dialog.locator('input[type=file]').setInputFiles({name:'mobile-preview.csv',mimeType:'text/csv',buffer:Buffer.from('title,ownerId,workstream\nMobile pending preview,demo_pm,MASTER_DATA')});
 await expect(dialog).toContainText('Mobile pending preview');
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await tools.click();await expect(tools).toHaveAttribute('aria-expanded','false');
 await page.reload();await expect(page.getByLabel('Active filters')).toContainText('High');
 await page.getByRole('button',{name:'Views and transfer',exact:true}).click();
 await page.getByRole('button',{name:'Import / resume',exact:true}).click();
 await expect(dialog).toContainText('Mobile pending preview');
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await page.getByRole('button',{name:'Saved views',exact:true}).click();
 await page.getByRole('button',{name:'Mobile high priority',exact:true}).click();
 await expect(page).toHaveURL(/priority=HIGH/);
 await page.goto('/projects');await page.goBack();
 await expect(page).toHaveURL(/\/tasks\?priority=HIGH/);
 await expect(page.getByLabel('Active filters')).toContainText('High');
 const commands=await page.request.get('/api/data');expect(commands.ok()).toBe(true);
 const body=await commands.json();expect(body.data.tasks.some((task:{title:string})=>task.title==='Mobile pending preview')).toBe(false);
});
