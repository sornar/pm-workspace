import {test,expect,type Page,type Locator} from '@playwright/test';

async function login(page:Page,member='Pakkad · Demo PM'){
 await page.goto('/settings');
 await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.goto('/settings');
}

function bangkokToday(){
 return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}
function shift(date:string,days:number){
 const value=new Date(date+'T00:00:00Z');value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);
}
function nextWeekday(day:number){
 const today=bangkokToday(),value=new Date(today+'T00:00:00Z');
 let delta=(day-value.getUTCDay()+7)%7;if(delta===0)delta=7;
 return shift(today,delta);
}
async function selectDate(calendar:Locator,date:string){
 // count() is immediate: wait for the actual calendar before deciding to navigate.
 await expect(calendar.locator('[data-work-calendar-date]')).toHaveCount(42);
 for(let i=0;i<3;i++){
  const button=calendar.getByRole('button',{name:`Select ${date}`,exact:true});
  if(await button.count()){await button.click();return;}
  await calendar.getByRole('button',{name:'Next month',exact:true}).click();
 }
 throw new Error(`Calendar date ${date} was not reachable`);
}

async function saveCalendar(page:Page,calendar:Locator){
 const [response]=await Promise.all([
  page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST'&&response.request().postDataJSON()?.command?.type==='SAVE_WORK_CALENDAR'),
  calendar.getByRole('button',{name:'Save calendar',exact:true}).click()
 ]);
 expect(response.ok()).toBe(true);
 const body=await response.json();expect(body.result?.version).toBeGreaterThan(0);
}

test('ReUI Work Calendar uses click-to-edit defaults for weekdays and weekends',async({page})=>{
 await page.setViewportSize({width:1280,height:720});
 await login(page);
 const calendar=page.getByRole('region',{name:'Work calendar',exact:true});
 await expect(calendar.locator('[data-slot="event-calendar"]')).toBeVisible();
 await expect(calendar.getByRole('button',{name:'Previous month',exact:true})).toBeVisible();
 await expect(calendar.getByRole('button',{name:'Today',exact:true})).toBeVisible();
 await expect(calendar.getByRole('button',{name:'Next month',exact:true})).toBeVisible();

 const monday=nextWeekday(1);
 await selectDate(calendar,monday);
 await expect(calendar.getByText(`Selected date · ${monday}`,{exact:true})).toBeVisible();
 await expect(calendar.getByRole('combobox',{name:'Type',exact:true})).toHaveValue('off');

 const saturday=nextWeekday(6);
 await selectDate(calendar,saturday);
 await expect(calendar.getByText(`Selected date · ${saturday}`,{exact:true})).toBeVisible();
 await expect(calendar.getByRole('combobox',{name:'Type',exact:true})).toHaveValue('work');
});

test('Work Calendar draft changes require explicit Save and persisted exceptions reload into the editor',async({page})=>{
 await login(page);
 const calendar=page.getByRole('region',{name:'Work calendar',exact:true}),date=nextWeekday(2),name=`Explicit save holiday ${Date.now()}`;

 await selectDate(calendar,date);
 await calendar.getByLabel('Holiday / special workday name',{exact:true}).fill(name);
 await calendar.getByRole('button',{name:'Add / update exception',exact:true}).click();
 await expect(calendar.getByRole('button',{name:`Select ${date}`,exact:true})).toContainText(name);

 await page.reload();
 const reloaded=page.getByRole('region',{name:'Work calendar',exact:true});
 await selectDate(reloaded,date);
 await expect(reloaded.getByLabel('Holiday / special workday name',{exact:true})).toHaveValue('');

 await reloaded.getByLabel('Holiday / special workday name',{exact:true}).fill(name);
 await reloaded.getByRole('button',{name:'Add / update exception',exact:true}).click();
 await saveCalendar(page,reloaded);
 await expect(reloaded.getByRole('button',{name:'Save calendar',exact:true})).toBeDisabled();

 await page.reload();
 const persisted=page.getByRole('region',{name:'Work calendar',exact:true});
 await selectDate(persisted,date);
 await expect(persisted.getByLabel('Holiday / special workday name',{exact:true})).toHaveValue(name);
 await expect(persisted.getByRole('combobox',{name:'Type',exact:true})).toHaveValue('off');
 await persisted.getByRole('button',{name:'Remove exception',exact:true}).click();
 await saveCalendar(page,persisted);
});

test('non-PM sees the ReUI Work Calendar read-only',async({page})=>{
 await login(page,'Mali · Demo');
 const calendar=page.getByRole('region',{name:'Work calendar',exact:true});
 await expect(calendar.locator('[data-slot="event-calendar"]')).toBeVisible();
 await expect(calendar.getByRole('button',{name:'Save calendar',exact:true})).toHaveCount(0);
 await expect(calendar.getByRole('button',{name:'Add / update exception',exact:true})).toHaveCount(0);
 await expect(calendar.getByLabel('Holiday / special workday name',{exact:true})).toHaveCount(0);
});
