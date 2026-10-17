import {test,expect} from '@playwright/test';

test('PM creates and edits a workstream used by tasks, filters and dashboard',async({page})=>{
 const name=`Support ${Date.now()}`,renamed=`${name} Updated`,title=`Task for ${name}`;
 await page.goto('/settings');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const groups=page.getByRole('region',{name:'กลุ่มงาน',exact:true});
 await groups.getByRole('button',{name:'สร้างกลุ่มงาน',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'สร้างกลุ่มงานใหม่',exact:true});
 await dialog.getByLabel('ชื่อกลุ่มงาน *').fill(name);await dialog.getByLabel('คำอธิบาย',{exact:true}).fill('Handle customer questions');
 await dialog.getByRole('button',{name:'บันทึกกลุ่มงาน'}).click();await expect(dialog).not.toBeVisible();
 await expect(groups.getByRole('heading',{name,exact:true})).toBeVisible();
 await groups.getByRole('button',{name:'สร้างกลุ่มงาน',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'สร้างกลุ่มงานใหม่',exact:true});
 await dialog.getByLabel('ชื่อกลุ่มงาน *').fill(name.toLowerCase());await dialog.getByRole('button',{name:'บันทึกกลุ่มงาน'}).click();
 await expect(dialog.getByRole('alert')).toContainText('มีกลุ่มงานชื่อนี้ในทีมแล้ว');await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();
 await page.goto('/tasks');await page.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 const taskDialog=page.getByRole('dialog',{name:'สร้างงานใหม่',exact:true});
 await taskDialog.getByLabel('ชื่องาน *').fill(title);await taskDialog.getByLabel('กลุ่มงาน *').selectOption({label:name});await taskDialog.getByLabel('Work Type').selectOption('BAU');await taskDialog.getByLabel('Estimate hours').fill('8');
 await taskDialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();await expect(taskDialog).not.toBeVisible();
 await page.getByRole('dialog').getByRole('button',{name:'ปิดหน้าต่าง'}).click();
 await page.goto('/settings');await groups.getByRole('button',{name:`แก้ไขกลุ่มงาน ${name}`,exact:true}).click();
 dialog=page.getByRole('dialog',{name:'แก้ไขกลุ่มงาน',exact:true});
 await dialog.getByLabel('ชื่อกลุ่มงาน *').fill(renamed);await dialog.getByRole('button',{name:'บันทึกกลุ่มงาน'}).click();await expect(dialog).not.toBeVisible();
 await page.reload();await expect(groups.getByRole('heading',{name:renamed,exact:true})).toBeVisible();
 await page.screenshot({path:'.data/workstreams-desktop.png',fullPage:true});
 await page.goto('/tasks');await page.getByRole('combobox',{name:'กรองกลุ่มงาน'}).selectOption({label:renamed});
 const row=page.getByRole('row').filter({has:page.getByRole('button',{name:title,exact:true})});
 await expect(row).toContainText(renamed);await expect(page.locator('tbody tr')).toHaveCount(1);
 await page.goto('/');const card=page.locator('.workstream-card').filter({has:page.getByRole('heading',{name:renamed,exact:true})});
 await expect(card).toContainText('1 งานทั้งหมด');
});

test('members can view workstreams but cannot modify them in UI or API',async({page})=>{
 await page.goto('/settings');await page.getByRole('button',{name:/Mali · Demo/}).click();
 const groups=page.getByRole('region',{name:'กลุ่มงาน',exact:true});
 await expect(groups.getByRole('heading',{name:'Master Data',exact:true})).toBeVisible();
 await expect(groups.getByRole('button',{name:'สร้างกลุ่มงาน',exact:true})).toHaveCount(0);
 await expect(groups.getByRole('button',{name:/แก้ไขกลุ่มงาน/})).toHaveCount(0);
 const status=await page.evaluate(async()=>{
  const data=await (await fetch('/api/data')).json();
  return (await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command:{type:'CREATE_WORKSTREAM',teamId:'MASTER_ORDER_ALLOCATION',name:'Unauthorized group'}})})).status;
 });expect(status).toBe(403);
});

test('workstream settings and create dialog fit a mobile viewport',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/settings');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const groups=page.getByRole('region',{name:'กลุ่มงาน',exact:true});
 await groups.getByRole('button',{name:'สร้างกลุ่มงาน',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'สร้างกลุ่มงานใหม่',exact:true});await expect(dialog.getByLabel('ชื่อกลุ่มงาน *')).toBeVisible();
 const bounds=await dialog.boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(390);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:'.data/workstreams-mobile.png',fullPage:true});
});

test('PM deactivates and restores workstreams without removing existing tasks',async({page})=>{
 await page.goto('/settings');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const groups=page.getByRole('region',{name:'กลุ่มงาน',exact:true});
 await groups.getByRole('button',{name:'ปิดใช้งานกลุ่มงาน Master Data',exact:true}).click();
 await expect(groups.getByRole('button',{name:'เปิดใช้งานกลุ่มงาน Master Data',exact:true})).toBeVisible();
 await page.reload();await expect(groups.getByRole('button',{name:'เปิดใช้งานกลุ่มงาน Master Data',exact:true})).toBeVisible();
 await page.goto('/tasks');await page.getByRole('button',{name:'สร้างงาน',exact:true}).click();
 const dialog=page.getByRole('dialog');await expect(dialog.getByLabel('กลุ่มงาน *').locator('option[value="MASTER_DATA"]')).toHaveCount(0);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();
 await page.getByRole('combobox',{name:'กรองกลุ่มงาน'}).selectOption('MASTER_DATA');await expect(page.locator('tbody tr').first()).toBeVisible();
 await page.goto('/settings');await groups.getByRole('button',{name:'เปิดใช้งานกลุ่มงาน Master Data',exact:true}).click();
 await expect(groups.getByRole('button',{name:'ปิดใช้งานกลุ่มงาน Master Data',exact:true})).toBeVisible();
});
