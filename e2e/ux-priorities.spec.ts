import {test,expect} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

test.beforeEach(async({page})=>{
 await page.goto('/');await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();
});

test('task draft survives reload and dismiss requires a decision',async({page})=>{
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 const editor=page.getByRole('dialog');
 await editor.locator('input[maxlength="180"]').fill('Protected draft');
 await page.keyboard.press('Escape');
 await expect(editor.getByText('Discard unsaved changes?')).toBeVisible();
 await editor.getByRole('button',{name:'Keep editing'}).click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('Protected draft');
 page.once('dialog',d=>d.accept());await page.reload();
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('Protected draft');
 await editor.getByRole('button',{name:'Close dialog'}).click();
 await editor.getByRole('button',{name:'Discard changes',exact:true}).click();
 await expect(editor).not.toBeVisible();
 await page.getByRole('button',{name:'Create task',exact:true}).first().click();
 await expect(editor.locator('input[maxlength="180"]')).toHaveValue('');
});

test('dashboard queues, visible filters, owners and navigation work on desktop and mobile',async({page},testInfo)=>{
 await page.screenshot({path:testInfo.outputPath('ux-priorities-desktop.png')});
 const metric=page.locator('a.metric-card[href="/tasks?queue=overdue"]');
 const expected=Number(await metric.locator('strong').innerText());await metric.click();
 await expect(page.locator('.result-count')).toContainText(String(expected));
 await expect(page.getByLabel('Active filters')).toBeVisible();
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await page.locator('.advanced-filters select').first().selectOption('HIGH');
 await page.getByRole('button',{name:'Filters',exact:true}).click();
 await expect(page.getByLabel('Active filters')).toContainText('High');
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await page.getByRole('button',{name:'Board view',exact:true}).click();
 await expect(page.locator('.board-owner').first()).toBeVisible();
 await expect(page.locator('.board-owner > span:last-child').first()).not.toBeEmpty();
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:'Open menu',exact:true}).click();
 const menu=page.getByRole('dialog',{name:'Main menu'});
 await expect(menu.getByRole('group',{name:'Management',exact:true})).toBeVisible();
 await menu.getByText('Getting started',{exact:true}).click();
 await expect(menu.getByText(/Start with follow-up work/)).toBeVisible();
 await menu.getByRole('link',{name:'Reviews',exact:true}).last().scrollIntoViewIfNeeded();
 await page.screenshot({path:testInfo.outputPath('ux-priorities-mobile.png')});
});

test('task detail exposes the existing next action before secondary detail sections',async({page},testInfo)=>{
 await page.goto('/tasks');
 await page.locator('.task-title').first().click();
 const dialog=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(dialog).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('task-detail-before-next-action.png')});
 const nextAction=dialog.getByTestId('task-next-action');
 await expect(nextAction).toBeVisible();
 await nextAction.click();
 await expect(dialog.locator('#task-next-action-controls')).toBeInViewport();
});
