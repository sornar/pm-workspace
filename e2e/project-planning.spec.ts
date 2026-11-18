import {test,expect,type Page,type Locator} from '@playwright/test';
import type {ProjectPlan} from '../src/domain/planning-model';
import {requireLoopbackDemoUrl} from './support/demo-origin';

async function login(page:Page,member='Pakkad · Demo PM'){
 await page.goto('/projects');await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}
const futureMonday=()=>{const date=new Date();date.setUTCDate(date.getUTCDate()+14+(8-date.getUTCDay())%7);return date.toISOString().slice(0,10);};
async function selectCalendarDate(calendar:Locator,date:string){for(let i=0;i<4;i++){const button=calendar.getByRole('button',{name:`Select ${date}`,exact:true});if(await button.count()){await button.click();return;}await calendar.getByRole('button',{name:'Next month',exact:true}).click();}throw new Error(`Calendar date ${date} was not reachable`);}
const card=(page:Page,title:string)=>page.locator('.planning-card').filter({has:page.getByRole('heading',{name:title,exact:true})});

test('published template becomes an approved project and FTE plan; later revisions preserve the baseline',async({page})=>{
 test.setTimeout(90000);await login(page);const name=`Planning lifecycle ${Date.now()}`,projectName=`${name} project`;
 await page.getByRole('button',{name:'Project templates',exact:true}).click();
 await page.getByRole('button',{name:'New template',exact:true}).click();let dialog=page.getByRole('dialog');
 await dialog.getByLabel('Template name *',{exact:true}).fill(name);
 await dialog.getByRole('button',{name:'Add task',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).fill('Delivery');
 await dialog.getByRole('button',{name:'+ Subtask',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).nth(1).fill('Prepare handover');
 await dialog.getByLabel('Estimated hours',{exact:true}).last().fill('8');await expect(dialog.getByTestId('planning-rollup-hours').first()).toContainText('8h');await dialog.getByLabel('Requires review',{exact:true}).nth(1).check();
 await dialog.getByRole('button',{name:'Save template',exact:true}).click();await expect(dialog).not.toBeVisible();
 const template=card(page,name);await template.getByRole('button',{name:'Submit',exact:true}).click();await expect(template).toContainText('Awaiting PM');
 await template.getByRole('button',{name:'Publish',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(template).toContainText('Published');
 await template.getByRole('button',{name:'Use template',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByLabel('Project name *',{exact:true}).fill(projectName);await dialog.getByLabel('Start date *',{exact:true}).fill(futureMonday());await dialog.getByRole('button',{name:'Create draft',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'Project FTE plan',exact:true});await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'Recalculate working dates',exact:true}).click();await dialog.getByRole('button',{name:'Distribute estimated hours',exact:true}).click();await expect(dialog.getByLabel('Allocation hours 1',{exact:true})).toHaveValue('8');
 await dialog.getByRole('button',{name:'Save plan',exact:true}).click();await expect(dialog).not.toBeVisible();await page.getByRole('button',{name:'Project FTE plans',exact:true}).click();const plan=card(page,projectName);await plan.getByRole('button',{name:'Submit',exact:true}).click();await expect(plan).toContainText('Awaiting PM');
 await plan.getByRole('button',{name:'Approve plan',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByLabel('Reason',{exact:true}).fill('Reviewed delivery scope and weekly capacity.');await dialog.getByRole('button',{name:'Confirm decision',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(plan).toContainText('Approved');
 await page.getByRole('button',{name:'Projects',exact:true}).click();
 const projectCard=page.locator('.project-card').filter({has:page.getByRole('heading',{name:projectName,exact:true})});
 await projectCard.getByRole('button',{name:'FTE plan',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'Create project FTE plan',exact:true});
 await dialog.getByLabel('Start date *',{exact:true}).fill(futureMonday());
 await expect(dialog.getByRole('status')).toHaveText('Project Replan is unavailable while request recovery is verified.');
 await expect(dialog.getByRole('button',{name:'Create draft',exact:true})).toBeDisabled();
 page.once('dialog',async confirmation=>{
  expect(confirmation.message()).toBe('Discard your unsaved changes?');
  await confirmation.accept();
 });
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await expect(dialog).not.toBeVisible();
 const saved=await(await page.request.get('/api/data')).json();const project=saved.data.projects.find((row:{title:string})=>row.title===projectName);expect(project).toBeTruthy();const tasks=saved.data.tasks.filter((row:{projectId:string})=>row.projectId===project.id);expect(tasks).toHaveLength(2);expect(tasks.find((row:{title:string})=>row.title==='Prepare handover')).toMatchObject({estimatedHours:8,requiresReview:true,workType:'PROJECT'});
 const approved:ProjectPlan|undefined=saved.data.planning.plans.find((row:ProjectPlan)=>row.title===projectName&&row.status==='APPROVED');
 expect(approved).toBeDefined();
 const replan:ProjectPlan={...approved!,id:'synthetic-existing-replan',title:`${projectName} comparison`,status:'DRAFT',baselineAllocations:approved!.allocations};
 const origin=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;
 await page.route('**/api/data',async route=>{
  const request=route.request();
  if(new URL(request.url()).origin!==origin||request.method()!=='GET')return route.abort();
  const response=await route.fetch({maxRedirects:0});
  expect(response.ok()).toBe(true);
  const body=await response.json();
  body.data.planning.plans.push(replan);
  await route.fulfill({response,json:body});
 });
 try{
  await page.goto('/projects?section=plans');
  await card(page,replan.title).getByRole('button',{name:'Edit plan',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'Project FTE plan',exact:true});
  const comparison=dialog.getByRole('region',{name:'Approved baseline vs Replan',exact:true});
  await expect(comparison).toBeVisible();
  await expect(comparison).toContainText('Approved baseline 8 h');
  await expect(comparison).toContainText('Replan 8 h');
  await dialog.getByLabel('Allocation hours 1',{exact:true}).fill('5');
  await expect(comparison).toContainText('Replan 5 h');
  await expect(comparison).toContainText('Released capacity 3 h');
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
 }finally{
  await page.unroute('**/api/data');
 }
 await page.getByRole('button',{name:'Project templates',exact:true}).click();await card(page,name).getByRole('button',{name:'View / new revision',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByLabel('Template name *',{exact:true}).fill(`${name} revised`);await dialog.getByLabel('Estimated hours',{exact:true}).last().fill('16');await dialog.getByRole('button',{name:'Save new revision',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(card(page,`${name} revised`)).toContainText('Draft');await expect(card(page,name)).toContainText('Published');
 const after=await(await page.request.get('/api/data')).json();expect(after.data.tasks.filter((row:{projectId:string})=>row.projectId===project.id)).toEqual(tasks);
 await page.reload();await page.getByRole('button',{name:'Project FTE plans',exact:true}).click();await expect(card(page,projectName).filter({hasText:'Approved'})).toContainText('Approved');
 await page.screenshot({path:'.data/project-planning-desktop.png',fullPage:true});
});

test('members draft templates but cannot publish; task-tree editor fits mobile',async({page})=>{
 await page.setViewportSize({width:390,height:844});await login(page,'Mali · Demo');
 await page.getByRole('button',{name:'Project templates',exact:true}).click();await page.getByRole('button',{name:'New template',exact:true}).click();const dialog=page.getByRole('dialog'),name=`Member template ${Date.now()}`;
 await dialog.getByLabel('Template name *',{exact:true}).fill(name);await dialog.getByRole('button',{name:'Add task',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).fill('Member work package');await dialog.getByLabel('Estimated hours',{exact:true}).fill('4');
 expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);await page.screenshot({path:'.data/project-planning-mobile.png',fullPage:true});
 await dialog.getByRole('button',{name:'Save template',exact:true}).click();await expect(dialog).not.toBeVisible();await card(page,name).getByRole('button',{name:'Submit',exact:true}).click();await expect(card(page,name)).toContainText('Awaiting PM');await expect(page.getByRole('button',{name:'Publish',exact:true})).toHaveCount(0);
 const body=await(await page.request.get('/api/data')).json(),template=body.data.planning.templates.find((row:{title:string})=>row.title===name);
 const response=await page.request.post('/api/commands',{headers:{Origin:requireLoopbackDemoUrl(test.info().project.use.baseURL).origin,'X-CSRF-Token':body.session.csrf},data:{requestId:crypto.randomUUID(),command:{type:'DECIDE_PROJECT_TEMPLATE',id:template.id,version:template.version,approved:true,reason:'Not authorized'}}});expect(response.status()).toBe(403);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('planning drafts recover after reload and Projects sections are URL-addressable',async({page})=>{
 await login(page);
 await page.goto('/projects?section=templates&status=DRAFT');
 await expect(page.getByRole('button',{name:'Project templates',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('combobox',{name:'Status',exact:true})).toHaveValue('DRAFT');
 await page.getByRole('button',{name:'New template',exact:true}).click();let dialog=page.getByRole('dialog');
 const templateName=`Recovered template ${Date.now()}`;await dialog.getByLabel('Template name *',{exact:true}).fill(templateName);await dialog.getByRole('button',{name:'Add task',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).fill('Recovered task');
 await page.reload();await expect(page).toHaveURL(/section=templates.*status=DRAFT/);await page.getByRole('button',{name:'New template',exact:true}).click();dialog=page.getByRole('dialog');
 await expect(dialog.getByLabel('Template name *',{exact:true})).toHaveValue(templateName);await expect(dialog.getByText('Recovered unsaved draft. Review it before saving.',{exact:true})).toBeVisible();
 await dialog.getByRole('button',{name:'Close',exact:true}).click();await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();

 await page.goto('/projects?section=plans');await expect(page.getByRole('button',{name:'Project FTE plans',exact:true})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('button',{name:'New blank plan',exact:true}).click();dialog=page.getByRole('dialog');const planName=`Recovered plan ${Date.now()}`;await dialog.getByLabel('Project name *',{exact:true}).fill(planName);await dialog.getByLabel('Start date *',{exact:true}).fill(futureMonday());await dialog.getByRole('button',{name:'Create draft',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'Project FTE plan',exact:true});const editedName=planName+' edited';await dialog.getByLabel('Project name *',{exact:true}).fill(editedName);await page.reload();await expect(page).toHaveURL(/section=plans/);
 const plan=card(page,planName);await plan.getByRole('button',{name:'Edit plan',exact:true}).click();dialog=page.getByRole('dialog',{name:'Project FTE plan',exact:true});await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveValue(editedName);await expect(dialog.getByText('Recovered unsaved draft. Review it before saving.',{exact:true})).toBeVisible();
});

test('calendar holiday changes future capacity and working-day plan preview',async({page})=>{
 await login(page);const monday=new Date(futureMonday()+'T00:00:00Z');monday.setUTCDate(monday.getUTCDate()+21);const holiday=monday.toISOString().slice(0,10);monday.setUTCDate(monday.getUTCDate()+1);const nextWorkday=monday.toISOString().slice(0,10);
 await page.goto('/settings');const calendar=page.getByRole('region',{name:'Work calendar',exact:true});
 await selectCalendarDate(calendar,holiday);await calendar.getByLabel('Holiday / special workday name',{exact:true}).fill('Planning test holiday');await calendar.getByRole('button',{name:'Add / update exception',exact:true}).click();await calendar.getByRole('button',{name:'Save calendar',exact:true}).click();await expect(calendar.getByRole('button',{name:'Save calendar',exact:true})).toBeDisabled();
 const summary=await(await page.request.get(`/api/fte/summary?weekStart=${holiday}`)).json();expect(summary.rows.find((row:{memberId:string})=>row.memberId==='demo_pm').capacityHours).toBe(32);
 await page.goto('/projects');await page.getByRole('button',{name:'Project FTE plans',exact:true}).click();await page.getByRole('button',{name:'New blank plan',exact:true}).click();let dialog=page.getByRole('dialog');await dialog.getByLabel('Project name *',{exact:true}).fill(`Holiday schedule ${Date.now()}`);await dialog.getByLabel('Start date *',{exact:true}).fill(holiday);await dialog.getByRole('button',{name:'Create draft',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'Project FTE plan',exact:true});await dialog.getByRole('button',{name:'Add task',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).fill('After holiday');await dialog.getByLabel('Estimated hours',{exact:true}).fill('8');await dialog.getByRole('button',{name:'Recalculate working dates',exact:true}).click();await expect(dialog.getByLabel('Task start date *',{exact:true})).toHaveValue(nextWorkday);await expect(dialog.getByLabel('Task due date *',{exact:true})).toHaveValue(nextWorkday);await dialog.getByRole('button',{name:'Distribute estimated hours',exact:true}).click();await expect(dialog.getByLabel('Allocation hours 1',{exact:true})).toHaveValue('8');await dialog.getByRole('button',{name:'Save plan',exact:true}).click();await expect(dialog).not.toBeVisible();
});
