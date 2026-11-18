import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {requireLoopbackDemoUrl} from './support/demo-origin';
import AxeBuilder from '@axe-core/playwright';
import type {Task} from '../src/domain/model';

const titles={returned:'ตรวจสอบข้อมูลสินค้าใหม่ 24 รายการ',closed:'ยืนยันรอบสั่งซื้อประจำสัปดาห์',undated:'ทบทวนรายการข้อมูลซ้ำ',unavailable:'ตรวจสอบหน่วยนับและรหัสอ้างอิง',wrongIdentity:'ยืนยันผู้รับผิดชอบขั้นตอนส่งต่อ',invalidDate:'อัปเดตบันทึกการตรวจสอบข้อมูล'};
const recordedTasks:Record<string,Partial<Pick<Task,'title'|'plannedStartDate'|'dueDate'>>>={
 demo_task_01:{title:titles.returned,plannedStartDate:'2026-11-02',dueDate:'2026-11-09'},
 demo_task_02:{title:titles.closed,dueDate:'2026-11-18'},
 demo_task_04:{title:titles.undated,plannedStartDate:'',dueDate:''},
 demo_task_07:{title:titles.unavailable,dueDate:'2026-11-16'},
 demo_task_10:{title:titles.invalidDate,plannedStartDate:'2026-02-30',dueDate:'2026-11-17'},
 demo_task_11:{title:titles.wrongIdentity,dueDate:'2026-11-15'},
};
async function isolate(context:BrowserContext){
 const base=requireLoopbackDemoUrl(test.info().project.use.baseURL).origin;const denied:string[]=[];
 await context.route('**/*',route=>{const request=route.request(),url=new URL(request.url()),method=request.method();if(url.origin===base&&(['GET','HEAD'].includes(method)||method==='POST'&&url.pathname==='/api/auth/demo'))return route.fallback();denied.push(`${method} ${url.origin}${url.pathname}`);return route.abort();});return denied;
}
async function mockTasks(page:Page,hideReturned:()=>boolean=()=>false,holdRefresh:()=>Promise<void>=async()=>{}){
 const base=test.info().project.use.baseURL!;
 await page.route('**/api/data',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!==base||request.method()!=='GET')throw Error('Unexpected aggregate request');
  const response=await route.fetch();if(!response.ok())return route.fulfill({response});const body=await response.json();
  for(const task of body.data.tasks)Object.assign(task,recordedTasks[task.id]);
  const schedule=body.data.taskSchedules;
  schedule.demo_task_01={...schedule.demo_task_01,workStartedDate:'2026-11-03',workStartedSource:'FTE_ACTUAL',finalClosedAt:'2026-11-05T02:00:00.000Z',latestDelivery:{id:'synthetic-2',sequence:2,plannedStartDate:'2026-11-02',dueDate:'2026-11-09',workStartedDate:'2026-11-03',workStartedSource:'FTE_ACTUAL',workFinishedDate:'2026-11-04',submittedAt:'2026-11-05T07:05:00.000Z',submittedBy:'demo_pm',reviewRequired:true,status:'RETURNED',returnedAt:'2026-11-06T02:00:00.000Z',closedAt:'',closedBy:'',deliveryVarianceWorkingDays:null,onTime:null,approvalLeadWorkingDays:null}};
  schedule.demo_task_02={...schedule.demo_task_02,workStartedDate:'2026-11-01',workStartedSource:'STATUS_TRANSITION',latestDelivery:{...schedule.demo_task_01.latestDelivery,id:'synthetic-closed',sequence:1,status:'CLOSED',returnedAt:'',closedAt:'2026-11-07T04:00:00.000Z',closedBy:'demo_pm'}};
  schedule.demo_task_04={...schedule.demo_task_04,workStartedDate:'',workStartedSource:'',latestDelivery:null};delete schedule.demo_task_07;
  schedule.demo_task_11={...schedule.demo_task_01,taskId:'demo_task_01'};
  if(hideReturned()){body.data.tasks=body.data.tasks.filter((task:{id:string})=>task.id!=='demo_task_01');delete schedule.demo_task_01;await holdRefresh();}
  await route.fulfill({response,json:body});
 });
}
async function login(page:Page){await page.clock.setFixedTime(new Date('2026-11-12T05:00:00Z'));await page.addInitScript(()=>localStorage.setItem('pm-language','en'));await page.goto('/tasks?view=gantt&project=prj_q4');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('region',{name:'Gantt Chart'})).toBeVisible();}
const details=(page:Page,title:string)=>page.locator('details.gantt-recorded-dates').filter({has:page.getByRole('button',{name:`Recorded dates for ${title}`,exact:true})});
const fact=(root:ReturnType<typeof details>,label:string)=>root.locator('dt').filter({hasText:new RegExp(`^${label}$`)}).locator('..').locator('dd');

test('timeline distinguishes planned dates and the latest returned or closed delivery',async({page,context})=>{
 const denied=await isolate(context);await mockTasks(page);await login(page);
 await expect(page.locator('.gantt-note')).toContainText('due-date markers');await expect(page.locator('.gantt-note')).not.toContainText('milestones');
 const returned=details(page,titles.returned);await returned.getByRole('button',{name:`Recorded dates for ${titles.returned}`,exact:true}).click();
 await expect(returned).toContainText('Latest delivery #2 · Returned');await expect(returned.locator('time[datetime="2026-11-02"]')).toBeVisible();await expect(returned.locator('time[datetime="2026-11-09"]')).toBeVisible();
 await expect(fact(returned,'Recorded work start')).toContainText('Actual entry');await expect(fact(returned,'Work finished')).toContainText('4 Nov 26');
 await expect(fact(returned,'Submitted').locator('time[datetime="2026-11-05T07:05:00.000Z"]')).toContainText('14:05');await expect(fact(returned,'Closed')).toHaveText('Not recorded');await expect(returned.locator('time[datetime="2026-11-05T02:00:00.000Z"]')).toHaveCount(0);await returned.screenshot({path:test.info().outputPath('gantt-desktop-details.png')});
 const closed=details(page,titles.closed);await closed.getByRole('button',{name:`Recorded dates for ${titles.closed}`,exact:true}).click();await expect(closed).toContainText('Latest delivery #1 · Closed');await expect(fact(closed,'Recorded work start')).toContainText('Status change');await expect(fact(closed,'Closed').locator('time[datetime="2026-11-07T04:00:00.000Z"]')).toContainText('11:00');
 const invalid=details(page,titles.invalidDate);await invalid.getByRole('button',{name:`Recorded dates for ${titles.invalidDate}`,exact:true}).click();await expect(fact(invalid,'Planned start')).toHaveText('Invalid recorded date');await expect(invalid.locator('time[datetime="2026-02-30"]')).toHaveCount(0);
 const wrongIdentity=details(page,titles.wrongIdentity);await wrongIdentity.getByRole('button',{name:`Recorded dates for ${titles.wrongIdentity}`,exact:true}).click();await expect(wrongIdentity).toContainText('Schedule information unavailable');await expect(wrongIdentity).not.toContainText('Latest delivery #2');expect(denied).toEqual([]);
});

test('undated and unavailable records remain distinct and keyboard usable on mobile',async({page,context})=>{
 await page.setViewportSize({width:320,height:800});const denied=await isolate(context);await mockTasks(page);await login(page);
 const undated=details(page,titles.undated),toggle=undated.getByRole('button',{name:`Recorded dates for ${titles.undated}`,exact:true});await toggle.focus();await page.keyboard.press('Enter');await expect(undated).toHaveAttribute('open','');await expect(toggle).toHaveAttribute('aria-expanded','true');const contentId=await toggle.getAttribute('aria-controls');expect(contentId).toBeTruthy();await expect(undated.locator('.gantt-date-detail')).toHaveAttribute('id',contentId!);await expect(fact(undated,'Due date')).toHaveText('Not recorded');await expect(undated).toContainText('No delivery recorded');await page.keyboard.press('Space');await expect(toggle).toHaveAttribute('aria-expanded','false');await page.keyboard.press('Enter');await expect(toggle).toHaveAttribute('aria-expanded','true');
 const unavailable=details(page,titles.unavailable);await unavailable.getByRole('button',{name:`Recorded dates for ${titles.unavailable}`,exact:true}).click();await expect(unavailable).toContainText('Schedule information unavailable');await expect(unavailable).not.toContainText('No delivery recorded');
 const box=await toggle.boundingBox();expect(box).not.toBeNull();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(320);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);const accessibility=await new AxeBuilder({page}).include('.gantt-unscheduled').analyze();expect(accessibility.violations.filter(issue=>issue.impact==='serious'||issue.impact==='critical')).toEqual([]);await undated.screenshot({path:test.info().outputPath('gantt-mobile-details.png')});expect(denied).toEqual([]);
});

test('filter and scope refresh remove details for records no longer visible',async({page,context})=>{
 const denied=await isolate(context);let hide=false,release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});await mockTasks(page,()=>hide,()=>gate);await login(page);
 const returned=details(page,titles.returned);await returned.getByRole('button',{name:`Recorded dates for ${titles.returned}`,exact:true}).click();await expect(returned).toContainText('Latest delivery #2');
 const search=page.getByRole('textbox',{name:'Search tasks'});await search.fill(titles.closed);await expect(details(page,titles.returned)).toHaveCount(0);await search.fill('');await expect(details(page,titles.returned)).not.toHaveAttribute('open','');
 try{await details(page,titles.returned).getByRole('button',{name:`Recorded dates for ${titles.returned}`,exact:true}).click();hide=true;await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(details(page,titles.returned)).not.toBeVisible();release();await expect(details(page,titles.returned)).toHaveCount(0);await expect(page.getByText('Latest delivery #2',{exact:false})).toHaveCount(0);expect(denied).toEqual([]);}finally{release();}
});

test('Thai labels describe the latest attempt without changing data',async({page,context})=>{
 const denied=await isolate(context);await mockTasks(page);await login(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 const section=page.locator('details.gantt-recorded-dates').filter({has:page.getByRole('button',{name:`วันที่บันทึกของ ${titles.returned}`,exact:true})});await section.getByRole('button',{name:`วันที่บันทึกของ ${titles.returned}`,exact:true}).click();await expect(section).toContainText('แผนปัจจุบัน');await expect(section).toContainText('การส่งงานล่าสุด #2 · ส่งกลับ');await expect(section).toContainText('เวลาส่งงานใช้เขตเวลา Asia/Bangkok');expect(denied).toEqual([]);
});
