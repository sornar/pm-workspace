import {test,expect} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const wcag=['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22a','wcag22aa'];

test('cross-team portfolio uses scoped bootstrap/API data without the legacy aggregate',async({page})=>{
 let aggregateRequests=0;
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.route('**/api/data',route=>{aggregateRequests++;return route.abort();});
 await page.goto('/portfolio');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'Cross-team portfolio',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Cross-team portfolio'})).toBeVisible();
 await expect(page.getByTestId('portfolio-team').first()).toBeVisible();
 await expect(page.getByText('Outcomes',{exact:true}).first()).toBeVisible();
 await expect(page.getByText('FTE',{exact:true}).first()).toBeVisible();
 expect(aggregateRequests).toBe(0);
});

test('cross-team portfolio remains accessible and document-width safe on mobile',async({page})=>{
 await page.setViewportSize({width:320,height:800});
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/portfolio');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'Cross-team portfolio',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 const results=await new AxeBuilder({page}).withTags(wcag).analyze();
 expect(results.violations.filter(v=>v.impact==='critical'||v.impact==='serious').map(v=>v.id)).toEqual([]);
});
