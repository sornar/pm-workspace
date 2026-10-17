import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.goto('/settings');
}

test('Work Calendar separates the ReUI month surface and exception editing into clear sections',async({page})=>{
 await page.setViewportSize({width:1280,height:720});
 await login(page);
 const calendar=page.getByRole('region',{name:'Work calendar',exact:true});
 await expect(calendar.getByRole('heading',{name:'Calendar preview',exact:true})).toBeVisible();
 await expect(calendar.getByRole('heading',{name:'Calendar exceptions',exact:true})).toBeVisible();
 const preview=calendar.locator('.work-calendar-preview');
 const editor=calendar.locator('.work-calendar-editor');
 const [previewBox,editorBox]=await Promise.all([preview.boundingBox(),editor.boundingBox()]);
 expect(previewBox).not.toBeNull();expect(editorBox).not.toBeNull();
 expect(editorBox!.y-(previewBox!.y+previewBox!.height)).toBeGreaterThanOrEqual(20);
 await expect(preview.locator('[data-slot="event-calendar"]')).toBeVisible();
 await expect(preview.locator('[data-work-calendar-date]')).toHaveCount(42);
});

test('ReUI Work Calendar remains contained on a 320px viewport',async({page})=>{
 await page.setViewportSize({width:320,height:800});
 await login(page);
 const calendar=page.getByRole('region',{name:'Work calendar',exact:true});
 const reui=calendar.locator('[data-slot="event-calendar"]');
 await expect(reui).toBeVisible();
 const geometry=await reui.evaluate(el=>({clientWidth:el.clientWidth,scrollWidth:el.scrollWidth}));
 expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth+1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await expect(calendar.getByRole('heading',{name:'Calendar exceptions',exact:true})).toBeVisible();
});
