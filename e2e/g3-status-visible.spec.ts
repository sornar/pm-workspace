import {test,expect} from '@playwright/test';

for(const language of ['en','th'] as const)for(const mobile of [false,true]){
 test(`G3 persistent host error ${language} ${mobile?'mobile':'desktop'}`,async({page},testInfo)=>{
  test.setTimeout(90000);
  const pageErrors:string[]=[],consoleErrors:string[]=[];
  let authenticated=false;
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('console',message=>{if(authenticated&&message.type()==='error')consoleErrors.push(message.text());});
  await page.goto('/');
  await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
  authenticated=true;
  await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
  await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});
  await page.goto('/kpi');
  await expect(page).toHaveURL(/\/kpi$/);
  await expect(page).toHaveTitle(/PM Workspace/);
  await expect(page.locator('nextjs-portal')).toHaveCount(0);
  const frame=page.frameLocator('iframe[title="Smart KPI"]');
  await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
  const input=frame.locator('#importFileInput');
  await expect(input).toBeEnabled();
  const writes:string[]=[];
  page.on('request',request=>{const path=new URL(request.url()).pathname;if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(path))writes.push(path);});
  await page.evaluate(()=>localStorage.setItem('pm-import:demo:pm:projects',JSON.stringify({kind:'projects',rows:[],createdAt:'2026-01-01'})));
  const draft=await page.evaluate(()=>localStorage.getItem('pm-import:demo:pm:projects'));
  const chooserPromise=page.waitForEvent('filechooser');
  await frame.locator('#importFileBtn').click();
  const chooser=await chooserPromise;
  const scrollBefore=await page.evaluate(()=>window.scrollY);
  const canary='PRIVATE_G3_STATUS_CANARY';
  await chooser.setFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.concat([Buffer.from('KPI Name\n'+canary),Buffer.from([0xe0,0xb8])])});
  const status=page.getByTestId('kpi-error-status');
  await expect(status).toHaveAttribute('data-state','open',{timeout:10000});
  await expect(status).toBeInViewport({ratio:1});
  const live=status.getByRole('status');
  await expect(live).toHaveAttribute('aria-live','polite');
  await expect(live).toContainText('UTF-8');
  await expect(live).not.toContainText(canary);
  await expect(frame.locator('#appStatus')).toBeHidden();
  expect(await page.evaluate(()=>window.scrollY)).toBe(scrollBefore);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const close=status.getByRole('button',{name:language==='th'?'ปิดข้อความแจ้งข้อผิดพลาด':'Dismiss error message'});
  await expect(close).toBeVisible();
  if((!mobile&&language==='en')||(mobile&&language==='th'))await page.screenshot({path:testInfo.outputPath(`g3-status-${language}-${mobile?'mobile':'desktop'}.png`),fullPage:false});
  if(mobile&&language==='th'){
   await page.getByRole('button',{name:'English',exact:true}).click();
   await expect(status.getByRole('button',{name:'Dismiss error message'})).toBeVisible();
   await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
   await expect(close).toBeVisible();
  }
  await page.waitForTimeout(5600);
  await expect(status).toHaveAttribute('data-state','open');
  await page.evaluate(()=>window.scrollBy(0,300));
  await expect(status).toBeInViewport({ratio:1});
  if(mobile){await page.setViewportSize({width:390,height:540});await expect(status).toBeInViewport({ratio:1});}
  if(!mobile&&language==='en'){
   await page.getByRole('button',{name:'English',exact:true}).focus();
   let reached=false;
   for(let i=0;i<120;i++){
    await page.keyboard.press('Tab');
    if(await close.evaluate(element=>element===document.activeElement)){reached=true;break;}
   }
   expect(reached,'The dismiss button must be reachable by keyboard.').toBe(true);
  }else await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(status).toHaveAttribute('data-state','closed');
  await expect(close).toHaveCount(0);
  await expect(input).toBeEnabled();
  await input.setInputFiles({name:'valid.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFFKPI Name,Owner,Team,Target,Actual,Unit\r\nG3 ภาษาไทย �,PM,MASTER&ORDER ALLOCATION,100,0,%')});
  const preview=frame.getByRole('dialog');
  await expect(preview).toBeVisible();
  await expect(preview).toHaveCount(1);
  await expect(preview).toContainText('G3 ภาษาไทย �');
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>localStorage.getItem('pm-import:demo:pm:projects'))).toBe(draft);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
 });
}

test('G3 host ignores foreign status messages and preserves an error through transient success',async({page})=>{
 test.setTimeout(90000);
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 const status=page.getByTestId('kpi-error-status');
 await page.evaluate(()=>{
  const source=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]')!.contentWindow;
  window.dispatchEvent(new MessageEvent('message',{origin:'https://foreign.invalid',source,data:{type:'pm-kpi-status-error',message:'foreign status'}}));
  window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source:window,data:{type:'pm-kpi-status-error',message:'wrong source'}}));
 });
 await expect(status).toHaveAttribute('data-state','closed');
 await frame.locator('#importFileInput').setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
 await expect(status).toHaveAttribute('data-state','open');await expect(status).toContainText('UTF-8');
 await page.evaluate(()=>{
  const source=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]')!.contentWindow;
  window.dispatchEvent(new MessageEvent('message',{origin:'https://foreign.invalid',source,data:{type:'pm-kpi-status-reset'}}));
  window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source:window,data:{type:'pm-kpi-status-reset'}}));
 });
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(message:string,type:string)=>void}).showAppStatus('KPI saved','success');});
 await expect(frame.locator('#appStatus')).toContainText('KPI saved');
 await page.waitForTimeout(5600);
 await expect(frame.locator('#appStatus')).toBeHidden();
 await expect(status).toHaveAttribute('data-state','open');
 await expect(status).toContainText('UTF-8');
 await status.getByRole('button',{name:'Dismiss error message'}).click();
 await expect(status).toHaveAttribute('data-state','closed');
});

test('G3 host shows a delayed error while the iframe is entirely outside the viewport',async({page},testInfo)=>{
 test.setTimeout(90000);
 await page.addInitScript(()=>{
  if(window===parent)return;
  const state=window as unknown as {g3ErrorWaiting?:boolean;g3ReleaseError?:()=>void};let releasing=false;
  window.addEventListener('message',event=>{
   if(!releasing&&event.origin===location.origin&&event.source===parent&&event.data?.type==='pm-kpi-import-parsed'&&event.data.error){
    event.stopImmediatePropagation();state.g3ErrorWaiting=true;
    state.g3ReleaseError=()=>{releasing=true;window.dispatchEvent(new MessageEvent('message',{data:event.data,origin:event.origin,source:event.source}));releasing=false;state.g3ErrorWaiting=false;};
   }
  },true);
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.setViewportSize({width:390,height:844});await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 await frame.locator('#importFileInput').setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
 await expect.poll(()=>frame.locator('html').evaluate(()=>Boolean((window as unknown as {g3ErrorWaiting?:boolean}).g3ErrorWaiting))).toBe(true);
 await page.setViewportSize({width:390,height:320});await page.evaluate(()=>window.scrollTo(0,0));
 const box=await page.locator('iframe[title="Smart KPI"]').boundingBox();expect(box).not.toBeNull();expect(box!.y).toBeGreaterThanOrEqual(320);
 await frame.locator('html').evaluate(()=>(window as unknown as {g3ReleaseError:()=>void}).g3ReleaseError());
 const status=page.getByTestId('kpi-error-status');await expect(status).toHaveAttribute('data-state','open');await expect(status).toBeInViewport({ratio:1});
 await page.screenshot({path:testInfo.outputPath('g3-status-iframe-offscreen.png'),fullPage:false});
 expect(await page.evaluate(()=>window.scrollY)).toBe(0);
 await status.getByRole('button',{name:'Dismiss error message'}).click();
 await expect(status).toHaveAttribute('data-state','closed');expect(await page.evaluate(()=>window.scrollY)).toBe(0);
});

test('G3 retains a dismissible iframe error when the host lacks status capability',async({page})=>{
 test.setTimeout(30000);
 await page.addInitScript(()=>{
  if(window===parent)return;
  let replaying=false;
  window.addEventListener('message',event=>{
   if(!replaying&&event.origin===location.origin&&event.source===parent&&event.data?.type==='pm-kpi-host-ready'&&event.data.errorStatus===true){
    event.stopImmediatePropagation();replaying=true;
    window.dispatchEvent(new MessageEvent('message',{origin:event.origin,source:event.source,data:{type:'pm-kpi-host-ready'}}));
    replaying=false;
   }
  },true);
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 await frame.locator('#importFileInput').setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
 const local=frame.locator('#appStatus');await expect(local).toBeVisible();await expect(local).toContainText('UTF-8');
 await expect(page.getByTestId('kpi-error-status')).toHaveAttribute('data-state','closed');
 await page.waitForTimeout(5600);await expect(local).toBeVisible();
 // A legacy host has no viewport status bridge, so reach the iframe's bottom as a user would.
 await page.keyboard.press('Control+End');await expect(local).toBeInViewport();
 await local.getByRole('button',{name:'Dismiss error message'}).click();await expect(local).toBeHidden();
});

const queuedScenarios=[
 {legacy:false,language:'en',mobile:false},
 {legacy:false,language:'th',mobile:false},
 {legacy:false,language:'en',mobile:true},
 {legacy:false,language:'th',mobile:true},
 {legacy:true,language:'en',mobile:false},
] as const;
for(const {legacy,language,mobile} of queuedScenarios)test(`G3 queued errors remain until dismissed ${legacy?'legacy iframe':'host'} ${language} ${mobile?'mobile':'desktop'}`,async({page},testInfo)=>{
 test.setTimeout(60000);
 await page.addInitScript(({legacy})=>{
  if(window===parent){
   const state=window as unknown as {g3HostErrors?:number};state.g3HostErrors=0;
   window.addEventListener('message',event=>{
    const frame=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]');
    if(event.origin===location.origin&&event.source===frame?.contentWindow&&event.data?.type==='pm-kpi-status-error')state.g3HostErrors=(state.g3HostErrors??0)+1;
   },true);
   return;
  }
  const state=window as unknown as {g3ParsedErrors?:number};state.g3ParsedErrors=0;
  let replaying=false;
  window.addEventListener('message',event=>{
   if(event.origin!==location.origin||event.source!==parent)return;
   if(event.data?.type==='pm-kpi-import-parsed'&&event.data.error)state.g3ParsedErrors=(state.g3ParsedErrors??0)+1;
   if(legacy&&!replaying&&event.data?.type==='pm-kpi-host-ready'&&event.data.errorStatus===true){
    event.stopImmediatePropagation();replaying=true;
    window.dispatchEvent(new MessageEvent('message',{origin:event.origin,source:event.source,data:{type:'pm-kpi-host-ready'}}));
    replaying=false;
   }
  },true);
 },{legacy});
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
 await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 const input=frame.locator('#importFileInput');
 const writes:string[]=[];page.on('request',request=>{if(['POST','PUT','PATCH','DELETE'].includes(request.method())&&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());});
 const status=legacy?frame.locator('#appStatus'):page.getByTestId('kpi-error-status');
 await input.setInputFiles({name:'invalid-utf8.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
 await expect(status).toContainText('UTF-8');await expect(input).toBeEnabled();
 await input.setInputFiles({name:'invalid-control.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name\na\0b')});
 await expect.poll(()=>frame.locator('html').evaluate(()=>((window as unknown as {g3ParsedErrors?:number}).g3ParsedErrors??0))).toBe(2);
 await expect(input).toBeEnabled();
 await input.setInputFiles({name:'duplicate-control.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name\na\0b')});
 await expect.poll(()=>frame.locator('html').evaluate(()=>((window as unknown as {g3ParsedErrors?:number}).g3ParsedErrors??0))).toBe(3);
 await expect(input).toBeEnabled();
 if(!legacy)await expect.poll(()=>page.evaluate(()=>((window as unknown as {g3HostErrors?:number}).g3HostErrors??0))).toBe(3);
 await expect(status).toContainText('UTF-8');
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(message:string,type:string)=>void}).showAppStatus('KPI saved','success');});
 await expect(status).toContainText('UTF-8');
 if(legacy){await page.keyboard.press('Control+End');await expect(status).toBeInViewport();}
 const dismiss=status.getByRole('button',{name:language==='th'?'ปิดข้อความแจ้งข้อผิดพลาด':'Dismiss error message'});
 await dismiss.focus();await page.keyboard.press('Enter');await expect(status).toContainText('control characters');
 await expect(status).toBeVisible();await expect(dismiss).toBeFocused();
 if(!legacy&&mobile&&language==='th')await page.screenshot({path:testInfo.outputPath('g3-queued-second-error-th-mobile.png'),fullPage:false});
 await page.keyboard.press('Enter');
 if(legacy)await expect(status).toBeHidden();else await expect(status).toHaveAttribute('data-state','closed');
 if(!mobile&&language==='en'){
  await input.setInputFiles({name:'reset-utf8.csv',mimeType:'text/csv',buffer:Buffer.from([0xc3,0x28])});
  await expect(status).toContainText('UTF-8');await expect(input).toBeEnabled();
  await input.setInputFiles({name:'reset-control.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name\na\0b')});
  await expect.poll(()=>frame.locator('html').evaluate(()=>((window as unknown as {g3ParsedErrors?:number}).g3ParsedErrors??0))).toBe(5);
  await expect(input).toBeEnabled();
  if(!legacy)await expect.poll(()=>page.evaluate(()=>((window as unknown as {g3HostErrors?:number}).g3HostErrors??0))).toBe(5);
  await frame.locator('html').evaluate(()=>{(window as unknown as {clearProtectedState:()=>void}).clearProtectedState();});
  if(legacy)await expect(status).toBeHidden();else await expect(status).toHaveAttribute('data-state','closed');
 }
 expect(writes).toEqual([]);
});
