import {test,expect,type Locator,type Page} from '@playwright/test';

const rows=[
 {id:7001,name:'Fixture ความเสี่ยง',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:50,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}},
 {id:7002,name:'Fixture completed',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:100,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:1,smart:{},rating_criteria:{}},
 {id:7003,name:'Fixture on track',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:80,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:2,smart:{},rating_criteria:{}},
 {id:7004,name:'Fixture off track',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:20,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:3,smart:{},rating_criteria:{}},
];
async function contrastRatio(locator:Locator,background?:string){
 return locator.evaluate((element,override)=>{
  const css=getComputedStyle(element),parse=(value:string)=>value.match(/[\d.]+/g)!.slice(0,3).map(Number),luminance=(rgb:number[])=>{
   const values=rgb.map(value=>{const channel=value/255;return channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4;});
   return values[0]*0.2126+values[1]*0.7152+values[2]*0.0722;
  };
  const a=luminance(parse(css.color)),b=luminance(parse(override??css.backgroundColor));return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
 },background);
}
async function sendLocale(page:Page,language:'en'|'th'){
 await page.locator('iframe[title="Smart KPI"]').evaluate((frame,locale)=>{
  (frame as HTMLIFrameElement).contentWindow?.postMessage({type:'pm-kpi-locale',language:locale},location.origin);
 },language);
}
async function changeLocale(page:Page,language:'en'|'th'){
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
}

for(const language of ['en','th'] as const)for(const mobile of [false,true]){
 test(`KPI polish ${language} ${mobile?'mobile':'desktop'}`,async({page},info)=>{
  test.setTimeout(120000);
  await page.addInitScript(({language})=>{localStorage.setItem('pm-language',language);localStorage.setItem('pm-theme',language==='th'?'dark':'light');},{language});
  await page.route(/\/api\/kpi\/records(?:\?.*)?$/,async route=>{
   if(route.request().method()==='GET')await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(rows)});
   else await route.abort();
  });
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const pendingAuthConfig=new Set<object>();
  page.on('request',request=>{if(new URL(request.url()).pathname==='/api/auth/config')pendingAuthConfig.add(request);});
  page.on('requestfinished',request=>pendingAuthConfig.delete(request));
  page.on('requestfailed',request=>pendingAuthConfig.delete(request));
  await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});
  await page.goto('/');const demoLogin=page.getByRole('button',{name:/Pakkad · Demo PM/});await expect(demoLogin).toBeVisible();
  await expect.poll(()=>pendingAuthConfig.size).toBe(0);await expect(page.getByText(/กำลังเตรียมการเข้าสู่ระบบ|Preparing sign-in/i)).toHaveCount(0);
  await demoLogin.click();
  await expect(page.getByTestId('desktop-sidebar')).toBeAttached({timeout:15000});
  await expect(page.getByRole('heading',{name:/^(ภาพรวมการทำงาน|Workspace overview)$/,level:1})).toBeVisible({timeout:15000});
  const writes:string[]=[];page.on('request',request=>{
   if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());
  });
  await page.goto('/kpi');const frame=page.frameLocator('iframe[title="Smart KPI"]');
  await expect(frame.locator('#addKpiBtn')).toBeEnabled();
  await expect(frame.locator('#totalKpis')).toHaveText('4');
  await expect(frame.locator('#atRiskKpis')).toHaveText('1');
  await expect(frame.locator('#avgRating')).toHaveText('3.0');
  await expect(frame.locator('#dashboardExplanation')).toContainText(language==='th'?'ส่วนคะแนนเฉลี่ย':'average rating');
  const labels=language==='th'
   ?{search:'ค้นหารายการ KPI',year:'กรองตามปี',team:'กรองตามทีม',workstream:'กรองตามกลุ่มงาน',owner:'กรองตามผู้รับผิดชอบ',status:'กรองตามสถานะ',all:'เลือก KPI ทั้งหมดที่แสดง',select:'เลือก',more:'การดำเนินการเพิ่มเติมสำหรับ',smart:'เกณฑ์ SMART 0 จาก 5',noMatch:'ไม่พบรายการที่ตรงกับ',helper:'ล้างตัวกรองหรือแสดง KPI ทั้งหมดเพื่อดูรายการอีกครั้ง',clearSearch:'ล้าง ค้นหา',showAll:'แสดง KPI ทั้งหมด'}
   :{search:'Search KPI records',year:'Filter by year',team:'Filter by team',workstream:'Filter by workstream',owner:'Filter by owner',status:'Filter by status',all:'Select all visible KPIs',select:'Select',more:'More actions for',smart:'SMART criteria 0 out of 5',noMatch:'No records match',helper:'Clear one filter or show the full list to recover the previous results.',clearSearch:'Clear Search',showAll:'Show all KPIs'};
  for(const [id,label] of Object.entries({searchInput:labels.search,yearFilter:labels.year,teamFilter:labels.team,workstreamFilter:labels.workstream,ownerFilter:labels.owner,statusFilter:labels.status})){
   await expect(frame.locator(`label[for="${id}"]`)).toHaveText(label);
  }
  await expect(frame.locator('#selectAllCheckbox')).toHaveAttribute('aria-label',labels.all);
  await expect(frame.locator('.row-select-checkbox[data-kpi-id="7001"]')).toHaveAttribute('aria-label',`${labels.select} Fixture ความเสี่ยง`);
  await expect(frame.locator('.row-menu-toggle[data-kpi-id="7001"]')).toHaveAttribute('aria-label',`${labels.more} Fixture ความเสี่ยง`);
  await expect(frame.locator('tr[data-kpi-id="7001"] .smart-summary-cell')).toHaveAttribute('aria-label',labels.smart);
  await frame.locator('.dashboard-section').screenshot({path:info.outputPath('dashboard.png')});
  await expect(frame.locator('#dashboardClearFiltersBtn')).toBeHidden();
  const search=frame.locator('#searchInput'),scope=frame.locator('#dashboardScope');
  await search.fill('  ');
  await expect(frame.locator('#totalKpis')).toHaveText('0');
  await expect(scope).toContainText('1');
  await expect(frame.locator('#dashboardClearFiltersBtn')).toBeVisible();
  await expect(frame.locator('#activeFilterChips [data-clear-filter="search"]')).toBeVisible();
  await expect(frame.locator('#emptyAddKpiBtn')).toHaveCount(0);
  await expect(frame.locator('[data-clear-all-filters]')).toBeVisible();
  const empty=frame.locator('#kpiTableBody .empty-state-panel');
  await expect(empty.locator('strong')).toContainText(labels.noMatch);
  await expect(empty.locator('span')).toHaveText(labels.helper);
  await expect(empty.getByRole('button',{name:labels.clearSearch})).toBeVisible();
  await expect(empty.getByRole('button',{name:labels.showAll})).toBeVisible();
  const switchedLanguage=language==='th'?'en':'th';
  await changeLocale(page,switchedLanguage);
  await expect(search).toHaveValue('  ');
  await expect(frame.locator('label[for="yearFilter"]')).toHaveText(switchedLanguage==='th'?'กรองตามปี':'Filter by year');
  await expect(empty.locator('strong')).toContainText(switchedLanguage==='th'?'ไม่พบรายการที่ตรงกับ':'No records match');
  await expect(empty.getByRole('button',{name:switchedLanguage==='th'?'แสดง KPI ทั้งหมด':'Show all KPIs'})).toBeVisible();
  await changeLocale(page,language);
  await expect(empty.locator('strong')).toContainText(labels.noMatch);
  await frame.locator('#statusFilter').selectOption('At-risk');
  await expect(scope).toContainText('2');
  await frame.locator('[data-clear-all-filters]').click();
  await expect(search).toHaveValue('');
  await expect(frame.locator('#statusFilter')).toHaveValue('');
  await expect(frame.locator('#totalKpis')).toHaveText('4');
  await search.fill('<img src=x>');
  await expect(empty.locator('strong')).toContainText('<img src=x>');
  await expect(empty.locator('img')).toHaveCount(0);
  await frame.locator('[data-clear-all-filters]').click();
  await expect(search).toHaveValue('');
  await search.fill(' ');
  await expect(frame.locator('#totalKpis')).toHaveText('4');
  await expect(scope).toContainText('1');
  await search.fill(' Fixture ');
  await expect(frame.locator('#totalKpis')).toHaveText('0');
  await expect(scope).toContainText('1');
  await frame.locator('#dashboardClearFiltersBtn').click();
  await expect(search).toHaveValue('');
  await expect(frame.locator('#totalKpis')).toHaveText('4');
  if(language==='th'){
   if(mobile)await frame.locator('#progressToggleBtn').click();
   const statusBadges=frame.locator('.progress-status-badge');await expect(statusBadges).toHaveCount(4);
   for(const badge of await statusBadges.all())expect(await contrastRatio(badge)).toBeGreaterThanOrEqual(4.5);
   for(const card of await frame.locator('.progress-item-at-risk,.progress-item-off-track').all())await expect(card).toHaveCSS('background-image','none');
   const surface=await frame.locator('.progress-section').evaluate(element=>getComputedStyle(element).backgroundColor);
   expect(await contrastRatio(frame.locator('.progress-title').first(),surface)).toBeGreaterThanOrEqual(4.5);
   expect(await contrastRatio(frame.locator('.progress-details-action').first(),surface)).toBeGreaterThanOrEqual(4.5);
   expect(await contrastRatio(frame.locator('.progress-category-chip').first())).toBeGreaterThanOrEqual(4.5);
  }
  const grid=frame.locator('#progressGridViewBtn'),list=frame.locator('#progressListViewBtn');
  await expect(grid).toHaveAttribute('aria-pressed','true');await expect(list).toHaveAttribute('aria-pressed','false');
  await list.focus();await list.press('Enter');await expect(list).toHaveAttribute('aria-pressed','true');await expect(grid).toHaveAttribute('aria-pressed','false');
  expect(await contrastRatio(list)).toBeGreaterThanOrEqual(4.5);
  await frame.locator('#progressSortControl').selectOption('progress-low-high');
  await frame.locator('#searchInput').fill('ความเสี่ยง');await frame.locator('#statusFilter').selectOption('At-risk');
  await expect(frame.locator('#dashboardScope')).toContainText('2');await expect(frame.locator('#totalKpis')).toHaveText('1');
  await expect(frame.locator('#dashboardClearFiltersBtn')).toBeVisible();
  const action=frame.locator('[data-progress-details="7001"]');await expect(action).toBeVisible();
  await frame.locator('.progress-section').screenshot({path:info.outputPath('progress-filtered.png')});
  await action.focus();await sendLocale(page,language);await expect(action).toBeFocused();
  await frame.locator('html').evaluate(()=>window.dispatchEvent(new Event('resize')));await expect(action).toBeFocused();
  await action.press('Enter');await expect(frame.locator('#detailModal')).toHaveClass(/active/);
  await expect(frame.locator('#detailModalTitle')).toHaveText('Fixture ความเสี่ยง');
  const otherLanguage=language==='th'?'en':'th';await changeLocale(page,otherLanguage);
  await expect(frame.locator('#dashboardExplanation')).toContainText(otherLanguage==='th'?'ส่วนคะแนนเฉลี่ย':'average rating');
  await expect(frame.locator('#selectAllCheckbox')).toHaveAttribute('aria-label',otherLanguage==='th'?'เลือก KPI ทั้งหมดที่แสดง':'Select all visible KPIs');
  await expect(frame.locator('.row-menu-toggle[data-kpi-id="7001"]')).toHaveAttribute('aria-label',`${otherLanguage==='th'?'การดำเนินการเพิ่มเติมสำหรับ':'More actions for'} Fixture ความเสี่ยง`);
  await frame.locator('#closeDetailBtn').click();await expect(action).toBeFocused();
  await expect(frame.locator('#searchInput')).toHaveValue('ความเสี่ยง');await expect(frame.locator('#statusFilter')).toHaveValue('At-risk');await expect(frame.locator('#totalKpis')).toHaveText('1');
  await expect(frame.locator('#progressSortControl')).toHaveValue('progress-low-high');
  await expect(list).toHaveAttribute('aria-pressed','true');await expect(frame.locator('[data-progress-details="7001"]')).toContainText(otherLanguage==='th'?'ดูรายละเอียด':'Open details');
  await frame.locator('#dashboardClearFiltersBtn').click();await expect(frame.locator('#searchInput')).toHaveValue('');await expect(frame.locator('#statusFilter')).toHaveValue('');
  await expect(frame.locator('#searchInput')).toBeFocused();await expect(frame.locator('#totalKpis')).toHaveText('4');
  await frame.locator('#addKpiBtn').click();await frame.locator('#kpiName').fill('Draft เก็บไว้');
  await changeLocale(page,language);await expect(frame.locator('#dashboardExplanation')).toContainText(language==='th'?'ส่วนคะแนนเฉลี่ย':'average rating');
  await expect(frame.locator('#kpiName')).toHaveValue('Draft เก็บไว้');
  await sendLocale(page,language);await expect(frame.locator('#kpiName')).toHaveValue('Draft เก็บไว้');
  await frame.locator('#cancelBtn').click();
  const embedded=page.frames().find(f=>f.url().includes('/api/kpi-app/index.html'))!;
  expect(await embedded.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(writes).toEqual([]);expect(errors).toEqual([]);
  await page.screenshot({path:info.outputPath('kpi-polish.png'),fullPage:false});
 });
}

test('KPI empty table follows locale and simulated viewer access',async({page})=>{
 test.setTimeout(120000);
 await page.addInitScript(()=>localStorage.setItem('pm-language','th'));
 await page.route(/\/api\/kpi\/records(?:\?.*)?$/,async route=>{
  if(route.request().method()==='GET')await route.fulfill({status:200,contentType:'application/json',body:'[]'});
  else await route.abort();
 });
 await page.goto('/');const demoLogin=page.getByRole('button',{name:/Pakkad · Demo PM/});
 await expect(demoLogin).toBeVisible();await expect(page.getByText(/กำลังเตรียมการเข้าสู่ระบบ|Preparing sign-in/i)).toHaveCount(0);
 await demoLogin.click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 const writes:string[]=[];page.on('request',request=>{
  if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());
 });
 await page.goto('/kpi');const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();
 const empty=frame.locator('#kpiTableBody .empty-state-panel');
 await expect(empty.locator('strong')).toHaveText('ยังไม่มีรายการ KPI');
 await expect(empty.locator('span')).toHaveText('สร้าง KPI เพื่อเริ่มติดตามผลการดำเนินงานของทีม');
 await expect(empty.locator('#emptyAddKpiBtn')).toHaveText('เพิ่ม KPI');
 await changeLocale(page,'en');
 await expect(empty.locator('strong')).toHaveText('No KPI records exist yet.');
 await expect(empty.locator('span')).toHaveText('Create a KPI to start tracking team performance.');
 await expect(empty.locator('#emptyAddKpiBtn')).toHaveText('Add KPI');
 await changeLocale(page,'th');
 await frame.locator('html').evaluate(()=>{
  const win=window as unknown as {SmartKpiAuth:{getContext:()=>Record<string,unknown>};refreshUi:()=>void};
  const getContext=win.SmartKpiAuth.getContext.bind(win.SmartKpiAuth);
  win.SmartKpiAuth.getContext=()=>({...getContext(),authority:'viewer',canCreateKpis:false,canEditKpis:false,canDeleteKpis:false});
  win.refreshUi();
 });
 await expect(empty.locator('span')).toHaveText('คุณมีสิทธิ์ดูข้อมูลเท่านั้น รายการ KPI จะแสดงเมื่อมีข้อมูล');
 await expect(empty.locator('#emptyAddKpiBtn')).toHaveCount(0);
 await expect(frame.locator('.kpi-table thead .selection-column .sr-only')).toHaveText('ไม่สามารถเลือกรายการได้');
 await changeLocale(page,'en');
 await expect(empty.locator('span')).toHaveText('You have read-only access. KPI records will appear here when available.');
 await expect(empty.locator('#emptyAddKpiBtn')).toHaveCount(0);
 await expect(writes).toEqual([]);
});
