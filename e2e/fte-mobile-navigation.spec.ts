import {test,expect,type Page} from '@playwright/test';

async function openDemoFte(page:Page,width:number,language:'th'|'en'){
 await page.route('**/*',route=>['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname)?route.continue():route.abort());
 await page.setViewportSize({width,height:844});
 await page.goto('/fte?week=2026-11-09');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
 await expect(page.getByRole('table',{name:language==='th'?'ความจุสมาชิก':'Member Capacity',exact:true})).toBeVisible();
}

for(const width of [320,390])for(const language of ['th','en'] as const){
 test(`FTE mobile navigation and saved-view menu fit ${width}px in ${language}`,async({page},testInfo)=>{
  await openDemoFte(page,width,language);
  const region=page.getByRole('region',{name:language==='th'?'ส่วน FTE':'FTE sections',exact:true});
  const buttons=region.getByRole('button');
  await expect(buttons).toHaveCount(5);
  const layout=await buttons.evaluateAll(elements=>elements.map(element=>{
   const range=document.createRange();range.selectNodeContents(element);
   return {lines:range.getClientRects().length,height:element.getBoundingClientRect().height};
  }));
  expect(layout.every(item=>item.lines===1&&item.height>=44),JSON.stringify(layout)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const scrollable=await region.evaluate(element=>element.scrollWidth>element.clientWidth);
  if(width===320)expect(scrollable).toBe(true);
  if(scrollable){
   await region.focus();await page.keyboard.press('ArrowRight');
   await expect.poll(()=>region.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
  }
  await page.getByRole('button',{name:language==='th'?'มุมมองที่บันทึก':'Saved views',exact:true}).click();
  const menu=page.locator('.fte-navigation .saved-view-menu');
  await expect(menu).toBeInViewport({ratio:0.95});
  const hit=await menu.evaluate(element=>{const rect=element.getBoundingClientRect();const target=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return !!target&&(target===element||element.contains(target));});
  expect(hit).toBe(true);
  if(width===320&&language==='th')await page.screenshot({path:testInfo.outputPath('fte-mobile-th.png')});
  await page.getByRole('button',{name:language==='th'?'มุมมองที่บันทึก':'Saved views',exact:true}).click();
  const requests=region.getByRole('button',{name:language==='th'?'คำขอ':'Requests',exact:true});await requests.click();
  await expect(requests).toHaveAttribute('aria-pressed','true');await expect(page).toHaveURL(/section=requests/);
 });
}

test('a saved mobile FTE view can be reopened and restores its week',async({page})=>{
 await openDemoFte(page,320,'en');
 const save=page.getByRole('button',{name:'Save current view',exact:true});await expect(save).toBeEnabled();await save.click();
 const dialog=page.getByRole('dialog');await dialog.getByLabel('View name',{exact:true}).fill('Mobile FTE week');
 await dialog.getByRole('button',{name:'Save view',exact:true}).click();await expect(dialog).not.toBeVisible();
 await page.getByRole('button',{name:'Next week',exact:true}).click();await expect(page.getByLabel('Week',{exact:true})).toHaveValue('2026-11-16');
 await page.getByRole('button',{name:'Saved views',exact:true}).click();
 await page.getByRole('button',{name:'Mobile FTE week',exact:true}).click();
 await expect(page.getByLabel('Week',{exact:true})).toHaveValue('2026-11-09');
});

test('desktop saved-view menu remains reachable',async({page})=>{
 await openDemoFte(page,1200,'en');
 await page.getByRole('button',{name:'Saved views',exact:true}).click();
 const menu=page.locator('.fte-navigation .saved-view-menu');await expect(menu).toBeInViewport({ratio:0.95});
 expect(await menu.evaluate(element=>{const rect=element.getBoundingClientRect();const target=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return !!target&&(target===element||element.contains(target));})).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
