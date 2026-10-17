import {test,expect,type Page} from '@playwright/test';

async function login(page:Page,member='Pakkad · Demo PM'){
 await page.goto('/');
 await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('Ctrl+K searches, arrows select, Enter navigates without refetching workspace data',async({page})=>{
 await login(page);
 let workspaceReads=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/data')workspaceReads++;});
 await page.keyboard.press('Control+K');
 const dialog=page.getByRole('dialog',{name:'Search workspace'});
 await expect(dialog).toBeVisible();
 const readsAfterOpen=workspaceReads;
 const input=dialog.getByRole('combobox',{name:'Search workspace'});
 await input.fill('Ordering');
 await expect(dialog.getByRole('option').first()).toBeVisible();
 expect(workspaceReads).toBe(readsAfterOpen);
 await page.keyboard.press('ArrowDown');
 await page.keyboard.press('Enter');
 await expect(page).toHaveURL(/task=|project=|workstream=/);
});

test('Escape closes the palette and restores focus to the visible search trigger',async({page})=>{
 await login(page);
 const trigger=page.getByRole('button',{name:'Search workspace',exact:true});
 await trigger.click();
 const dialog=page.getByRole('dialog',{name:'Search workspace'});
 await expect(dialog).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(dialog).toHaveCount(0);
 await expect(trigger).toBeFocused();
});

test('missing or unauthorized task links do not open an unrelated record',async({page})=>{
 await login(page,'Mali · Demo');
 await page.goto('/tasks?task=missing-task');
 await expect(page.getByRole('dialog',{name:/Task details|รายละเอียดงาน/})).toHaveCount(0);
 await expect(page.locator('.global-error')).toHaveCount(0);
});
