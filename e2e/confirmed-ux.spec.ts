import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
});

test('project drafts require discard, recover after reload, and cannot close during save',async({page})=>{
 await page.goto('/projects');await page.getByRole('button',{name:'Create project',exact:true}).click();
 const dialog=page.getByRole('dialog');const title=dialog.locator('input[maxlength="180"]');
 await title.fill('Protected project '+Date.now());await dialog.locator('textarea').fill('Retain this description');
 await page.keyboard.press('Escape');await expect(dialog.getByText('Discard unsaved changes?')).toBeVisible();
 await dialog.getByRole('button',{name:'Keep editing'}).click();
 page.once('dialog',d=>d.accept());await page.reload();
 await page.getByRole('button',{name:'Create project',exact:true}).click();
 await expect(dialog.locator('textarea')).toHaveValue('Retain this description');
 await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeVisible();
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/commands',async route=>{await gate;await route.continue();});
 await dialog.getByRole('button',{name:'Save project',exact:true}).click();
 await expect(dialog.getByRole('button',{name:'Close dialog'})).toBeDisabled();
 await page.keyboard.press('Escape');await expect(dialog).toBeVisible();release();
 await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'Create project',exact:true}).click();await expect(title).toHaveValue('');
 await title.fill('Discard this draft');await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await dialog.getByRole('button',{name:'Discard changes',exact:true}).click();
 await page.getByRole('button',{name:'Create project',exact:true}).click();await expect(title).toHaveValue('');
});

test('cleared queues stay cleared and filter/view URLs survive reload and navigation',async({page})=>{
 await page.goto('/tasks?queue=overdue');
 await page.getByRole('button',{name:'Clear Queue: Overdue tasks',exact:true}).click();
 await expect(page).toHaveURL(/\/tasks$/);await page.reload();await expect(page.getByLabel('Active filters')).toHaveCount(0);
 await page.getByRole('button',{name:'Board view'}).click();
 await page.getByRole('combobox',{name:'Filter status',exact:true}).selectOption('CANCELLED');
 await expect(page.getByRole('combobox',{name:'Filter status',exact:true}).locator('option:checked')).toHaveText('Cancelled');
 await expect(page).toHaveURL(/view=board.*status=CANCELLED/);await page.reload();
 await expect(page.getByRole('button',{name:'Board view'})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('combobox',{name:'Filter status',exact:true})).toHaveValue('CANCELLED');
 await page.goto('/projects');await page.goBack();await expect(page.getByRole('combobox',{name:'Filter status',exact:true})).toHaveValue('CANCELLED');
 await page.getByLabel('Active filters').getByRole('button',{name:'Clear filters',exact:true}).click();
 await expect(page).toHaveURL(/\/tasks\?view=board$/);
});

test('mobile task essentials fit and rendered help contrast and touch targets meet the requested floor',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/tasks?queue=overdue');
 const item=page.locator('.mobile-task-item').first();await expect(item).toBeVisible();
 await expect(item.getByText('Owner',{exact:true})).toBeVisible();await expect(item.getByText('Due date',{exact:true})).toBeVisible();
 await expect(item.locator('.status-badge')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 for(const selector of ['.mobile-topbar .icon-button','.language-toggle button','.account-menu-trigger','.view-toggle button','.active-task-filters button','.mobile-task-title']){
  const sizes=await page.locator(selector).evaluateAll(elements=>elements.filter(e=>e.getClientRects().length).map(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})));
  expect(sizes.length).toBeGreaterThan(0);for(const size of sizes){expect(size.height,selector).toBeGreaterThanOrEqual(44);expect(size.width,selector).toBeGreaterThanOrEqual(44);}
 }
 await page.screenshot({path:'.data/confirmed-ux-mobile-tasks.png'});
 await page.getByRole('button',{name:'Open menu'}).click();
 const menu=page.getByRole('dialog',{name:'Main menu'});await menu.getByText('Getting started',{exact:true}).click();
 for(const dark of [false,true]){
  await page.evaluate(value=>document.documentElement.classList.toggle('dark',value),dark);
  const measured=await menu.locator('.sidebar-help p').evaluate(el=>{
   const canvas = document.createElement('canvas');
   canvas.width = canvas.height = 1;
   const context = canvas.getContext('2d', {colorSpace:'srgb'});
   if (!context) throw new Error('Canvas 2D is required to measure contrast');
   // Paint computed CSS colors in sRGB, including alpha and CSS Color 4 values.
   const paint = (color:string) => {
    context.fillStyle = '#010203';
    context.fillStyle = color;
    const first = context.fillStyle;
    context.fillStyle = '#040506';
    context.fillStyle = color;
    if (context.fillStyle !== first) throw new Error(`Canvas could not render ${color}`);
    context.fillRect(0, 0, 1, 1);
   };
   const luminance = () => {
    const [r,g,b] = context.getImageData(0,0,1,1).data;
    const linear = (value:number) => {
     const channel = value / 255;
     return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    };
    return .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
   };
   const layers:string[] = [];
   for (let node:Element|null = el; node; node = node.parentElement) {
    layers.push(getComputedStyle(node).backgroundColor);
   }
   paint('#fff');
   for (const layer of layers.reverse()) paint(layer);
   const background = luminance();
   const style = getComputedStyle(el);
   paint(style.color);
   const foreground = luminance();
   return {
    contrast:(Math.max(foreground,background) + .05) / (Math.min(foreground,background) + .05),
    font:parseFloat(style.fontSize),
   };
  });
  console.log('Measured help',JSON.stringify({theme:dark?'dark':'light',...measured}));
  expect(measured.contrast).toBeGreaterThanOrEqual(4.5);expect(measured.font).toBeGreaterThanOrEqual(13);
 }
 await page.evaluate(()=>document.documentElement.classList.remove('dark'));
 await menu.locator('.sidebar-help p').scrollIntoViewIfNeeded();await page.screenshot({path:'.data/confirmed-ux-mobile-help.png'});
});
