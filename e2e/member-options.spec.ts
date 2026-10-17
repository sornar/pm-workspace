import {test,expect} from '@playwright/test';
test('assignment menus distinguish unconfigured active accounts without removing their existing permissions',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();
 await page.route('**/api/data',async route=>{const response=await route.fetch();const body=await response.json();const seed=body.data.members.find((row:{active:boolean})=>row.active)??body.data.members[0];body.data.members.push({...seed,id:'unconfigured-account',name:'Unconfigured account',email:'unconfigured@example.invalid',active:true,defaultWeeklyCapacityHours:null});await route.fulfill({response,json:body});});
 await page.reload();await page.getByRole('button',{name:'Create task',exact:true}).click();const dialog=page.getByRole('dialog');
 const group=dialog.locator('optgroup[label="Other active accounts — capacity not configured"]'),option=group.getByRole('option',{name:'Unconfigured account',exact:true});await expect(option).toHaveCount(1);await expect(option).not.toBeDisabled();
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.goto('/projects?section=templates');await page.getByRole('button',{name:'New template',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
 await page.goto('/projects?section=plans');await page.getByRole('button',{name:'New blank plan',exact:true}).click();const planGroup=page.getByRole('dialog').locator('optgroup[label="Other active accounts — capacity not configured"]');await expect(planGroup.getByRole('option',{name:'Unconfigured account',exact:true})).toHaveCount(1);
});
