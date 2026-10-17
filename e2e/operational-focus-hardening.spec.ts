import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('search exposes the active keyboard option and announces result count',async({page})=>{
 await login(page);
 await page.keyboard.press('Control+K');
 const dialog=page.getByRole('dialog',{name:'Search workspace'});
 const input=dialog.getByRole('combobox',{name:'Search workspace'});
 await expect(input).toBeFocused();
 await input.fill('Ordering');
 await expect(dialog.getByRole('option').first()).toBeVisible();
 await input.press('ArrowDown');
 const selected=dialog.getByRole('option',{selected:true});
 const id=await selected.getAttribute('id');
 expect(id).toBeTruthy();
 await expect(input).toHaveAttribute('aria-activedescendant',id!);
 await expect(dialog.getByTestId('search-result-count')).toContainText(/\d+ results?/);
});

test('a superseded search result cannot be opened while the new query is pending',async({page})=>{
 await login(page);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/search?**',async route=>{
  const q=new URL(route.request().url()).searchParams.get('q');
  if(q==='Bravo')await gate;
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[{id:'old',kind:'task',title:q==='Bravo'?'Bravo result':'Alpha result',subtitle:'',href:'/tasks?task=old'}]})}).catch(()=>{});
 });
 try{
  const original=page.url();
  await page.keyboard.press('Control+K');
  const input=page.getByRole('combobox',{name:'Search workspace'});
  await input.fill('Alpha');
  await expect(page.getByRole('option',{name:/Alpha result/})).toBeVisible();
  await input.fill('Bravo');
  await expect(page.getByText('Searching…',{exact:true})).toBeVisible();
  await input.press('Enter');
  await expect(page).toHaveURL(original);
  await expect(page.getByRole('option',{name:/Alpha result/})).toHaveCount(0);
 }finally{release();}
});

test('late Action Center pagination cannot append old-category rows to a new filter',async({page})=>{
 await login(page);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const item=(id:string,category:'task'|'fte')=>({id,kind:category==='task'?'TASK_BLOCKED':'FTE_CAPACITY_REQUEST',category,severity:'ATTENTION',title:id,summary:'',entityId:id,href:'/tasks?task='+id});
 const counts={all:3,task:2,fte:1,governance:0,access:0};
 await page.route('**/api/actions?**',async route=>{
  const url=new URL(route.request().url()),cursor=url.searchParams.get('cursor');
  if(cursor){await gate;await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[item('late-task','task')],nextCursor:null,counts})}).catch(()=>{});return;}
  const fte=url.searchParams.get('category')==='fte';
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[item(fte?'current-fte':'first-task',fte?'fte':'task')],nextCursor:fte?null:'page-2',counts})});
 });
 try{
  await page.goto('/actions');
  await expect(page.getByRole('heading',{name:'first-task'})).toBeVisible();
  await page.getByRole('button',{name:'Show more',exact:true}).click();
  await page.getByRole('group',{name:'Action filters'}).getByRole('button',{name:/^FTE/}).click();
  await expect(page.getByRole('heading',{name:'current-fte'})).toBeVisible();
  release();
  await page.waitForTimeout(150);
  await expect(page.locator('[data-action-category="task"]')).toHaveCount(0);
 }finally{release();}
});

test('a missing task deep link shows an unavailable state rather than silently falling back',async({page})=>{
 await login(page);
 await page.goto('/tasks?task=missing-task');
 await expect(page.getByTestId('entity-unavailable')).toContainText('Task unavailable');
 await expect(page.getByRole('dialog',{name:/Task details/})).toHaveCount(0);
});
