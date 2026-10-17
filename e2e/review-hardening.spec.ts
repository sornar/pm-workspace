import {test,expect} from '@playwright/test';
test('missing Web Locks is announced at startup and disables the first task action',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(Navigator.prototype,'locks',{get:()=>undefined,configurable:true}));
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 await expect(page.getByRole('alert').filter({hasText:'Web Locks'})).toContainText('Web Locks');
 await expect(page.getByRole('button',{name:'สร้างงาน',exact:true}).first()).toBeDisabled();
});
test('fresh route navigation retains workspace data and KPI audit uses Bangkok time in a US browser',async({browser})=>{
 const context=await browser.newContext({timezoneId:'America/Los_Angeles'});const page=await context.newPage();
 let reads=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/data')reads++;});
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 expect(reads).toBe(0); // Overview uses scoped reads; it has no aggregate to retain yet.
 const firstAggregate=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.request().method()==='GET');
 await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'ตั้งค่า',exact:true}).click();await expect(page).toHaveURL(/\/settings$/);
 expect((await firstAggregate).ok()).toBe(true);await expect(page.getByRole('button',{name:'รีเฟรช',exact:true})).toBeEnabled();
 expect(reads).toBe(1);reads=0;
 await page.route('**/api/kpi/audit?*',route=>route.fulfill({json:[{id:'test-audit',actorId:'pm',actorName:'Test PM',action:'CREATE',kpiId:1,createdAt:'2026-09-14T03:04:05.000Z',before:null,after:{}}]}));
 await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'ประวัติกิจกรรม',exact:true}).click();await expect(page).toHaveURL(/\/activity$/);
 expect(reads).toBe(0);await page.getByRole('button',{name:'English',exact:true}).click();await page.getByRole('button',{name:'KPI audit & imports',exact:true}).click();
 await expect(page.locator('summary').filter({hasText:'Test PM'})).toContainText('10:04:05');
 await context.close();
});
