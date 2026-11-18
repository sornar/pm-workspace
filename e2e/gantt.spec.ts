import {test,expect} from '@playwright/test';

test('Gantt shares task filters, opens details, supports time scales and navigation without writes',async({page})=>{
 let writes=0;page.on('request',r=>{if(r.url().endsWith('/api/commands'))writes++;});
 await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'มุมมอง Gantt Chart',exact:true}).click();
 const chart=page.getByRole('region',{name:'Gantt Chart',exact:true});
 await expect(chart).toBeVisible();await expect(chart.getByText('ช่วงเวลา Planned Start → กำหนดส่ง · เวลาไทย')).toBeVisible();
 const data=await (await page.request.get('/api/data')).json();
 await expect(chart.locator('tbody tr:not(.gantt-project-row)')).toHaveCount(data.data.tasks.filter((t:{dueDate:string})=>t.dueDate).length);
 await chart.locator('.gantt-bar').first().click();await expect(page.getByRole('dialog')).toBeVisible();
 await page.getByRole('button',{name:'ปิดหน้าต่าง'}).click();
 await chart.getByLabel('สเกลเวลา',{exact:true}).selectOption('week');await expect(chart.locator('.gantt-tick')).toHaveCount(12);
 await chart.getByLabel('สเกลเวลา',{exact:true}).selectOption('month');await expect(chart.locator('.gantt-tick')).toHaveCount(12);
 const original=await chart.locator('.gantt-range').textContent();await chart.getByRole('button',{name:'ช่วงเวลาถัดไป'}).click();await expect(chart.locator('.gantt-range')).not.toHaveText(original!);
 await chart.getByRole('button',{name:'วันนี้',exact:true}).click();await expect(chart.locator('.gantt-range')).toHaveText(original!);
 await chart.getByLabel('สเกลเวลา',{exact:true}).selectOption('day');
 await page.getByRole('combobox',{name:'กรองกลุ่มงาน'}).selectOption('MASTER_DATA');
 await expect(chart.locator('tbody tr:not(.gantt-project-row)')).toHaveCount(data.data.tasks.filter((t:{workstream:string;dueDate:string})=>t.workstream==='MASTER_DATA'&&t.dueDate).length);
 await page.screenshot({path:'.data/gantt-desktop.png',fullPage:true});
 await page.getByRole('textbox',{name:'ค้นหางาน'}).fill('no-such-task-gantt-test');await expect(page.getByRole('heading',{name:'ไม่พบงานในมุมมองนี้'})).toBeVisible();
 expect(writes).toBe(0);
});

test('Gantt lists undated tasks and keeps the mobile page within viewport',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/tasks?view=gantt');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'สร้างงาน',exact:true}).click();const dialog=page.getByRole('dialog',{name:'สร้างงานใหม่',exact:true});
 const title=`Undated Gantt ${Date.now()}`;await dialog.getByLabel('ชื่องาน *').fill(title);await dialog.getByLabel('Work Type').selectOption('BAU');await dialog.getByLabel('Estimate hours').fill('8');await dialog.getByRole('button',{name:'สร้างงาน',exact:true}).click();await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'ปิดหน้าต่าง'}).click();
 const chart=page.getByRole('region',{name:'Gantt Chart',exact:true});await expect(chart.locator('.gantt-unscheduled')).toContainText(title);
 await expect(chart.locator('.gantt-project-content').filter({hasText:title})).toHaveCount(0);
 const scroll=chart.locator('.gantt-scroll');expect(await scroll.evaluate(e=>e.scrollWidth>e.clientWidth)).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await scroll.evaluate(e=>e.scrollIntoView({block:'start'}));
 const overlap=await scroll.evaluate(root=>{
  let checked=0;let covered=true;const container=root.getBoundingClientRect();
  for(const row of root.querySelectorAll('tbody tr')){
   const label=row.querySelector('.gantt-label-cell')!,bar=row.querySelector('.gantt-bar');if(!bar)continue;
   const a=label.getBoundingClientRect(),b=bar.getBoundingClientRect();
   const left=Math.max(a.left,b.left),right=Math.min(a.right,b.right),y=(b.top+b.bottom)/2;
   if(right>left&&y>container.top+60&&y<Math.min(container.bottom,innerHeight)){
    checked++;covered=covered&&!!document.elementFromPoint((left+right)/2,y)?.closest('.gantt-label-cell');
   }
  }return {checked,covered};
 });expect(overlap.checked).toBeGreaterThan(0);expect(overlap.covered).toBe(true);
 await page.screenshot({path:'.data/gantt-mobile.png',fullPage:true});
});

test('My Tasks Gantt preserves the member ownership filter',async({page})=>{
 await page.goto('/mine?view=gantt');await page.getByRole('button',{name:/Mali · Demo/}).click();
 await expect(page.getByRole('region',{name:'Gantt Chart',exact:true})).toBeVisible();
 const data=await (await page.request.get('/api/data')).json();const own=data.data.tasks.filter((t:{ownerId:string;dueDate:string})=>t.ownerId===data.session.actor.id&&t.dueDate);
 const chart=page.getByRole('region',{name:'Gantt Chart',exact:true});await expect(chart.locator('tbody tr:not(.gantt-project-row)')).toHaveCount(own.length);
 await expect(page.getByRole('combobox',{name:'กรองผู้รับผิดชอบ'})).toHaveCount(0);
});

