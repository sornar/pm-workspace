import {test,expect,type Page} from '@playwright/test';
import type {TaskDetailPage} from '../src/domain/task-detail-view';

async function login(page:Page){
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/tasks');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}

// Fictional local demo records only. No production identity or database is used.
test('a direct task link can navigate to a related task and keep the destination after reload',async({page})=>{
 await login(page);
 const first:TaskDetailPage=await (await page.request.get('/api/task-detail?taskId=demo_task_01')).json();
 const related=first.related.find(task=>task.id==='demo_task_02');
 expect(related).toBeDefined();
 const reads:string[]=[];
 page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/task-detail')reads.push(url.searchParams.get('taskId')??'');});
 await page.goto('/tasks?status=IN_PROGRESS&task='+first.task.id);
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer.locator('.detail-title')).toHaveText(first.task.title);
 await drawer.getByRole('button',{name:related!.title,exact:false}).click();
 await expect(drawer.locator('.detail-title')).toHaveText(related!.title);
 await expect(page).toHaveURL(/task=demo_task_02/);
 expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');
 await page.reload();
 await expect(drawer.locator('.detail-title')).toHaveText(related!.title);
 expect(reads).toContain('demo_task_02');
 await page.keyboard.press('Escape');
 await expect(drawer).toHaveCount(0);
 expect(new URL(page.url()).searchParams.has('task')).toBe(false);
 expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');
});

test('scoped detail refresh owns notes after a note mutation, not a stale aggregate',async({page})=>{
 await login(page);
 const id='demo_task_03';
 const original:TaskDetailPage=await (await page.request.get('/api/task-detail?taskId='+id)).json();
 let scopedReads=0;
 await page.route('**/api/task-detail?*',async route=>{
  const response=await route.fetch();
  const body:TaskDetailPage=await response.json();
  if(body.task?.id===id){scopedReads++;body.updates=[...body.updates,{id:'scoped-only-note',taskId:id,authorId:original.task.ownerId,kind:'FOLLOW_UP',message:'Scoped-only current note',createdAt:new Date().toISOString()}];}
  await route.fulfill({response,json:body});
 });
 await page.goto('/tasks?task='+id);
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer.getByText('Scoped-only current note',{exact:true})).toBeVisible();
 const message='Scoped mutation '+Date.now();
 await drawer.locator('.note-form textarea').fill(message);
 await drawer.locator('.note-form button').click();
 await expect(drawer.locator('.note-item').getByText(message,{exact:true})).toBeVisible();
 await expect(drawer.locator('.note-item').getByText('Scoped-only current note',{exact:true})).toBeVisible();
 expect(scopedReads).toBeGreaterThanOrEqual(2);
});

test('scoped metadata, relationship emptiness and schedule are authoritative over the old aggregate',async({page})=>{
 await login(page);
 const original:TaskDetailPage=await (await page.request.get('/api/task-detail?taskId=demo_task_01')).json();
 expect(original.related.length).toBeGreaterThan(0);
 await page.route('**/api/task-detail?*',route=>route.fulfill({json:{...original,
  project:null,workstream:{id:original.task.workstream,name:'Scoped workstream label',teamId:'MASTER_ORDER_ALLOCATION'},
  members:[],parent:null,children:[],related:[],
  schedule:{...original.schedule,plannedStartDate:'2031-01-13'}
 }}));
 await page.goto('/tasks?task='+original.task.id);
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer.locator('.task-detail-heading .workstream-label')).toHaveText('Scoped workstream label');
 await expect(drawer.locator('.task-metadata')).not.toContainText('Mali');
 if(original.project)await expect(drawer.locator('.task-metadata')).not.toContainText(original.project.title);
 for(const related of original.related)await expect(drawer.getByRole('button',{name:related.title,exact:false})).toHaveCount(0);
 await expect(drawer.locator('.task-schedule-metrics > div').first().locator('strong')).toHaveText('13 Jan 31');
 await expect(drawer.locator('.task-metadata')).toContainText('Project unavailable in this scope');
});
