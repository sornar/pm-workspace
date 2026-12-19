import {test,expect} from '@playwright/test';
test('sidebar preserves link positions and DOM across expansion and navigation, with focus taking precedence',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const sidebar=page.getByTestId('desktop-sidebar');await expect(sidebar).toBeVisible();await page.mouse.move(800,250);await expect(sidebar).toHaveCSS('width','60px');
 const link=sidebar.getByRole('link',{name:'งานของทีม',exact:true});const original=await link.elementHandle();const collapsed=await link.boundingBox();
 await sidebar.hover();await expect(sidebar).toHaveCSS('width','300px');const expanded=await link.boundingBox();expect(expanded!.y).toBe(collapsed!.y);expect(expanded!.height).toBe(collapsed!.height);
 await link.click();await expect(page).toHaveURL(/\/tasks$/);await expect(link).toHaveAttribute('aria-current','page');expect(await original!.evaluate(el=>el.isConnected)).toBe(true);
 await page.mouse.move(900,250);await expect(sidebar).toHaveCSS('width','300px');
 await page.getByRole('textbox',{name:'ค้นหางาน',exact:true}).click();await expect(sidebar).toHaveCSS('width','60px');
 const rail=await sidebar.boundingBox();const icon=await link.locator('svg').boundingBox();expect(icon!.x).toBeGreaterThanOrEqual(rail!.x);expect(icon!.x+icon!.width).toBeLessThanOrEqual(rail!.x+rail!.width);expect(await sidebar.evaluate(el=>el.scrollLeft)).toBe(0);
 for(let i=0;i<3;i++){await sidebar.hover();await expect(sidebar).toHaveCSS('width','300px');await page.mouse.move(800,250);await expect(sidebar).toHaveCSS('width','60px');expect((await link.boundingBox())!.y).toBe(collapsed!.y);}
 for(const path of ['/issues','/changelog'])await expect(sidebar.locator(`nav a[href="${path}"]`)).toHaveCount(1);
 const icons=await sidebar.locator('nav a > svg').evaluateAll(nodes=>nodes.map(n=>n.innerHTML));expect(icons).toHaveLength(15);expect(new Set(icons).size).toBe(13);
 await page.emulateMedia({reducedMotion:'reduce'});await expect(sidebar).toHaveCSS('transition-duration','0s');
});
test('authenticated shell survives pending and failed route reads and retries without losing navigation',async({page},testInfo)=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 const sidebar=page.getByTestId('desktop-sidebar');await expect(sidebar).toBeVisible();
 const link=sidebar.getByRole('link',{name:'Team tasks',exact:true}),original=await link.elementHandle();
 let release!:()=>void,entered!:()=>void,first=true;
 const held=new Promise<void>(resolve=>{release=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 await page.route('**/api/task-context',async route=>{
  if(!first){await route.continue();return;}first=false;entered();await held;
  await route.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Task context unavailable'}}});
 });
 try{
  await sidebar.hover();await link.click();await started;
  await expect(page.getByTestId('route-data-state')).toContainText('Loading data');
  expect(await original!.evaluate(el=>el.isConnected)).toBe(true);await expect(link).toBeFocused();
  await expect(page.getByRole('button',{name:'Create task',exact:true})).toBeDisabled();
  await page.screenshot({path:testInfo.outputPath('authenticated-shell-loading.png')});
  release();await expect(page.getByTestId('route-data-state')).toContainText('Task context unavailable');
  expect(await original!.evaluate(el=>el.isConnected)).toBe(true);
  await page.getByTestId('route-data-state').getByRole('button',{name:'Retry',exact:true}).click();
  await expect(page.getByTestId('route-data-state')).toHaveCount(0);
  await expect(page.getByRole('textbox',{name:'Search tasks',exact:true})).toBeVisible();
  expect(await original!.evaluate(el=>el.isConnected)).toBe(true);
  await page.screenshot({path:testInfo.outputPath('authenticated-shell-recovered.png')});
 }finally{release();}
});

test('desktop sidebar expansion keeps compact desktop header and content geometry separated',async({page})=>{
 await page.setViewportSize({width:900,height:900});await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const sidebar=page.getByTestId('desktop-sidebar'),main=page.locator('.main-column'),breadcrumb=page.locator('.breadcrumb'),actions=page.locator('.topbar-right');
 await sidebar.hover();await expect(sidebar).toHaveAttribute('data-expanded','true');
 const [sideBox,mainBox,crumbBox,actionBox]=await Promise.all([sidebar.boundingBox(),main.boundingBox(),breadcrumb.boundingBox(),actions.boundingBox()]);
 expect(sideBox).not.toBeNull();expect(mainBox).not.toBeNull();expect(crumbBox).not.toBeNull();expect(actionBox).not.toBeNull();
 expect(sideBox!.x+sideBox!.width).toBeLessThanOrEqual(mainBox!.x+0.5);
 expect(crumbBox!.x+crumbBox!.width).toBeLessThanOrEqual(actionBox!.x);
 expect(actionBox!.x+actionBox!.width).toBeLessThanOrEqual(900);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await sidebar.evaluate(el=>getComputedStyle(el).transitionProperty)).not.toContain('width');
});

test('page-specific CTAs and mobile touch targets remain clear',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/projects');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'โปรเจกต์',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'สร้างงาน',exact:true})).toHaveCount(0);
 const create=page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true});expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44);await create.click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
 for(const button of await dialog.locator('.dialog-actions .button').all())expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
 await dialog.getByRole('button',{name:'ยกเลิก',exact:true}).click();await page.goto('/governance');await expect(page.getByRole('button',{name:'เพิ่มความเสี่ยง',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'สร้างงาน',exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
