import {test,expect} from '@playwright/test';

test('roadmap uses live projects, supports expansion, show more, status filters and mobile task details',async({page})=>{
 await page.goto('/tasks?view=roadmap');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'งานทั้งหมดของทีม',exact:true})).toBeVisible();
 const snapshot=await (await page.request.get('/api/data')).json();const project=snapshot.data.projects.find((p:{archived:boolean})=>!p.archived);const prefix=`Roadmap ${Date.now()}`;
 for(let i=0;i<6;i++){const response=await page.request.post('/api/commands',{headers:{'X-CSRF-Token':snapshot.session.csrf,Origin:new URL(page.url()).origin},data:{requestId:crypto.randomUUID(),command:{type:'CREATE_TASK',fields:{title:`${prefix} ${i}`,projectId:project.id,workstream:'MASTER_DATA',workType:'PROJECT',estimatedHours:8}}}});expect(response.ok(),await response.text()).toBe(true);}
 await page.reload();await page.getByRole('textbox',{name:'ค้นหางาน',exact:true}).fill(prefix);
 const roadmap=page.getByRole('region',{name:'แผนงานโครงการ',exact:true});await expect(roadmap).toBeVisible();
 const trigger=roadmap.getByRole('button',{name:new RegExp(project.title)});await expect(trigger).toHaveAttribute('aria-expanded','true');
 await expect(roadmap.locator('.roadmap-task-card')).toHaveCount(4);await roadmap.getByRole('button',{name:'แสดงเพิ่มเติม',exact:true}).click();await expect(roadmap.locator('.roadmap-task-card')).toHaveCount(6);
 await trigger.click();await expect(roadmap.getByRole('button',{name:`${prefix} 0`,exact:true})).not.toBeVisible();await trigger.click();
 await roadmap.getByRole('tab',{name:'กำลังทำ',exact:true}).click();await expect(roadmap.getByRole('status')).toHaveText('ไม่พบงานในมุมมองนี้');
 await roadmap.getByRole('tab',{name:'ทั้งหมด',exact:true}).click();await page.setViewportSize({width:390,height:844});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await roadmap.getByRole('button',{name:`${prefix} 0`,exact:true}).click();await expect(page.getByRole('dialog').getByRole('heading',{name:`${prefix} 0`,exact:true})).toBeVisible();
});

test('account menu navigates, persists themes, follows system changes and signs out',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:'English',exact:true}).click();await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const trigger=page.getByRole('button',{name:'Account menu',exact:true});await expect(trigger).toBeVisible();
 await trigger.click();await page.getByRole('menuitem',{name:'Theme',exact:true}).hover();await page.getByRole('menuitemradio',{name:'Dark',exact:true}).click();await expect(page.locator('html')).toHaveClass(/dark/);
 await page.reload();await expect(page.locator('html')).toHaveClass(/dark/);await trigger.click();await page.getByRole('menuitem',{name:'Theme',exact:true}).hover();await page.getByRole('menuitemradio',{name:'System default',exact:true}).click();
 await page.emulateMedia({colorScheme:'light'});await expect(page.locator('html')).not.toHaveClass(/dark/);await page.emulateMedia({colorScheme:'dark'});await expect(page.locator('html')).toHaveClass(/dark/);
 await trigger.click();await page.getByRole('menuitem',{name:'Notifications',exact:true}).hover();await expect(page.getByRole('menuitem',{name:'Email',exact:true})).toHaveAttribute('data-disabled','');await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await page.setViewportSize({width:390,height:844});await trigger.click();await page.getByRole('menuitem',{name:'Settings',exact:true}).click();await expect(page).toHaveURL(/\/settings$/);
 await trigger.click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:/Pakkad · Demo PM/})).toBeVisible();
});

