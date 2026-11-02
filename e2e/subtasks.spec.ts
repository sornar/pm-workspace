import {test,expect} from '@playwright/test';
test('tasks group by project and subtasks can be created, opened, filtered and reloaded',async({page})=>{
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'งานทั้งหมดของทีม',exact:true})).toBeVisible();
 const data=(await (await page.request.get('/api/data')).json()).data;
 const parent=data.tasks.find((t:any)=>t.projectId&&!t.requiresReview&&!['DONE','CANCELLED'].includes(t.status));
 const project=data.projects.find((p:any)=>p.id===parent.projectId);
 const group=page.getByRole('region',{name:project.title,exact:true});await expect(group).toBeVisible();
 await group.getByRole('button',{name:parent.title,exact:true}).click();await page.getByRole('button',{name:'เพิ่มงานย่อย',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'สร้างงานย่อย',exact:true});await expect(editor).toBeVisible();
 const title=`Subtask ${Date.now()}`;await editor.getByLabel('ชื่องาน *').fill(title);await editor.getByLabel('Work Type').selectOption(parent.workType);await editor.getByLabel('Estimate hours').fill('4');
 await expect(editor.getByLabel('โปรเจกต์',{exact:true})).toBeDisabled();await expect(editor.getByLabel('โปรเจกต์',{exact:true})).toHaveValue(parent.projectId);
 await editor.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 const detail=page.getByRole('dialog');await expect(detail.getByRole('heading',{name:title,exact:true})).toBeVisible();
 await detail.getByRole('button',{name:parent.title,exact:true}).click();
 await expect(detail.getByRole('region',{name:'งานย่อย',exact:true}).getByRole('button',{name:new RegExp(title)})).toBeVisible();
 await detail.getByRole('button',{name:'ปิดหน้าต่าง',exact:true}).click();await page.reload();
 await expect(group).toBeVisible();
 const child=group.getByRole('button',{name:title,exact:true});
 for(let pageNumber=0;pageNumber<10&&!(await child.isVisible());pageNumber++){
  const more=page.getByRole('button',{name:'แสดงงานเพิ่ม',exact:true});
  if(!(await more.isVisible()))break;
  const previous=await page.locator('.task-table tbody tr').count();
  await more.click();
  await expect.poll(()=>page.locator('.task-table tbody tr').count()).toBeGreaterThan(previous);
 }
 await expect(child).toBeVisible();
 await page.getByRole('textbox',{name:'ค้นหางาน',exact:true}).fill(title);await expect(page.locator('.task-table tbody tr')).toHaveCount(1);
 await page.getByRole('button',{name:'มุมมองบอร์ด',exact:true}).click();await expect(page.locator('.board-card').filter({hasText:title})).toBeVisible();
 await page.getByRole('button',{name:'มุมมอง Gantt Chart',exact:true}).click();await expect(page.getByRole('region',{name:'Gantt Chart',exact:true}).getByRole('button',{name:title,exact:true})).toBeVisible();
 await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:title,exact:true}).click();
 const bounds=await detail.boundingBox();expect(bounds!.width).toBeLessThanOrEqual(390);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

