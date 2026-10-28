import {test,expect,type Page,type FrameLocator} from '@playwright/test';

async function openKpi(page:Page,language:'en'|'th',mobile:boolean,legacy=false){
 if(legacy)await page.addInitScript(()=>{
  if(window===parent)return;let replaying=false;
  window.addEventListener('message',event=>{if(!replaying&&event.origin===location.origin&&event.source===parent&&event.data?.type==='pm-kpi-host-ready'&&event.data.errorStatus===true){event.stopImmediatePropagation();replaying=true;window.dispatchEvent(new MessageEvent('message',{origin:event.origin,source:event.source,data:{type:'pm-kpi-host-ready'}}));replaying=false;}},true);
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();await page.setViewportSize(mobile?{width:390,height:844}:{width:1440,height:960});await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');await expect(frame.locator('#addKpiBtn')).toBeEnabled();return frame;
}
async function fillKpi(frame:FrameLocator){
 await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');
 for(const [selector,value] of [['#kpiName','Local keyboard fixture'],['#kpiOwner','PM'],['#kpiTarget','100'],['#kpiActual','100'],['#kpiUnit','%'],['#kpiStartDate','2026-01-01'],['#kpiEndDate','2026-12-31']])await form.locator(selector).fill(value);
 await form.locator('#kpiTeam').selectOption({label:'MASTER&ORDER ALLOCATION'});return form;
}
async function reachByKeyboard(page:Page,frame:FrameLocator,dialogSelector:string,label:string){
 const button=frame.locator(dialogSelector).getByRole('button',{name:label,exact:true});await expect(button).toBeVisible();await frame.locator('#kpiName').focus();let reached=false;
 for(let i=0;i<120;i++){await page.keyboard.press('Tab');if(await button.evaluate(element=>element===document.activeElement)){reached=true;break}}
 expect(reached,'Dismiss must be reachable from inside the open dialog without escaping the modal.').toBe(true);await expect(button).toBeInViewport({ratio:1});return button;
}
const scenarios=[{language:'en',mobile:false,legacy:false},{language:'th',mobile:false,legacy:false},{language:'en',mobile:true,legacy:false},{language:'th',mobile:true,legacy:false},{language:'en',mobile:false,legacy:true}] as const;
for(const {language,mobile,legacy} of scenarios)test(`G3 modal error keyboard ${language} ${mobile?'mobile':'desktop'} ${legacy?'legacy':'host'}`,async({page},info)=>{
 test.setTimeout(90000);const frame=await openKpi(page,language,mobile,legacy);let intercepted=0;
 await page.route('**/api/kpi/commands',async route=>{if(route.request().method()==='POST'){intercepted++;await route.fulfill({status:422,contentType:'application/json',body:JSON.stringify({error:{code:'SYNTHETIC',message:'Local fixture failure'}})});}else await route.continue()});
 const form=await fillKpi(frame);await form.locator('button[type="submit"]').click();const modal=frame.locator('#kpiModal');await expect(modal).toHaveClass(/active/);
 const current=legacy?frame.locator('#appStatus'):page.getByTestId('kpi-error-status');await expect(current).toContainText('Could not save the KPI');expect(intercepted).toBe(1);
 const label=language==='th'?'ปิดข้อความแจ้งข้อผิดพลาด':'Dismiss error message';const button=await reachByKeyboard(page,frame,'#kpiModal',label);
 await expect(modal.getByRole('status')).toContainText('Could not save the KPI');if(mobile&&language==='th'&&!legacy)await page.screenshot({path:info.outputPath('modal-error-th-mobile.png'),fullPage:false});
 if(mobile&&language==='th'&&!legacy){await page.getByRole('button',{name:'English',exact:true}).click();await expect(modal.getByRole('button',{name:'Dismiss error message',exact:true})).toBeVisible();await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();await expect(button).toBeVisible();await button.focus();}
 await page.keyboard.press('Enter');if(legacy)await expect(current).toBeHidden();else await expect(current).toHaveAttribute('data-state','closed');await expect(button).toHaveCount(0);
 await expect(modal).toHaveClass(/active/);await expect(form.locator('#kpiName')).toHaveValue('Local keyboard fixture');await expect.poll(()=>modal.evaluate(element=>element.contains(document.activeElement))).toBe(true);
});

test('G3 modal preserves pending and queued errors across closing and reopening the dialog',async({page})=>{
 await page.addInitScript(()=>{if(window!==parent)return;const state=window as unknown as {g3DismissEvents:number;g3VisibilityEvents:number};state.g3DismissEvents=0;state.g3VisibilityEvents=0;window.addEventListener('message',event=>{if(event.data?.type==='pm-kpi-status-dismiss')state.g3DismissEvents++;if(event.data?.type==='pm-kpi-status-in-dialog')state.g3VisibilityEvents++;},true);});
 const frame=await openKpi(page,'en',false);await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(s:string,t:string)=>void}).showAppStatus('First pending error','error');});
 const host=page.getByTestId('kpi-error-status');await expect(host).toContainText('First pending error');await frame.locator('#addKpiBtn').click();let modal=frame.locator('#kpiModal');await expect(modal.getByRole('status')).toContainText('First pending error');await expect(host).toHaveAttribute('data-presentation','dialog');
 await page.evaluate(()=>{const source=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]')!.contentWindow;window.dispatchEvent(new MessageEvent('message',{origin:'https://foreign.invalid',source,data:{type:'pm-kpi-status-dismiss',message:'First pending error'}}));window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source:window,data:{type:'pm-kpi-status-dismiss',message:'First pending error'}}));});
 await page.evaluate(()=>{const source=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]')!.contentWindow;window.dispatchEvent(new MessageEvent('message',{origin:'https://foreign.invalid',source,data:{type:'pm-kpi-status-in-dialog',message:'First pending error',visible:false}}));window.dispatchEvent(new MessageEvent('message',{origin:location.origin,source:window,data:{type:'pm-kpi-status-in-dialog',message:'First pending error',visible:false}}));});
 const visibilityEvents=await page.evaluate(()=>(window as unknown as {g3VisibilityEvents:number}).g3VisibilityEvents);
 await frame.locator('html').evaluate(()=>parent.postMessage({type:'pm-kpi-status-in-dialog',message:'stale error',visible:false},location.origin));await expect.poll(()=>page.evaluate(()=>(window as unknown as {g3VisibilityEvents:number}).g3VisibilityEvents)).toBeGreaterThan(visibilityEvents);await expect(host).toHaveAttribute('data-presentation','dialog');
 await frame.locator('html').evaluate(()=>parent.postMessage({type:'pm-kpi-status-dismiss',message:'stale error'},location.origin));await expect.poll(()=>page.evaluate(()=>(window as unknown as {g3DismissEvents:number}).g3DismissEvents)).toBe(3);await expect(host).toContainText('First pending error');
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(s:string,t:string)=>void}).showAppStatus('Second pending error','error');});
 await expect(host).toContainText('First pending error');await expect(modal.getByRole('status')).toContainText('First pending error');
 await frame.locator('#kpiName').focus();await page.keyboard.press('Escape');await expect(modal).not.toHaveClass(/active/);await expect(host).toContainText('First pending error');
 await frame.locator('#addKpiBtn').click();modal=frame.locator('#kpiModal');await expect(modal.getByRole('status')).toContainText('First pending error');
 const dismiss=modal.getByRole('button',{name:'Dismiss error message',exact:true});await dismiss.click();await expect(host).toContainText('Second pending error');await expect(modal.getByRole('status')).toContainText('Second pending error');
 await dismiss.click();await expect(host).toHaveAttribute('data-state','closed');await expect(modal.getByRole('button',{name:'Dismiss error message',exact:true})).toHaveCount(0);
});

test('G3 modal error dismissal remains available inside a native conflict dialog',async({page})=>{
 const frame=await openKpi(page,'en',false);let intercepted=0;
 await page.route('**/api/kpi/commands',async route=>{if(route.request().method()==='POST'){intercepted++;await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:{code:'KPI_CONFLICT',message:'Local conflict',details:{current:null}}})});}else await route.continue()});
 const form=await fillKpi(frame);await form.locator('button[type="submit"]').click();const dialog=frame.getByRole('dialog',{name:'Compare changes — your draft is preserved'});await expect(dialog).toBeVisible();expect(intercepted).toBe(1);
 const host=page.getByTestId('kpi-error-status');await expect(host).toContainText('Could not save the KPI');const dismiss=dialog.getByRole('button',{name:'Dismiss error message',exact:true});await expect(dismiss).toBeVisible();await expect(dialog.getByRole('status')).toContainText('Could not save the KPI');
 await dialog.getByRole('button',{name:'Close',exact:true}).focus();let reached=false;const focused:string[]=[];for(let i=0;i<30;i++){await page.keyboard.press('Tab');if(await dismiss.evaluate(element=>element===document.activeElement)){reached=true;break}focused.push(await frame.locator('html').evaluate(()=>document.activeElement?.id||document.activeElement?.tagName||''));}expect(reached,`Native dialog focus sequence: ${focused.join(', ')}`).toBe(true);
 await page.keyboard.press('Enter');await expect(host).toHaveAttribute('data-state','closed');await expect(dialog).toBeVisible();await expect(form.locator('#kpiName')).toHaveValue('Local keyboard fixture');
 await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(frame.locator('#kpiModal')).toHaveClass(/active/);await expect(form.locator('#kpiName')).toHaveValue('Local keyboard fixture');
});
