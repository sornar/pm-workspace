import {test,expect,type Page} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

async function login(page:Page,member='Pakkad · Demo PM'){
 await page.goto('/actions');
 await signInDemo(page,new RegExp(member));
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('PM Action Center opens an existing review workflow',async({page})=>{
 await login(page);
 let taskTableReads=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/tasks')taskTableReads++;});
 const action=page.locator('[data-action-kind="TASK_REVIEW"]').first();
 await expect(action).toBeVisible();
 await action.getByRole('link').click();
 await expect(page).toHaveURL(/\/reviews\?task=/);
 await expect(page.getByRole('dialog',{name:/รายละเอียดงาน|Task details/})).toBeVisible();
 expect(taskTableReads).toBe(0);
});

test('member Action Center omits access and governance-decision actions',async({page})=>{
 await login(page,'Mali · Demo');
 await expect(page.getByRole('status').filter({hasText:/^(Showing \d+ of \d+ actions|แสดง \d+ จาก \d+ รายการ)$/})).toBeVisible();
 await expect(page.locator('[data-action-category="access"]')).toHaveCount(0);
 await expect(page.locator('[data-action-kind="GOVERNANCE_DECISION"]')).toHaveCount(0);
});

test('Action Center reloads actor-scoped data after sign-out and actor switch',async({page})=>{
 let actionReads=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/actions')actionReads++;});
 await login(page);
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();
 await signInDemo(page,/Mali · Demo/);
 await expect(page.locator('.sidebar-identity')).toContainText('Mali');
 await expect(page.getByRole('status').filter({hasText:/^(Showing \d+ of \d+ actions|แสดง \d+ จาก \d+ รายการ)$/})).toBeVisible();
 await expect(page.locator('[data-action-category="access"]')).toHaveCount(0);
 await expect(page.locator('[data-action-kind="GOVERNANCE_DECISION"]')).toHaveCount(0);
 expect(actionReads).toBeGreaterThanOrEqual(2);
});
