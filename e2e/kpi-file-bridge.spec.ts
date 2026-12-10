import {test,expect} from '@playwright/test';

for(const language of ['en','th'] as const)for(const mobile of [false,true]){
 test(`G3 UTF8 iframe error/retry ${language} ${mobile?'mobile':'desktop'}`,async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
  await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
  await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});await page.goto('/kpi');
  const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
  const input=frame.locator('#importFileInput');await expect(input).toBeEnabled();
  const writes:string[]=[];page.on('request',request=>{if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());});
  await page.evaluate(()=>localStorage.setItem('pm-import:demo:pm:projects',JSON.stringify({kind:'projects',rows:[],createdAt:'2026-01-01'})));
  const draft=await page.evaluate(()=>localStorage.getItem('pm-import:demo:pm:projects'));
  const canary='PRIVATE_G3_IFRAME_CANARY';
  for(const [i,buffer] of [Buffer.concat([Buffer.from('KPI Name\n'+canary),Buffer.from([0xe0,0xb8])]),Buffer.from('KPI Name\na\0b'),Buffer.from([0xfe,0xff,0,65]),Buffer.from([0x50,0x4b,3,4])].entries()){
   await input.setInputFiles({name:`invalid-${i}.csv`,mimeType:'text/csv',buffer});
   await expect(frame.locator('#appStatus')).toBeVisible();await expect(frame.locator('#appStatus')).toContainText(/UTF-8|control/i);
   const status=frame.locator('#appStatus');await expect(status).not.toContainText(canary);await expect(status).toContainText(/[ก-๙]/);
   // The existing toast is fixed to the tall iframe's bottom; navigate the host page without changing its CSS.
   await status.scrollIntoViewIfNeeded();await page.keyboard.press('Control+End');await expect(status).toBeInViewport();expect(await status.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   if(i===0&&language==='th'&&mobile)await page.screenshot({path:'.data/g3-iframe-th-mobile-error.png'});
   await expect(input).toBeEnabled();await expect(frame.getByRole('dialog')).toHaveCount(0);expect(writes).toEqual([]);
  }
  const trigger=frame.locator('#importFileBtn');await expect(trigger).toBeVisible();await trigger.focus();await expect(trigger).toBeFocused();
  const chooserEvent=page.waitForEvent('filechooser');await trigger.press('Enter');const chooser=await chooserEvent;
  await chooser.setFiles({name:'valid.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFFKPI Name,Owner,Team,Target,Actual,Unit\r\nG3 ภาษาไทย �,PM,MASTER&ORDER ALLOCATION,100,0,%')});
  const preview=frame.getByRole('dialog');await expect(preview).toBeVisible();await expect(preview).toHaveCount(1);await expect(preview).toContainText('G3 ภาษาไทย �');
  await expect(input).toBeEnabled();expect(writes).toEqual([]);expect(await page.evaluate(()=>localStorage.getItem('pm-import:demo:pm:projects'))).toBe(draft);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
}

test('G3 UTF8 iframe retry rejects stale and foreign replies before accepting the correlated result once',async({page})=>{
 await page.addInitScript(()=>{
  if(window===parent)return;
  const state=window as unknown as {g3Waiting?:boolean;g3Reply?:(mode:string)=>void};let releasing=false;
  window.addEventListener('message',event=>{
   if(!releasing&&event.source===parent&&event.origin===location.origin&&event.data?.type==='pm-kpi-import-parsed'&&event.data.rows){
    event.stopImmediatePropagation();state.g3Waiting=true;
    state.g3Reply=(mode:string)=>{releasing=true;window.dispatchEvent(new MessageEvent('message',{
     data:mode==='stale'?{...event.data,requestId:'stale-'+event.data.requestId}:event.data,
     origin:mode==='origin'?'https://foreign.invalid':event.origin,source:mode==='source'?window:event.source,
    }));releasing=false;if(mode==='correct')state.g3Waiting=false;};
   }
  },true);
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');const input=frame.locator('#importFileInput');
 const writes:string[]=[];page.on('request',request=>{if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());});
 await input.setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
 await expect(frame.locator('#appStatus')).toContainText('UTF-8');await expect(input).toBeEnabled();
 await input.setInputFiles({name:'valid.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name,Owner,Team,Target,Actual,Unit\nCorrelated Thai ไทย,PM,MASTER&ORDER ALLOCATION,100,0,%')});
 await expect.poll(()=>frame.locator('html').evaluate(()=>Boolean((window as unknown as {g3Waiting?:boolean}).g3Waiting))).toBe(true);
 for(const mode of ['stale','origin','source']){
  await frame.locator('html').evaluate((_,value)=>(window as unknown as {g3Reply:(mode:string)=>void}).g3Reply(value),mode);
  await expect(input).toBeDisabled();await expect(frame.getByRole('dialog')).toHaveCount(0);
 }
 await frame.locator('html').evaluate(()=>(window as unknown as {g3Reply:(mode:string)=>void}).g3Reply('correct'));
 await expect(frame.getByRole('dialog')).toHaveCount(1);await expect(input).toBeEnabled();
 await frame.locator('html').evaluate(()=>(window as unknown as {g3Reply:(mode:string)=>void}).g3Reply('correct'));
 await expect(frame.getByRole('dialog')).toHaveCount(1);expect(writes).toEqual([]);
});



test('KPI file bridge recovers from parsing error and waits for a delayed correlated response',async({page})=>{
 await page.addInitScript(()=>{
  if(window===parent)return;
  const state=window as unknown as {releaseParsed?:()=>void;parsedWaiting?:boolean};
  let releasing=false;
  window.addEventListener('message',event=>{
   if(!releasing&&event.source===parent&&event.origin===location.origin&&event.data?.type==='pm-kpi-import-parsed'&&event.data.rows){
    event.stopImmediatePropagation();state.parsedWaiting=true;
    state.releaseParsed=()=>{state.parsedWaiting=false;releasing=true;window.dispatchEvent(new MessageEvent('message',{data:event.data,origin:event.origin,source:event.source}));releasing=false;};
   }
  },true);
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('#addKpiBtn')).toBeEnabled();await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 const input=frame.locator('#importFileInput');await expect(input).toBeEnabled();
 await input.setInputFiles({name:'broken.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('not a workbook')});
 await expect(frame.locator('#appStatus')).toBeVisible();await expect(input).toBeEnabled();await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).not.toBeVisible();
 await input.setInputFiles({name:'delayed.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name,Owner,Team,Target,Actual,Unit\nDelayed import,PM,MASTER&ORDER ALLOCATION,100,0,%')});
 await expect.poll(()=>frame.locator('html').evaluate(()=>Boolean((window as unknown as {parsedWaiting?:boolean}).parsedWaiting))).toBe(true);
 await expect(input).toBeDisabled();await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).not.toBeVisible();
 await frame.locator('html').evaluate(()=>(window as unknown as {releaseParsed:()=>void}).releaseParsed());
 await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).toBeVisible();await expect(input).toBeEnabled();
});
