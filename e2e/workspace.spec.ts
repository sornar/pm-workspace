import {test,expect} from '@playwright/test';
test('sidebar, task creation, and basic dashboard workflow',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 const sidebar=page.getByTestId('desktop-sidebar');await page.mouse.move(900,400);await expect(sidebar).toHaveCSS('width','60px');
 await sidebar.hover();await expect(sidebar).toHaveCSS('width','300px');
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).first().click();
 const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่'});await dialog.getByLabel('ชื่องาน *').fill('E2E task '+Date.now());await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');
 await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();await expect(dialog).not.toBeVisible();
 await expect(page.getByRole('status').filter({hasText:'บันทึกแล้ว'})).toContainText('บันทึกแล้ว');
});
test('mobile sidebar opens and closes accessibly',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const opener=page.getByRole('button',{name:'เปิดเมนู'});await opener.click();const menu=page.getByRole('dialog',{name:'เมนูหลัก'});await expect(menu).toBeVisible();
 const close=page.getByRole('button',{name:'ปิดเมนู',exact:true});await expect(close).toBeFocused();await page.keyboard.press('Escape');await expect(menu).not.toBeVisible();await expect(opener).toBeFocused();
 await opener.click();await expect(close).toBeFocused();await close.click();await expect(menu).not.toBeVisible();await expect(opener).toBeFocused();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});
