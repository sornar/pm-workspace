import {test,expect,type Page} from '@playwright/test';
import type {ActionPage} from '../src/domain/action-center';
import type {PortfolioPage} from '../src/domain/portfolio';
import type {OverviewPage} from '../src/domain/overview-view';
import {bangkokWeekStart} from '../src/domain/fte-calculations';

async function login(page:Page,path:string){
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto(path);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}

function portfolio(kpis:number):PortfolioPage{
 return {items:[{teamId:'MASTER_ORDER_ALLOCATION',outcomes:{kpis,linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0},projects:{active:0,overdue:0},tasks:{open:0,blocked:0,inReview:0,overdue:0},fte:{plannedHours:0,actualHours:0},automation:{escalations:0}}]};
}

function overview(open:number):OverviewPage{
 return {query:{weekStart:bangkokWeekStart(new Date())},checkedAt:'2026-10-06T00:00:00.000Z',metrics:{open,overdue:2,upcoming:3,review:4},attention:[],projects:[],workstreams:[],members:[],governance:{openRisks:0,awaitingDecisions:0},recentActivity:[],sourceStates:{workspace:'available',fte:'available'}};
}

test('page Refresh reloads filtered Action Center items without the legacy aggregate',async({page})=>{
 let title='Original action',aggregateReads=0;
 const categories:Array<string|null>=[];
 await page.route('**/api/data',route=>{aggregateReads++;return route.abort();});
 await page.route('**/api/actions?*',route=>{
  categories.push(new URL(route.request().url()).searchParams.get('category'));
  const payload:ActionPage={items:[{id:'refresh-action',kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title,summary:'Review required',entityId:'refresh-task',taskId:'refresh-task',href:'/reviews?task=refresh-task'}],counts:{all:1,task:1,fte:0,governance:0,access:0},nextCursor:null};
  return route.fulfill({json:payload});
 });
 await login(page,'/actions?category=task');
 await expect(page.getByRole('heading',{name:'Original action',exact:true})).toBeVisible();
 title='Updated action';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Updated action',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Original action',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:/^Tasks/})).toHaveAttribute('aria-pressed','true');
 expect(categories.every(category=>category==='task')).toBe(true);
 expect(aggregateReads).toBe(0);
});

test('page Refresh reloads Portfolio totals without the legacy aggregate',async({page})=>{
 let kpis=3,aggregateReads=0;
 await page.route('**/api/data',route=>{aggregateReads++;return route.abort();});
 await page.route('**/api/portfolio*',route=>route.fulfill({json:portfolio(kpis)}));
 await login(page,'/portfolio');
 const outcomes=page.getByTestId('portfolio-team').getByRole('region',{name:'Outcomes',exact:true});
 await expect(outcomes.locator('strong')).toHaveText('3');
 kpis=7;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(outcomes.locator('strong')).toHaveText('7');
 expect(aggregateReads).toBe(0);
});

test('Overview metrics refresh from the scoped read instead of stale aggregate facts',async({page})=>{
 let open=41;const requests:string[]=[];
 await page.route('**/api/overview?*',route=>{requests.push(route.request().url());return route.fulfill({json:overview(open)});});
 await login(page,'/');
 const metric=page.locator('.metric-card').first().locator('strong');
 await expect(metric).toHaveText('41');
 open=42;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(metric).toHaveText('42');
 expect(requests.length).toBeGreaterThanOrEqual(2);
 expect(requests.every(url=>new URL(url).searchParams.get('weekStart')===bangkokWeekStart(new Date()))).toBe(true);
});

test('Overview renders non-metric facts from the scoped DTO instead of stale aggregate data',async({page})=>{
 await page.route('**/api/overview?*',async route=>{
  const response=await route.fetch();
  const scoped=await response.json() as OverviewPage;
  const payload:OverviewPage={
   ...scoped,
   attention:[{id:'scoped-attention',title:'Scoped attention',status:'BLOCKED',priority:'HIGH',dueDate:'2026-10-01',ownerId:'',projectId:'',workstream:'scoped-stream',requiresReview:false}],
   projects:[{project:{id:'scoped-project',title:'Scoped project',ownerId:'',startDate:'2026-10-01',dueDate:'2026-10-31',archived:false},tracking:{total:3,done:1,open:2,blocked:1,overdue:1,review:0,unscheduled:0,progress:33,nextTask:null},effort:{projectId:'scoped-project',plannedHours:0,actualHours:0,planEntryCount:1,actualEntryCount:1}},{project:{id:'scoped-missing-project',title:'Scoped missing project',ownerId:'',startDate:'2026-10-01',dueDate:'2026-10-31',archived:false},tracking:{total:0,done:0,open:0,blocked:0,overdue:0,review:0,unscheduled:0,progress:null,nextTask:null},effort:null}],
   workstreams:[{id:'scoped-stream',name:'Scoped workstream',teamId:'MASTER_ORDER_ALLOCATION',total:9,open:4,done:5,blocked:2,progress:56}],
   governance:{openRisks:7,awaitingDecisions:8},
   recentActivity:[]
  };
  return route.fulfill({response,json:payload});
 });
 await login(page,'/');
 await expect(page.getByRole('button',{name:'Scoped attention',exact:true})).toBeVisible();
 const projectTracking=page.getByRole('region',{name:'Project tracking',exact:true});
 await expect(projectTracking.getByRole('heading',{name:'Scoped project',exact:true})).toBeVisible();
 await expect(projectTracking.getByRole('heading',{name:'Scoped missing project',exact:true})).toBeVisible();
 await expect(projectTracking).toContainText('Plan 0h · Actual 0h');
 await expect(projectTracking).toContainText('Plan No entries · Actual No entries');
 await expect(page.locator('.settings-card')).toContainText('Open risks: 7');
 await expect(page.locator('.settings-card')).toContainText('Awaiting decision: 8');
 await expect(page.getByRole('heading',{name:'Scoped workstream',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'No activity yet',exact:true})).toBeVisible();
});

test('Overview boots without legacy aggregate and loads it only when task editor is opened',async({page})=>{
 let aggregateReads=0;
 await page.route('**/api/data',async route=>{aggregateReads++;const response=await route.fetch();return route.fulfill({response});});
 await login(page,'/');
 await expect(page.locator('.metric-card').first()).toBeVisible();
 expect(aggregateReads).toBe(0);
 await page.getByRole('button',{name:'Create task',exact:true}).click();
 await expect(page.getByRole('dialog')).toBeVisible();
 expect(aggregateReads).toBe(1);
});

test('Task Detail direct link boots from scoped read without the legacy aggregate',async({page})=>{
 await login(page,'/');
 const workspace=await (await page.request.get('/api/data')).json();
 const task=workspace.data.tasks[0];let aggregateReads=0;
 await page.route('**/api/data',route=>{aggregateReads++;return route.abort();});
 await page.goto('/tasks?task='+encodeURIComponent(task.id));
 const detail=page.getByRole('dialog',{name:/Task details|รายละเอียดงาน/});
 await expect(detail.locator('.detail-title')).toHaveText(task.title);
 expect(aggregateReads).toBe(0);
});

test('Task Detail effort management loads scoped member context without the legacy aggregate',async({page})=>{
 await login(page,'/');
 const workspace=await (await page.request.get('/api/data')).json();
 const task=workspace.data.tasks[0];let aggregateReads=0;
 await page.route('**/api/data',route=>{aggregateReads++;return route.abort();});
 await page.goto('/tasks?task='+encodeURIComponent(task.id));
 const detail=page.getByRole('dialog',{name:/Task details|รายละเอียดงาน/});
 const manage=detail.getByRole('button',{name:'Manage FTE effort',exact:true});
 await expect(manage).toBeVisible();
 await manage.click();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 expect(aggregateReads).toBe(0);
 await expect(detail.locator('.task-supporter-grid')).toBeVisible();
});

test('Task Detail direct link refreshes scoped task facts instead of stale aggregate facts',async({page})=>{
 await login(page,'/tasks');
 const workspace=await (await page.request.get('/api/data')).json();
 const task=workspace.data.tasks[0];let title='Scoped detail 1';const requests:string[]=[];
 await page.route('**/api/task-detail?*',route=>{requests.push(route.request().url());return route.fulfill({json:{task:{...task,title},parent:null,children:[],related:[],project:null,workstream:null,members:[],updates:[],recentActivity:[],schedule:{},capabilities:{manage:true,edit:true,review:true},checkedAt:'2026-10-06T00:00:00.000Z'}});});
 await page.goto('/tasks?task='+encodeURIComponent(task.id));
 const detail=page.getByRole('dialog',{name:/Task details|รายละเอียดงาน/});
 await expect(detail.locator('.detail-title')).toHaveText('Scoped detail 1');
 title='Scoped detail 2';
 await page.reload();
 await expect(detail.locator('.detail-title')).toHaveText('Scoped detail 2');
 expect(requests.length).toBeGreaterThanOrEqual(2);
 expect(requests.every(url=>new URL(url).searchParams.get('taskId')===task.id)).toBe(true);
});

test('failed Portfolio filters hide previous totals and Retry restores matching data',async({page})=>{
 await page.route('**/api/portfolio*',route=>route.fulfill({json:portfolio(3)}));
 await login(page,'/portfolio');
 const teams=page.getByTestId('portfolio-team');
 await expect(teams).toHaveCount(1);
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/portfolio*',async route=>{await gate;return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Portfolio temporarily unavailable'}}});});
 await page.getByLabel('From',{exact:true}).fill('2026-09-01');
 await expect(page.getByRole('status').filter({hasText:'Loading portfolio…'})).toBeVisible();
 await expect(teams).toHaveCount(0);
 release();
 await expect(page.getByRole('alert').filter({hasText:'Portfolio temporarily unavailable'})).toBeVisible();
 await expect(teams).toHaveCount(0);
 await expect(page.getByRole('status').filter({hasText:/^\d+ teams$/})).toHaveCount(0);
 await expect(page.getByText('No portfolio data matches your access and filters',{exact:true})).toHaveCount(0);
 let retriedFrom:string|null=null;
 await page.route('**/api/portfolio*',route=>{retriedFrom=new URL(route.request().url()).searchParams.get('from');return route.fulfill({json:portfolio(7)});});
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(teams.getByRole('region',{name:'Outcomes',exact:true}).locator('strong')).toHaveText('7');
 expect(retriedFrom).toBe('2026-09-01');
 await expect(page.getByLabel('From',{exact:true})).toHaveValue('2026-09-01');
 await expect(page.getByRole('region',{name:'Cross-team portfolio',exact:true}).getByRole('alert')).toHaveCount(0);
});

test('empty Portfolio results remain distinct from a failed read',async({page})=>{
 await page.route('**/api/portfolio*',route=>route.fulfill({json:{items:[]}}));
 await login(page,'/portfolio');
 await expect(page.getByText('No portfolio data matches your access and filters',{exact:true})).toBeVisible();
 await expect(page.getByTestId('portfolio-team')).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Cross-team portfolio',exact:true}).getByRole('alert')).toHaveCount(0);
 await expect(page.getByRole('status').filter({hasText:'0 teams'})).toBeVisible();
});
