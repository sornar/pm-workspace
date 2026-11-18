import {test,expect} from '@playwright/test';
test('a committed command with a lost response survives reload and retries once',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 const requestIds:string[]=[];
 await page.route('**/api/commands',async route=>{
  requestIds.push(route.request().postDataJSON().requestId);
  if(requestIds.length===1){const response=await route.fetch();expect(response.ok()).toBeTruthy();await route.abort('failed');}
  else await route.continue();
 });
 const title=`Recovery ${Date.now()}`;
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});
 await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.reload();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ลองคำขอเดิมอีกครั้ง',exact:true}).click();
 await expect(page.getByText('ยังไม่ยืนยันผลคำขอเดิม',{exact:true})).toBeHidden();
 expect(requestIds).toHaveLength(2);expect(requestIds[1]).toBe(requestIds[0]);
 const response=await page.request.get('/api/data');const {data}=await response.json();
 expect(data.tasks.filter((task:{title:string})=>task.title===title)).toHaveLength(1);
});
