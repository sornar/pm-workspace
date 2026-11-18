import {test,expect,type BrowserContext,type Page} from '@playwright/test';

test.setTimeout(90_000);
function demoOrigin(){const baseURL=test.info().project.use.baseURL;if(!baseURL)throw Error('A loopback demo baseURL is required');const url=new URL(baseURL);if(url.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password)throw Error('A loopback demo baseURL is required');return url.origin;}
async function isolate(context:BrowserContext,commands:string[]){await context.route('**/*',async route=>{const request=route.request(),url=new URL(request.url()),local=url.origin===demoOrigin(),auth=local&&['/api/auth/demo','/api/auth/logout'].includes(url.pathname)&&request.method()==='POST';if(local&&url.pathname==='/api/commands'&&request.method()==='POST'){commands.push(request.postDataJSON()?.command?.type??'unknown');await route.abort('blockedbyclient');return;}if(!local||url.pathname.startsWith('/api/internal/')||(!['GET','HEAD'].includes(request.method())&&!auth)){await route.abort('blockedbyclient');return;}await route.continue();});}
async function login(page:Page){await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');}

test('Bounded denial keeps details hidden after a failed read and restores the owner note only after success',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);let failRead=false,posts=0;
 await page.route('**/api/task-detail?*',route=>failRead?route.fulfill({status:503,json:{error:{code:'SYNTHETIC_READ_FAILURE',message:'Synthetic unavailable'}}}):route.continue());
 await page.route('**/api/commands',async route=>{posts++;failRead=true;await route.fulfill({status:403,json:{error:{code:'SYNTHETIC_DENIAL',message:'Synthetic denied',outcome:'not_committed'}}});});
 await login(page);await page.goto('/?task=demo_task_03');const dialog=page.getByRole('dialog').filter({has:page.locator('.note-form')});
 await expect(dialog).toBeVisible();await dialog.locator('.note-form textarea').fill('Owner note after failed read');
 const failed=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/task-detail'&&r.status()===503);await dialog.locator('.note-form button').click();await failed;
 await expect(dialog).toHaveCount(0);await expect(page.getByText('Owner note after failed read',{exact:true})).toHaveCount(0);
 failRead=false;const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/task-detail'&&r.status()===200);await page.getByRole('button',{name:/รีเฟรช|Refresh/}).first().click();await fresh;
 await expect(dialog).toBeVisible();await expect(dialog.locator('.note-form textarea')).toHaveValue('Owner note after failed read');expect(posts).toBe(1);expect(blocked).toEqual([]);
});

test('Bounded denial from an old task cannot invalidate a newer task',async({page,context})=>{
 const blocked:string[]=[];await isolate(context,blocked);let release:()=>void=()=>{},arrived:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{arrived=resolve;});let posts=0;
 await page.route('**/api/commands',async route=>{posts++;arrived();await gate;await route.fulfill({status:403,json:{error:{code:'SYNTHETIC_OLD_DENIAL',message:'Synthetic old denial',outcome:'not_committed'}}});});
 try{
  await login(page);await page.goto('/?task=demo_task_03');const dialog=page.getByRole('dialog').filter({has:page.locator('.note-form')});await expect(dialog).toBeVisible();
  await dialog.locator('.note-form textarea').fill('Old task unsent');await dialog.locator('.note-form button').click();await started;
  const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/task-detail'&&new URL(r.url()).searchParams.get('taskId')==='demo_task_01'&&r.status()===200);
  await page.evaluate(()=>window.history.pushState(null,'','/?task=demo_task_01'));const body=await (await fresh).json();await expect(dialog).toContainText(body.task.title);
  await dialog.locator('.note-form textarea').fill('New task unsent');const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/commands'&&r.status()===403);release();await reply;
  await expect(dialog).toContainText(body.task.title);await expect(dialog.locator('.note-form textarea')).toHaveValue('New task unsent');expect(posts).toBe(1);expect(blocked).toEqual([]);
 }finally{release();}
});

test('Bounded denial after an unknown attempt keeps the original request ID through revalidation',async({page,context})=>{
 const blocked:string[]=[],sent:Array<{requestId:string;command:{type:string;message:string}}>=[];await isolate(context,blocked);
 await page.route('**/api/commands',async route=>{sent.push(route.request().postDataJSON());if(sent.length===1){await route.fulfill({status:409,json:{error:{code:'SYNTHETIC_UNKNOWN',message:'Synthetic unknown',outcome:'unknown'}}});return;}await route.fulfill({status:403,json:{error:{code:'SYNTHETIC_DENIAL',message:'Synthetic denied',outcome:'not_committed'}}});});
 await login(page);await page.goto('/?task=demo_task_03');const dialog=page.getByRole('dialog').filter({has:page.locator('.note-form')}),note=dialog.locator('.note-form textarea');await note.fill('Original uncertain note');await dialog.locator('.note-form button').click();
 const retry=dialog.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'});await expect(retry).toBeVisible();await note.fill('Newer unsent note');
 const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/task-detail'&&r.status()===200);await retry.click();await fresh;
 await expect(dialog).toBeVisible();await expect(dialog.locator('.note-form textarea')).toHaveValue('Newer unsent note');await expect(dialog.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง'})).toBeVisible();
 expect(sent).toHaveLength(2);expect(sent[1]).toEqual(sent[0]);expect(sent[0].command).toMatchObject({type:'ADD_UPDATE',message:'Original uncertain note'});expect(blocked).toEqual([]);
});
