import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}
async function draftKey(page:Page){const {session}=await(await page.request.get('/api/data')).json();return `pm-planning-draft:${session.workspaceId??session.mode}:${session.actor.id}:template:new`;}
const emptyTemplate={title:'Preserved older draft',description:'Important unsaved work',teamId:'MASTER_ORDER_ALLOCATION',workstream:'MASTER_DATA',roles:['Owner'],tasks:[]};

test('FTE My Plan and Actual deep links open the matching member panel after reload',async({page})=>{
 await login(page);
 for(const section of ['plan','actual']){
  await page.goto(`/fte?section=${section}`);
  let dialog=page.getByRole('dialog',{name:'FTE member detail',exact:true});await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('tab',{name:section==='plan'?'Plan':'Actual',exact:true})).toHaveAttribute('aria-selected','true');
  await page.reload();dialog=page.getByRole('dialog',{name:'FTE member detail',exact:true});await expect(dialog).toBeVisible();
  await dialog.getByRole('button',{name:'Close FTE member detail',exact:true}).click();await expect(dialog).not.toBeVisible();
  await expect(page).not.toHaveURL(/section=(plan|actual)/);
 }
});

test('FTE invalid week links and clearing the date cannot send an invalid date to the API',async({page})=>{
 await login(page);const requested:string[]=[];page.on('request',r=>{if(r.url().includes('/api/fte/summary'))requested.push(r.url());});
 await page.goto('/fte?week=not-a-date');await expect(page.getByRole('table',{name:'Member Capacity',exact:true})).toBeVisible();
 const week=page.getByLabel('Week',{exact:true});await expect(week).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);await week.fill('');
 await page.getByRole('button',{name:'Previous week',exact:true}).click();await expect(page.getByRole('table',{name:'Member Capacity',exact:true})).toBeVisible();
 expect(requested.every(url=>/^\d{4}-\d{2}-\d{2}$/.test(new URL(url).searchParams.get('weekStart')??''))).toBe(true);
});

test('FTE failed reads offer Retry and never present an old table as current results',async({page})=>{
 await login(page);await page.goto('/fte');await expect(page.getByRole('table',{name:'Member Capacity',exact:true})).toBeVisible();
 await page.route('**/api/fte/summary?*',route=>route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Temporarily unavailable'}}}));
 await page.getByRole('button',{name:'Previous week',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'Temporarily unavailable'})).toBeVisible();
 await expect(page.getByRole('table',{name:'Member Capacity',exact:true})).not.toBeVisible();
 await page.unroute('**/api/fte/summary?*');await page.getByRole('button',{name:'Retry FTE summary',exact:true}).click();
 await expect(page.getByRole('table',{name:'Member Capacity',exact:true})).toBeVisible();
});

test('closing an unresolved older Planning draft preserves it until explicit discard',async({page})=>{
 await login(page);const key=await draftKey(page);await page.evaluate(({key,fields})=>sessionStorage.setItem(key,JSON.stringify({fields,version:99})),{key,fields:emptyTemplate});
 await page.goto('/projects?section=templates');await page.getByRole('button',{name:'New template',exact:true}).click();let dialog=page.getByRole('dialog');
 await expect(dialog.getByText(/earlier template version/)).toBeVisible();await dialog.getByRole('button',{name:'Close',exact:true}).click();
 expect(await page.evaluate(key=>sessionStorage.getItem(key),key)).not.toBeNull();
 await page.getByRole('button',{name:'New template',exact:true}).click();dialog=page.getByRole('dialog');await expect(dialog.getByText(/earlier template version/)).toBeVisible();
 await dialog.getByRole('button',{name:'Discard saved draft',exact:true}).click();expect(await page.evaluate(key=>sessionStorage.getItem(key),key)).toBeNull();
});

test('malformed Planning recovery data is rejected without crashing or silently deleting it',async({page})=>{
 await login(page);const key=await draftKey(page);await page.evaluate(({key,fields})=>sessionStorage.setItem(key,JSON.stringify({fields:{...fields,tasks:[null]},version:null})),{key,fields:emptyTemplate});
 await page.goto('/projects?section=templates');await page.getByRole('button',{name:'New template',exact:true}).click();const dialog=page.getByRole('dialog');
 await expect(dialog.getByLabel('Template name *',{exact:true})).toBeVisible();
 await expect(dialog.getByText(/Saved draft could not be restored/)).toBeVisible();
 expect(await page.evaluate(key=>sessionStorage.getItem(key),key)).not.toBeNull();
});

test('filtered FTE capacity explicitly distinguishes matching work from total free capacity',async({page})=>{
 await login(page);await page.goto('/fte?workType=PROJECT');const board=page.locator('.fte-board-panel');await expect(board).toBeVisible();
 await expect(board.getByText(/Matching work only/)).toBeVisible();
 await expect(board.getByRole('columnheader',{name:'Capacity remaining in this view',exact:true})).toBeVisible();
});
