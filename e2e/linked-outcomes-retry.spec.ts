import {test,expect,type Page} from '@playwright/test';

const item=(id:number)=>({kpiId:id,kpi:{id,name:'Synthetic '+id,teamId:'synthetic',workstreamId:null,target:100,actual:50,unit:'%',ratingGrade:3},availability:'AVAILABLE',links:[],delivery:{linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0}});
const body=(items:unknown[],nextCursor:string|null)=>({items,total:2,nextCursor});
const outage={error:{code:'DEPENDENCY_UNAVAILABLE',message:'Temporary outcome outage'}};

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
}
async function project(page:Page){
 return page.evaluate(async()=>{
  const workspace=await fetch('/api/data').then(r=>r.json());
  const title='Retry project '+crypto.randomUUID();
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':workspace.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command:{type:'CREATE_PROJECT',fields:{title,ownerId:workspace.session.actor.id}}})});
  if(!response.ok)throw Error(await response.text());
  const result=await response.json();
  return {title,id:result.result.id as string};
 });
}

for(const kind of ['linked','choices'] as const){
 test(kind+' retries initial and later pages without losing focus or rows',async({page},testInfo)=>{
  const base=new URL(String(testInfo.project.use.baseURL));
  expect(['localhost','127.0.0.1','[::1]']).toContain(base.hostname);
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   return url.origin===base.origin?route.fallback():route.abort();
  });
  await login(page);
  const target=await project(page);
  let phase:'initialFail'|'firstSuccess'|'moreFail'|'moreSuccess'|'empty'='initialFail';
  const cursors:string[]=[];
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/outcomes?**',async route=>{
   const url=new URL(route.request().url());
   const params=url.searchParams;
   const selected=route.request().method()==='GET'&&(kind==='linked'?params.get('project')===target.id:params.has('search')&&params.get('limit')==='20');
   if(!selected){await route.fulfill({json:body([],null)}).catch(()=>{});return;}
   const cursor=params.get('cursor')??'';
   cursors.push(cursor);
   if(!cursor){
    await route.fulfill(phase==='initialFail'?{status:503,json:outage}:phase==='empty'?{json:body([],null)}:{json:body([item(1)],'kpi:1')}).catch(()=>{});
    return;
   }
   if(phase==='moreFail'){await route.fulfill({status:503,json:outage}).catch(()=>{});return;}
   await gate;
   await route.fulfill({json:body([item(2)],null)}).catch(()=>{});
  });
  try{
   await page.goto('/projects');
   const card=page.locator('.project-card').filter({has:page.getByRole('heading',{name:target.title,exact:true})});
   await card.getByRole('button',{name:'Linked outcomes',exact:true}).click();
   const section=page.getByRole('region',{name:'Linked outcomes',exact:true});
   if(kind==='choices')await section.getByRole('button',{name:'Link KPI',exact:true}).click();
   const area=kind==='linked'?section:section.locator('.outcome-picker');
   const heading=section.getByRole('heading',{name:'Linked outcomes',exact:true});
   await expect(area.getByRole('alert')).toContainText('Temporary outcome outage');
   const retry=area.getByRole('button',{name:'Retry',exact:true});
   const other=kind==='linked'?section.getByRole('button',{name:'Link KPI',exact:true}):section.getByRole('searchbox',{name:'Find KPI'});
   await other.focus();
   phase='firstSuccess';
   await retry.evaluate((button:HTMLButtonElement)=>button.click());
   await expect(other).toBeFocused();
   await expect(area.getByText('Synthetic 1',{exact:true})).toBeVisible();
   const more=area.getByRole('button',{name:kind==='linked'?'Show more outcomes':'More matches',exact:true});
   phase='moreFail';
   await more.click();
   await expect(area.getByRole('alert')).toContainText('Could not load the next page');
   await expect(area.getByText('Synthetic 1',{exact:true})).toBeVisible();
   await expect(more).toHaveAttribute('aria-disabled','true');
   await expect(more).toBeFocused();
   await page.keyboard.press('Enter');
   phase='moreSuccess';
   await retry.focus();
   await page.keyboard.press('Enter');
   await expect.poll(()=>cursors.filter(c=>c==='kpi:1').length).toBe(2);
   await expect(heading).toBeFocused();
   await expect(more).toHaveAttribute('aria-disabled','true');
   await expect(area.getByText('Synthetic 1',{exact:true})).toBeVisible();
   release();
   await expect(area.getByText('Synthetic 2',{exact:true})).toBeVisible();
   await expect(area.getByText('Synthetic 1',{exact:true})).toHaveCount(1);
   await expect(more).toHaveCount(0);
   expect(cursors.filter(Boolean)).toEqual(['kpi:1','kpi:1']);
   // A successful final page must not leave keyboard focus on a removed button.
   await page.getByRole('dialog',{name:'Project outcomes',exact:true}).getByRole('button',{name:'Close',exact:true}).click();
   await card.getByRole('button',{name:'Linked outcomes',exact:true}).click();
   if(kind==='choices')await section.getByRole('button',{name:'Link KPI',exact:true}).click();
   await expect(area.getByText('Synthetic 1',{exact:true})).toBeVisible();
   const finalMore=area.getByRole('button',{name:kind==='linked'?'Show more outcomes':'More matches',exact:true});
   await finalMore.focus();await page.keyboard.press('Enter');
   await expect(area.getByText('Synthetic 2',{exact:true})).toBeVisible();
   await expect(heading).toBeFocused();
   if(kind==='choices'){
    phase='empty';
    const search=area.getByRole('searchbox',{name:'Find KPI'});
    await search.fill('empty');
    await expect(area.getByText('No KPIs found',{exact:true})).toBeVisible();
    await search.fill('another');
    await expect(area.getByRole('status')).toContainText('Searching');
    await expect(area.getByText('No KPIs found',{exact:true})).toHaveCount(0);
    await expect(area.getByText('No KPIs found',{exact:true})).toBeVisible();
   }
  }finally{release();}
 });
}
