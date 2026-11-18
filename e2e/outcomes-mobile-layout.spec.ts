import {test,expect} from '@playwright/test';

for(const width of [320,390])for(const language of ['en','th'] as const){
 test(`mobile filters ${width}px ${language}`,async({page},testInfo)=>{
  await page.goto('/');
  await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(page.locator('.workspace-layout')).toBeVisible();
  await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
  await page.setViewportSize({width,height:844});
  await page.route('**/api/outcomes?**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'DEPENDENCY_UNAVAILABLE',message:'Temporary outcome outage'}})}));
  await page.goto('/outcomes');
  const filters=page.locator('.outcome-filters');
  const alert=page.locator('.outcome-workspace > .error-banner');
  await expect(alert).toContainText('Temporary outcome outage');
  await expect(filters.locator(':scope > *')).toHaveCount(6);
  // Synthetic option labels stress intrinsic sizing without changing application data.
  await filters.locator('select').evaluateAll(selects=>{
   for(const select of selects){
    if(select.options.length)select.options[0].text='ชื่อทีมภาษาไทยที่ยาวมากสำหรับทดสอบการแสดงผล Long English name for layout testing';
   }
  });
  const measure=()=>page.evaluate(()=>{
   const root=document.querySelector<HTMLElement>('.outcome-filters')!;
   const rect=(el:Element)=>{const r=el.getBoundingClientRect(),style=getComputedStyle(el);return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom,tag:el.tagName,classes:el.getAttribute('class'),minHeight:style.minHeight};};
   const fields=Array.from(root.children).map(rect);
   const controls=Array.from(root.querySelectorAll('input,select')).map(rect);
   const labels=Array.from(root.querySelectorAll('label')).map(el=>({scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight}));
   const status=document.querySelector('.outcome-toolbar [role=status]')!;
   const error=document.querySelector('.outcome-workspace > .error-banner')!;
   const buttons=Array.from(document.querySelectorAll('.outcome-toolbar button,.outcome-workspace > .error-banner button')).map(rect);
   return {fields,controls,labels,buttons,grid:rect(root),statusTop:status.getBoundingClientRect().top+scrollY,errorTop:error.getBoundingClientRect().top+scrollY,docWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,scrollWidth:document.scrollingElement!.scrollWidth,viewport:innerWidth};
  });
  const compact=await measure();
  expect(compact.controls).toHaveLength(6);
  const [search,team,workstream,project,kpi,attention]=compact.fields;
  const near=(a:number,b:number)=>expect(Math.abs(a-b)).toBeLessThanOrEqual(1);
  near(search.x,compact.grid.x);near(search.width,compact.grid.width);
  near(attention.x,compact.grid.x);near(attention.width,compact.grid.width);
  near(team.y,workstream.y);near(project.y,kpi.y);
  near(team.width,workstream.width);near(project.width,kpi.width);
  expect(team.right).toBeLessThanOrEqual(workstream.x);
  expect(project.right).toBeLessThanOrEqual(kpi.x);
  expect(search.bottom).toBeLessThanOrEqual(team.y);
  expect(Math.max(team.bottom,workstream.bottom)).toBeLessThanOrEqual(project.y);
  expect(Math.max(project.bottom,kpi.bottom)).toBeLessThanOrEqual(attention.y);
  for(const r of [...compact.controls,...compact.buttons]){
   expect(r.width,JSON.stringify(r)).toBeGreaterThanOrEqual(44);expect(r.height,JSON.stringify(r)).toBeGreaterThanOrEqual(44);
   expect(r.x).toBeGreaterThanOrEqual(-1);expect(r.right).toBeLessThanOrEqual(width+1);
  }
  for(const label of compact.labels){
   expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth+1);
   expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight+1);
  }
  expect(compact.docWidth).toBeLessThanOrEqual(compact.viewport);
  expect(compact.bodyWidth).toBeLessThanOrEqual(compact.viewport);
  expect(compact.scrollWidth).toBeLessThanOrEqual(compact.viewport);
  const baseline=await page.addStyleTag({content:'.outcome-filters{grid-template-columns:minmax(0,1fr)!important}.outcome-filters>*:first-child,.outcome-filters>*:last-child{grid-column:auto!important}'});
  const old=await measure();
  expect(compact.statusTop).toBeLessThan(old.statusTop);
  expect(compact.errorTop).toBeLessThan(old.errorTop);
  await baseline.evaluate(el=>el.remove());
  if(width===390&&language==='en')await page.screenshot({path:testInfo.outputPath('outcomes-mobile-after.png'),fullPage:true});
 });
}
