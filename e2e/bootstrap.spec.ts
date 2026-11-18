import {test,expect} from '@playwright/test';

test('migrated Action Center shell boots and searches without the legacy aggregate endpoint',async({page})=>{
 let aggregateRequests=0;
 await page.route('**/api/data',route=>{aggregateRequests++;return route.abort();});
 await page.goto('/actions');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'รายการที่ต้องดำเนินการ',exact:true})).toBeVisible();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:/ค้นหาในพื้นที่ทำงาน/}).click();
 const search=page.getByRole('combobox',{name:/ค้นหาในพื้นที่ทำงาน/});await search.fill('task');
 await expect(page.getByRole('dialog',{name:/ค้นหาในพื้นที่ทำงาน/})).toBeVisible();
 expect(aggregateRequests).toBe(0);
});

test('default Task table boots from narrow Task reads without the legacy aggregate endpoint',async({page})=>{
 let aggregateRequests=0;
 await page.route('**/api/data',route=>{aggregateRequests++;return route.abort();});
 await page.goto('/tasks');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'งานทั้งหมดของทีม',exact:true})).toBeVisible();
 await expect(page.locator('.task-title').first()).toBeVisible();
 expect(aggregateRequests).toBe(0);
});
