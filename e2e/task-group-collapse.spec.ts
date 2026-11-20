import {test,expect,type Page} from '@playwright/test';

async function login(page:Page,path='/tasks'){
 await page.goto(path);
 const [response]=await Promise.all([
  page.waitForResponse(item=>new URL(item.url()).pathname==='/api/auth/demo'&&item.request().method()==='POST'),
  page.getByRole('button',{name:/Pakkad · Demo PM/}).click(),
 ]);
 expect(response.status()).toBe(200);
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByRole('button',{name:'Gantt Chart view',exact:true})).toBeVisible();
}

test('project task groups collapse independently and keep state across table and board views',async({page})=>{
 await login(page);
 const groups=page.locator('.project-task-group');
 await expect.poll(()=>groups.count()).toBeGreaterThan(1);await expect(groups.first()).toBeVisible();
 const first=groups.first(),second=groups.nth(1);
 const firstTask=await first.locator('.task-title').first().textContent();
 const secondTask=await second.locator('.task-title').first().textContent();
 const toggle=first.locator('.project-group-toggle');
 await expect(toggle).toHaveAccessibleName(/Collapse project group/);await expect(toggle).toHaveAttribute('aria-expanded','true');
 await toggle.click();
 await expect(toggle).toHaveAccessibleName(/Expand project group/);await expect(toggle).toHaveAttribute('aria-expanded','false');
 await expect(first.locator('.project-group-content')).toBeHidden();
 await expect(second.getByRole('button',{name:secondTask!.trim(),exact:true}).first()).toBeVisible();
 await expect(page.locator('.result-count')).not.toHaveText(/^0/);

 await page.getByRole('button',{name:'Board view',exact:true}).click();
 const boardGroups=page.locator('.project-task-group');
 await expect(boardGroups.first().locator('.project-group-content')).toBeHidden();
 await expect(boardGroups.nth(1).getByText(secondTask!.trim(),{exact:true}).first()).toBeVisible();

 await page.getByRole('button',{name:'Expand all project groups',exact:true}).click();
 await expect(boardGroups.first().locator('.project-group-content')).toBeVisible();
 await expect(boardGroups.first().getByText(firstTask!.trim(),{exact:true}).first()).toBeVisible();
 await page.getByRole('button',{name:'Collapse all project groups',exact:true}).click();
 await expect(boardGroups.first().locator('.project-group-content')).toBeHidden();
 await expect(boardGroups.nth(1).locator('.project-group-content')).toBeHidden();
});

test('project group toggles are keyboard accessible, shared with Gantt, and stay within mobile viewport',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await login(page);
 const response=await page.request.get('/api/data');
 await expect(response).toBeOK();
 const data=await response.json();
 const scheduled=data.data.tasks.find((task:{projectId:string;dueDate:string})=>task.dueDate&&data.data.projects.some((project:{id:string})=>project.id===task.projectId));
 expect(scheduled).toBeTruthy();
 const project=data.data.projects.find((row:{id:string})=>row.id===scheduled.projectId);
 const section=page.getByRole('region',{name:project.title,exact:true});
 const toggle=section.locator('.project-group-toggle');
 await expect(toggle).toHaveAccessibleName(`Collapse project group ${project.title}`);await toggle.focus();await page.keyboard.press('Enter');
 await expect(toggle).toHaveAccessibleName(`Expand project group ${project.title}`);await expect(toggle).toHaveAttribute('aria-expanded','false');

 await page.getByRole('button',{name:'Gantt Chart view',exact:true}).click();
 const chart=page.getByRole('region',{name:'Gantt Chart',exact:true});
 const ganttToggle=chart.locator('.gantt-project-row').filter({hasText:project.title}).locator('.project-group-toggle');
 await expect(ganttToggle).toHaveAccessibleName(`Expand project group ${project.title}`);await expect(ganttToggle).toHaveAttribute('aria-expanded','false');
 const controls=await ganttToggle.getAttribute('aria-controls');
 expect(controls).toBeTruthy();
 await expect(page.locator('#'+controls)).toBeHidden();
 await ganttToggle.click();
 await expect(ganttToggle).toHaveAccessibleName(`Collapse project group ${project.title}`);await expect(ganttToggle).toHaveAttribute('aria-expanded','true');
 await expect(page.locator('#'+controls)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

 await page.goto(`/tasks?project=${encodeURIComponent(project.id)}`);
 await expect(page.getByRole('button',{name:'Collapse all project groups',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Expand all project groups',exact:true})).toHaveCount(0);
});
