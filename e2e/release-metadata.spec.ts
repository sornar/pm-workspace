import {test,expect} from '@playwright/test';

test('About uses release metadata for version and build identity',async({page})=>{
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByTestId('app-version')).toHaveText('2.0.0');
 await expect(page.getByTestId('build-sha')).toHaveText(/local|[0-9a-f]{7}/);
 await expect(page.getByRole('heading',{name:/2\.0\.0/})).toBeVisible();
});
