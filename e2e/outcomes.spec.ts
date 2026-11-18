import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function login(page:Page,member=/Pakkad · Demo PM/){
 await page.goto('/');await page.getByRole('button',{name:member}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
}
async function fixture(page:Page,kind:'task'|'project'){
 return page.evaluate(async kind=>{
  const workspace=await fetch('/api/data').then(response=>response.json());
  const csrf=workspace.session.csrf,actorId=workspace.session.actor.id;
  const send=async(path:string,command:unknown)=>{const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command})});const body=await response.json();if(!response.ok)throw Error(JSON.stringify(body));return body;};
  const kpiId=Date.now(),name='Outcome browser '+kpiId;
  await send('/api/kpi/commands',{type:'save',rows:[{id:kpiId,name,owner:'Operational owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:70,unit:'%',rating_grade:3,start_date:'2026-01-01',end_date:'2026-12-31',sort_order:0,smart:{},rating_criteria:{}}],expected:{[kpiId]:null}});
  const title=(kind==='task'?'Outcome task ':'Outcome project ')+kpiId;
  const created=await send('/api/commands',kind==='task'?{type:'CREATE_TASK',fields:{title,workstream:'MASTER_DATA',ownerId:actorId,workType:'BAU',estimatedHours:1}}:{type:'CREATE_PROJECT',fields:{title,ownerId:actorId}});
  return {kpiId,name,title,id:created.result.id};
 },kind);
}
async function linkFromControl(page:Page,name:string){
 const section=page.getByRole('region',{name:'Linked outcomes',exact:true});
 await section.getByRole('button',{name:'Link KPI',exact:true}).click();
 await section.getByRole('searchbox',{name:'Find KPI'}).fill(name);
 await section.getByRole('button',{name:'Link '+name,exact:true}).click();
 await expect(section.getByRole('link',{name,exact:true})).toBeVisible();
}

test('PM links an explicit Project outcome and opens the correct KPI surface',async({page})=>{
 await login(page);const item=await fixture(page,'project');
 await page.goto('/projects');
 const card=page.locator('.project-card').filter({has:page.getByRole('heading',{name:item.title,exact:true})});
 await card.getByRole('button',{name:'Linked outcomes',exact:true}).click();
 await linkFromControl(page,item.name);
 await page.getByRole('dialog',{name:'Project outcomes',exact:true}).getByRole('button',{name:'Close',exact:true}).click();
 await page.goto('/outcomes?kpi='+item.kpiId);
 const outcome=page.getByTestId('outcome-'+item.kpiId);
 await expect(outcome.getByRole('heading',{name:item.name,exact:true})).toBeVisible();
 await expect(outcome.getByText('70 / 100 %',{exact:true})).toBeVisible();
 await expect(outcome.getByRole('link',{name:item.title,exact:true})).toHaveAttribute('href','/tasks?project='+item.id);
 await outcome.getByRole('link',{name:'Open KPI',exact:true}).click();
 await expect(page).toHaveURL(new RegExp('kpi\\?kpi='+item.kpiId));
 await expect(page.frameLocator('iframe[title="Smart KPI"]').locator('#detailModalTitle')).toHaveText(item.name);
});

test('member manages only own Task outcome links and removed KPI remains an unavailable relationship',async({page})=>{
 await login(page,/Mali · Demo/);const item=await fixture(page,'task');
 await page.goto('/tasks?task='+item.id);
 await linkFromControl(page,item.name);
 await page.evaluate(async id=>{
  const workspace=await fetch('/api/data').then(response=>response.json());
  const rows=await fetch('/api/kpi/records?limit=500').then(response=>response.json());
  const row=rows.find((value:{id:number})=>value.id===id);
  const response=await fetch('/api/kpi/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':workspace.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command:{type:'delete',ids:[id],expected:{[id]:row.revision}}})});
  if(!response.ok)throw Error(await response.text());
 },item.kpiId);
 await page.goto('/outcomes?kpi='+item.kpiId);
 const outcome=page.getByTestId('outcome-'+item.kpiId);
 await expect(outcome.getByText('KPI unavailable',{exact:true})).toBeVisible();
 await expect(outcome.getByRole('link',{name:'Open KPI'})).toHaveCount(0);
 await page.goto('/tasks?task='+item.id);
 const section=page.getByRole('region',{name:'Linked outcomes',exact:true});
 await section.getByRole('button',{name:'Unlink KPI '+item.kpiId,exact:true}).click();
 await expect(section.getByText('No linked outcomes',{exact:true})).toBeVisible();
 const other=await page.evaluate(async()=>{const value=await fetch('/api/data').then(response=>response.json());return value.data.tasks.find((task:{ownerId:string})=>task.ownerId!==value.session.actor.id).id;});
 await page.goto('/tasks?task='+other);
 await expect(page.getByRole('region',{name:'Linked outcomes',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Linked outcomes',exact:true}).getByRole('button',{name:'Link KPI',exact:true})).toHaveCount(0);
});

test('KPI global search opens exact outcome context and missing KPI links are unavailable',async({page})=>{
 await login(page);const item=await fixture(page,'task');
 await page.keyboard.press('Control+K');
 const input=page.getByRole('combobox',{name:'Search workspace'});
 await input.fill(item.name);
 await expect(page.getByRole('option',{name:new RegExp(item.name)})).toBeVisible();
 await input.press('Enter');
 await expect(page).toHaveURL(new RegExp('/outcomes\\?kpi='+item.kpiId));
 await expect(page.getByTestId('outcome-'+item.kpiId)).toBeVisible();
 await page.goto('/kpi?kpi=9007199254740990');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#pm-kpi-unavailable')).toContainText('KPI unavailable');
 await expect(frame.locator('#detailModal')).not.toBeVisible();
});

test('Outcome filters use URL state, retry read failures and remain accessible in TH/EN and both themes at 320px',async({page})=>{
 test.setTimeout(120_000);await login(page);const item=await fixture(page,'task');
 await page.goto('/outcomes?kpi='+item.kpiId);
 await expect(page.getByTestId('outcome-'+item.kpiId)).toBeVisible();
 await page.getByRole('combobox',{name:'Delivery attention'}).selectOption('blocked');
 await expect(page).toHaveURL(/attention=blocked/);
 await expect(page.getByText('No outcomes match these filters',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Clear outcome filters'}).click();
 await expect(page).not.toHaveURL(/attention=/);
 await page.route('**/api/outcomes?**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'DEPENDENCY_UNAVAILABLE',message:'Temporary outcome outage'}})}));
 await page.goto('/outcomes?kpi='+item.kpiId);
 await expect(page.getByRole('region',{name:'Outcome Portfolio',exact:true}).getByRole('alert')).toContainText('Temporary outcome outage');
 await page.unroute('**/api/outcomes?**');
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByTestId('outcome-'+item.kpiId)).toBeVisible();
 await page.setViewportSize({width:320,height:800});
 for(const language of ['th','en'] as const)for(const dark of [false,true]){
  await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
  await page.evaluate(dark=>{document.documentElement.classList.toggle('dark',dark);},dark);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  expect(result.violations.filter(row=>row.impact==='critical'||row.impact==='serious').map(row=>({id:row.id,nodes:row.nodes.map(node=>node.target)}))).toEqual([]);
 }
});
