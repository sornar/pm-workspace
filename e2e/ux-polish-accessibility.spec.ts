import {test,expect,type Page} from '@playwright/test';
async function login(page:Page){await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();}

test('FTE drawer localizes editable controls and keyboard Escape restores the invoking control',async({page})=>{
 await login(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await page.goto('/fte');
 const table=page.getByRole('table',{name:'ความจุสมาชิก',exact:true});await expect(table).toBeVisible();const opener=table.getByRole('button').first();await opener.click();
 const dialog=page.getByRole('dialog');await dialog.getByRole('tab',{name:'ใช้จริง',exact:true}).click();
 await dialog.getByLabel('รูปแบบบันทึก',{exact:true}).selectOption('CLOCK');
 await expect(dialog.getByLabel('วันที่ทำงานจริง',{exact:true})).toBeVisible();await expect(dialog.getByLabel('เวลาเริ่มทำงาน',{exact:true})).toBeVisible();await expect(dialog.getByLabel('เวลาสิ้นสุดทำงาน',{exact:true})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'เพิ่ม Actual',exact:true})).toBeVisible();
 await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(opener).toBeFocused();
});

test('Planning status shortcuts filter their own counts and save remains visible with a long task tree',async({page})=>{
 await login(page);await page.goto('/projects?section=templates');await page.getByRole('button',{name:'Ready to use',exact:false}).click();
 await expect(page).toHaveURL(/(?:\?|&)status=PUBLISHED(?:&|$)/);await expect(page.locator('.planning-filters select').first()).toHaveValue('PUBLISHED');
 await page.getByRole('button',{name:'New template',exact:true}).click();const dialog=page.getByRole('dialog');
 await dialog.getByLabel('Template name *',{exact:true}).fill('Local layout test');
 for(let i=0;i<5;i++){await dialog.getByRole('button',{name:'Add task',exact:true}).click();await dialog.getByLabel('Task title *',{exact:true}).nth(i).fill(`Task ${i}`);}
 await dialog.locator('.dialog-surface').evaluate(el=>el.scrollTop=0);
 const save=dialog.getByRole('button',{name:'Save template',exact:true});const box=await save.boundingBox();expect(box).not.toBeNull();expect(box!.y+box!.height).toBeLessThanOrEqual(960);
 await expect(save).toBeInViewport();await page.keyboard.press('Escape');await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
});
