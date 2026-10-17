import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('Workspace and Smart KPI use one Thai/English font family and progress does not animate width',async({page})=>{
 await page.setViewportSize({width:1280,height:720});
 await login(page);
 const workspaceFont=await page.locator('body').evaluate(el=>getComputedStyle(el).fontFamily);
 expect(workspaceFont).toContain('Noto Sans Thai');
 expect(workspaceFont).not.toContain('Inter');
 expect(await page.evaluate(async()=>{await document.fonts.ready;return document.fonts.check('14px "Noto Sans Thai"');})).toBe(true);
 const progress=page.locator('.progress-track>span').first();
 await expect(progress).toBeAttached();
 const progressMotion=await progress.evaluate(el=>({property:getComputedStyle(el).transitionProperty,duration:getComputedStyle(el).transitionDuration}));
 expect(progressMotion.property).not.toContain('width');
 expect(progressMotion.duration.split(',').every(value=>parseFloat(value)===0)).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

 await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();
 const kpiFont=await frame.locator('body').evaluate(el=>getComputedStyle(el).fontFamily);
 expect(kpiFont).toBe(workspaceFont);
 expect(await frame.locator('body').evaluate(async()=>{await document.fonts.ready;return document.fonts.check('14px "Noto Sans Thai"');})).toBe(true);
});

test('reduced motion resolves discretionary transitions to zero duration',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});
 await login(page);
 const motion=await page.getByRole('button',{name:'Create task',exact:true}).evaluate(el=>({
  duration:getComputedStyle(el).transitionDuration,
  property:getComputedStyle(el).transitionProperty,
 }));
 expect(motion.duration.split(',').every(value=>parseFloat(value)===0)).toBe(true);
 expect(motion.property).not.toContain('width');
});
