import {test,expect,type Page,type Locator} from '@playwright/test';
import {readFile} from 'node:fs/promises';

async function loginDemo(page:Page,name:RegExp){await page.goto('/');await page.getByRole('button',{name}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();}
async function clickSave(page:Page,button:Locator){const saved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');await button.click();expect((await saved).status()).toBe(200);}
async function openFte(page:Page){await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'FTE',exact:true}).click();await expect(page).toHaveURL(/\/fte/);}
async function browserJson<T>(page:Page,path:string):Promise<T>{return page.evaluate(async path=>{const response=await fetch(path);if(!response.ok)throw new Error(`${path}: ${response.status}`);return response.json();},path) as Promise<T>;}
async function browserCommand(page:Page,command:Record<string,unknown>,expectedStatus=200){const result=await page.evaluate(async command=>{const auth=await fetch('/api/auth/status').then(response=>response.json());const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':auth.csrf},body:JSON.stringify({requestId:`e2e_${crypto.randomUUID()}`,command})});return {status:response.status,payload:await response.json()};},command);expect(result.status,JSON.stringify(result.payload)).toBe(expectedStatus);return result.payload as any;}

test('FTE board separates used and allocated capacity and keeps the decision table above the fold',async({page})=>{
 await page.setViewportSize({width:1280,height:720});await loginDemo(page,/Pakkad · Demo PM/);await page.getByRole('button',{name:'English',exact:true}).click();await openFte(page);
 const table=page.getByRole('table',{name:/Member Capacity/i});await expect(table).toBeVisible();
 await expect(table.getByRole('columnheader',{name:'Used'})).toBeVisible();await expect(table.getByRole('columnheader',{name:'Allocated'})).toBeVisible();await expect(table.getByRole('columnheader',{name:'Plan remaining'})).toBeVisible();
 const first=table.locator('tbody tr').first();await expect(first.locator('.fte-capacity-used')).toContainText('%');await expect(first.locator('.fte-capacity-allocated')).toContainText('%');
 const boardTop=await page.locator('.fte-board-panel').evaluate(el=>el.getBoundingClientRect().top);expect(boardTop).toBeLessThan(520);
 await expect(page.getByText('Weekly Member Summary',{exact:true})).not.toBeVisible();await page.getByText('Export reports',{exact:true}).click();await expect(page.getByText('Weekly Member Summary',{exact:true})).toBeVisible();
});

test('FTE section, week and language survive deep links and reload',async({page})=>{
 await loginDemo(page,/Pakkad · Demo PM/);await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/fte?section=requests&week=2026-09-14');
 await expect(page.getByRole('heading',{name:'FTE Requests',exact:true})).toBeVisible();await expect(page.getByLabel('Week',{exact:true})).toHaveValue('2026-09-14');await expect(page).toHaveURL(/section=requests.*week=2026-09-14/);
 await page.reload();await expect(page.getByRole('heading',{name:'FTE Requests',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await expect(page.getByRole('button',{name:'คำขอ',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByText('คำขอ FTE',{exact:true})).toBeVisible();
});

test('FTE filters stay separated when the desktop sidebar is expanded',async({page})=>{
 await page.setViewportSize({width:1200,height:861});await loginDemo(page,/Pakkad · Demo PM/);await openFte(page);
 const sidebar=page.getByTestId('desktop-sidebar');await sidebar.hover();await expect(sidebar).toHaveAttribute('data-expanded','true');
 const week=page.locator('.fte-week-control');const team=page.locator('.fte-filter-grid>label').filter({hasText:'Team'});
 const [weekBox,teamBox]=await Promise.all([week.boundingBox(),team.boundingBox()]);expect(weekBox).not.toBeNull();expect(teamBox).not.toBeNull();
 const separated=weekBox!.x+weekBox!.width<=teamBox!.x+0.5||teamBox!.x+teamBox!.width<=weekBox!.x+0.5||weekBox!.y+weekBox!.height<=teamBox!.y+0.5||teamBox!.y+teamBox!.height<=weekBox!.y+0.5;
 expect(separated).toBe(true);expect(await page.locator('.fte-filter-grid').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
});

test('dashboard links to weekly FTE signals and FTE page exports Weekly Member Summary and Actual Detail',async({page})=>{
 await loginDemo(page,/Pakkad · Demo PM/);
 const signalPanel=page.locator('[aria-label="FTE weekly signals"]');await expect(signalPanel).toBeVisible();await expect(signalPanel.getByRole('link',{name:/FTE/})).toHaveAttribute('href','/fte');
 await openFte(page);await page.getByRole('button',{name:'English',exact:true}).click();await page.getByText('Export reports',{exact:true}).click();
 const weekly=page.locator('.fte-reporting>div').filter({hasText:'Weekly Member Summary'});await weekly.locator('select').selectOption('csv');let download=page.waitForEvent('download');await weekly.locator('.transfer-export button').click();let file=await download;expect(file.suggestedFilename()).toBe('fte-weekly-member-summary.csv');let text=await readFile((await file.path())!,'utf8');expect(text).toContain('"Week","Member","Team","Capacity"');expect(text).toContain('"Plan FTE","Actual FTE","Utilization"');
 const actual=page.locator('.fte-reporting>div').filter({hasText:'Actual Detail'});await actual.locator('select').selectOption('csv');download=page.waitForEvent('download');await actual.locator('.transfer-export button').click();file=await download;expect(file.suggestedFilename()).toBe('fte-actual-detail.csv');text=await readFile((await file.path())!,'utf8');expect(text).toContain('"Date","Member","Work Type","Task ID","Task","Project","Task Planned Start","Task Due","Task Work Started","Task Work Finished","Task Closed At","Role","Entry Mode","Start","End","Elapsed","Credited Hours","Note","Approval Status"');
});

test('FTE member Actual editor supports duration and clock entries',async({page})=>{
 await loginDemo(page,/Pakkad · Demo PM/);await openFte(page);
 const table=page.getByRole('table',{name:/Member Capacity/i});await table.getByRole('button',{name:'Pakkad · Demo PM',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'FTE member detail'});await expect(dialog).toBeVisible();await dialog.getByRole('tab',{name:'Actual'}).click();
 const taskName='ติดตามเงื่อนไขการจัดสรรจากทีมขาย';
 await dialog.getByLabel('Actual task').selectOption({label:taskName});await dialog.getByLabel('Credited Actual hours').fill('1');await dialog.getByLabel('Actual note').fill('Duration entry');await clickSave(page,dialog.getByRole('button',{name:'Add Actual'}));
 await expect(dialog.locator('.fte-actual-row').filter({hasText:taskName})).toContainText('1h');
 await dialog.getByLabel('Actual task').selectOption({label:taskName});await dialog.getByLabel('Actual entry mode').selectOption('CLOCK');await dialog.getByLabel('Actual start time').fill('09:00');await dialog.getByLabel('Actual end time').fill('11:00');await dialog.getByLabel('Credited Actual hours').fill('1.5');await dialog.getByLabel('Actual note').fill('Clock entry');await clickSave(page,dialog.getByRole('button',{name:'Add Actual'}));
 await expect(dialog.locator('.fte-actual-row')).toHaveCount(2);await expect(dialog).toContainText('09:00–11:00');
});

test('PM can create, update, and delete unallocated weekly Plan',async({page})=>{
 await loginDemo(page,/Pakkad · Demo PM/);await openFte(page);
 const table=page.getByRole('table',{name:/Member Capacity/i});await table.getByRole('button',{name:'Pakkad · Demo PM',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'FTE member detail'});await expect(dialog).toBeVisible();
 await dialog.getByLabel('New unallocated Plan hours').fill('4');await clickSave(page,dialog.getByRole('button',{name:'Add Plan'}));
 const row=dialog.locator('.fte-ledger-row').filter({hasText:'Unallocated BAU'});await expect(row).toBeVisible();
 await row.getByLabel('Plan hours BAU').fill('6');const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/fte/member'&&response.status()===200);await clickSave(page,row.getByRole('button',{name:'Save'}));await (await refreshed).finished();await expect(dialog.getByText('Loading…',{exact:true})).toHaveCount(0);await expect(row.getByLabel('Plan hours BAU')).toHaveValue('6');
 await clickSave(page,row.getByRole('button',{name:'Delete BAU Plan'}));await expect(dialog.locator('.fte-ledger-row').filter({hasText:'Unallocated BAU'})).toHaveCount(0);
});

test('PM can administer default weekly member capacity',async({page})=>{
 await loginDemo(page,/Pakkad · Demo PM/);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'ตั้งค่า',exact:true}).click();
 const row=page.locator('.member-row').filter({hasText:'Mali · Demo'});const input=row.getByLabel('Weekly capacity Mali · Demo');
 await expect(input).toHaveValue('40');await input.fill('37.5');await clickSave(page,row.getByRole('button',{name:'Save',exact:true}));
 await expect(page.getByRole('status')).toContainText('บันทึกแล้ว');
 const saved=await browserJson<any>(page,'/api/data');expect(saved.data.members.find((member:any)=>member.id==='demo_mali').defaultWeeklyCapacityHours).toBe(37.5);
 const refreshedRow=page.locator('.member-row').filter({hasText:'Mali · Demo'});await refreshedRow.getByLabel('Weekly capacity Mali · Demo').fill('40');await clickSave(page,refreshedRow.getByRole('button',{name:'Save',exact:true}));
});

test('FTE approval workflow routes Capacity, Plan, owner review, and PM close without self-review',async({page,browser})=>{
 const taskId='demo_task_05',taskName='ติดตามเอกสารยืนยันคำสั่งซื้อ';
 await loginDemo(page,/Pakkad · Demo PM/);await openFte(page);const week=await page.getByRole('textbox',{name:'Week'}).inputValue();
 const data=await browserJson<any>(page,'/api/data');const mali=data.data.members.find((member:any)=>member.id==='demo_mali');
 const taskView=await browserJson<any>(page,`/api/fte/task?taskId=${taskId}`);const currentSupporters=taskView.supporters.map((row:any)=>row.id);
 if(!currentSupporters.includes('demo_mali'))await browserCommand(page,{type:'SET_TASK_SUPPORTERS',taskId,expectedMemberIds:currentSupporters,memberIds:[...currentSupporters,'demo_mali']});
 const maliDetail=await browserJson<any>(page,`/api/fte/member?memberId=demo_mali&weekStart=${week}`);const plan=maliDetail.planAllocations.find((row:any)=>row.taskId===taskId);
 if(plan)await browserCommand(page,{type:'SAVE_FTE_PLAN',id:plan.id,expectedVersion:plan.version,memberId:'demo_mali',weekStart:week,workType:'BAU',taskId,plannedHours:4});
 else await browserCommand(page,{type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:'demo_mali',weekStart:week,workType:'BAU',taskId,plannedHours:4});
 if(mali.defaultWeeklyCapacityHours!==40){const latest=await browserJson<any>(page,'/api/data');const latestMali=latest.data.members.find((member:any)=>member.id==='demo_mali');await browserCommand(page,{type:'SET_MEMBER_CAPACITY',memberId:'demo_mali',memberVersion:latestMali.version,hours:40});}

 const maliContext=await browser.newContext(),maliPage=await maliContext.newPage();await loginDemo(maliPage,/Mali · Demo/);await openFte(maliPage);await maliPage.getByRole('button',{name:'Requests',exact:true}).click();
 await maliPage.getByLabel('Requested capacity hours').fill('32');await maliPage.getByLabel('Capacity request reason').selectOption('TRAINING');await maliPage.getByLabel('Capacity request detail').fill('Training week');await clickSave(maliPage,maliPage.getByRole('button',{name:'Request Capacity'}));
 await expect(maliPage.getByText('Pending Capacity request',{exact:true})).toBeVisible();
 const allocationCard=maliPage.locator('.fte-request-card').filter({hasText:taskName}).first();await allocationCard.getByRole('spinbutton').fill('6');await allocationCard.getByPlaceholder('Reason').fill('Need additional support hours');await clickSave(maliPage,allocationCard.getByRole('button',{name:'Request Plan change'}));await expect(allocationCard).toContainText('Requested 6h');

 await page.getByRole('button',{name:'Requests',exact:true}).click();await page.getByLabel('Override capacity member').selectOption('demo_narin');await page.getByLabel('Override capacity hours').fill('38');await page.getByLabel('Override capacity reason').selectOption('OTHER');await page.getByLabel('Override capacity note').fill('E2E direct weekly override');await clickSave(page,page.getByRole('button',{name:'Set weekly override'}));
 const narinCapacity=await browserJson<any>(page,`/api/fte/member?memberId=demo_narin&weekStart=${week}`);expect(narinCapacity.summary.capacityHours).toBe(38);
 const capacityCard=page.locator('.fte-request-card').filter({hasText:'Capacity · Mali · Demo'});await expect(capacityCard).toContainText('40h → 32h');await clickSave(page,capacityCard.getByRole('button',{name:'Approve'}));

 const narinContext=await browser.newContext(),narinPage=await narinContext.newPage();await loginDemo(narinPage,/Narin · Demo/);await openFte(narinPage);await narinPage.getByRole('button',{name:'Requests',exact:true}).click();
 const ownerPlanRequest=narinPage.locator('.fte-request-card').filter({hasText:`Plan · ${taskName}`});await expect(ownerPlanRequest).toContainText('Mali · Demo');await clickSave(narinPage,ownerPlanRequest.getByRole('button',{name:'Approve'}));

 await maliPage.getByRole('button',{name:'Actual',exact:true}).click();const actualDialog=maliPage.getByRole('dialog',{name:'FTE member detail'});await actualDialog.getByLabel('Actual task').selectOption({label:taskName});await actualDialog.getByLabel('Credited Actual hours').fill('2');await actualDialog.getByLabel('Actual note').fill('Supporter delivery');await clickSave(maliPage,actualDialog.getByRole('button',{name:'Add Actual'}));await expect(actualDialog.locator('.fte-actual-row').filter({hasText:taskName})).toContainText('2h');await actualDialog.getByRole('button',{name:'Close FTE member detail'}).click();
 await maliPage.getByRole('button',{name:'Reviews',exact:true}).click();await clickSave(maliPage,maliPage.getByRole('button',{name:'Submit week'}));await expect(maliPage.getByText('Owner review',{exact:true})).toBeVisible();

 await browserCommand(narinPage,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'demo_narin',workDate:week,workType:'BAU',taskId,entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Owner work'});await browserCommand(narinPage,{type:'SUBMIT_FTE_WEEK',weekStart:week});
 const narinReviews=await browserJson<any>(narinPage,`/api/fte/reviews?weekStart=${week}`);expect(narinReviews.ownerReviews.some((row:any)=>row.memberId==='demo_narin')).toBeFalsy();
 const taskAfterActual=await browserJson<any>(narinPage,`/api/fte/task?taskId=${taskId}`);const supporterActual=taskAfterActual.actualEntries.find((row:any)=>row.memberId==='demo_mali');expect(supporterActual).toBeTruthy();
 await browserCommand(narinPage,{type:'SAVE_FTE_ACTUAL',id:supporterActual.id,expectedVersion:supporterActual.version,memberId:'demo_mali',workDate:supporterActual.workDate,workType:supporterActual.workType,taskId,entryMode:supporterActual.entryMode,startTime:supporterActual.startTime,endTime:supporterActual.endTime,actualHours:supporterActual.actualHours,note:'Owner must not edit supporter Actual'},403);

 await narinPage.getByRole('button',{name:'Reviews',exact:true}).click();const reviewCard=narinPage.locator('.fte-request-card').filter({hasText:taskName}).filter({hasText:'Mali · Demo'});await expect(reviewCard).toBeVisible();await clickSave(narinPage,reviewCard.getByRole('button',{name:'Approve'}));
 await page.getByRole('button',{name:'Reviews',exact:true}).click();const finalSection=page.locator('.fte-workflow-section').filter({hasText:'PM final queue'});const maliFinal=finalSection.locator('.fte-request-card').filter({hasText:'Mali · Demo'});await expect(maliFinal).toBeVisible();await clickSave(page,maliFinal.getByRole('button',{name:'Close week'}));
 const closed=await browserJson<any>(page,`/api/fte/member?memberId=demo_mali&weekStart=${week}`);expect(closed.weekSheet.status).toBe('CLOSED');
 await maliContext.close();await narinContext.close();
});

test('Task effort shows estimates, participant totals, and owner-only supporter Plan controls',async({page,browser})=>{
 const taskName='ติดตามเงื่อนไขการจัดสรรจากทีมขาย';
 await loginDemo(page,/Pakkad · Demo PM/);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await page.goto('/tasks');await page.getByRole('button',{name:taskName,exact:true}).click();
 const detail=page.getByRole('dialog',{name:'รายละเอียดงาน'});await expect(detail).toBeVisible();
 for(const label of ['Estimate','Actual | Plan','Remaining','Over Estimate','Owner + Supporters'])await expect(detail.getByText(label,{exact:true})).toBeVisible();
 await detail.getByRole('button',{name:'Manage FTE effort'}).click();
 const mali=detail.getByRole('checkbox',{name:'Mali · Demo'});if(!(await mali.isChecked())){await mali.check();await clickSave(page,detail.getByRole('button',{name:'Save supporters'}));await expect(mali).toBeChecked();}
 await detail.getByLabel('Task Plan participant').selectOption('demo_mali');await detail.getByLabel('Task Plan hours').fill('3');await clickSave(page,detail.getByRole('button',{name:'Save weekly Plan'}));await expect(detail.getByText('Mali · Demo',{exact:true}).first()).toBeVisible();
 const supporterContext=await browser.newContext(),supporter=await supporterContext.newPage();await loginDemo(supporter,/Mali · Demo/);await supporter.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await supporter.goto('/tasks');await supporter.getByRole('button',{name:taskName,exact:true}).click();const supporterDetail=supporter.getByRole('dialog',{name:'รายละเอียดงาน'});
 await expect(supporterDetail.getByText('Actual | Plan',{exact:true})).toBeVisible();await expect(supporterDetail.getByRole('button',{name:'Save supporters'})).toHaveCount(0);await expect(supporterDetail.getByRole('button',{name:'Save weekly Plan'})).toHaveCount(0);await expect(supporterDetail.getByText(/Use FTE Requests to request a Plan adjustment/)).toBeVisible();
 await supporterContext.close();
});

test('FTE board remains document-width safe on mobile',async({page})=>{
 await page.setViewportSize({width:390,height:844});await loginDemo(page,/Pakkad · Demo PM/);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await page.getByRole('button',{name:'เปิดเมนู'}).click();await page.getByRole('link',{name:'FTE',exact:true}).click();
 await expect(page.getByRole('heading',{name:'FTE',exact:true})).toBeVisible();await expect(page.getByRole('table',{name:'ความจุสมาชิก',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});
