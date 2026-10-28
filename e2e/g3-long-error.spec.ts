import {test,expect,type Page} from '@playwright/test';

async function openKpi(page:Page,language:'en'|'th',viewport:{width:number;height:number}){
 await page.setViewportSize(viewport);await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await page.getByTestId('desktop-sidebar').waitFor({state:'attached'});
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();await page.goto('/kpi');
 const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');return frame;
}

for(const c of [
 {language:'en',name:'desktop',viewport:{width:1440,height:960},keyboard:false},
 {language:'th',name:'mobile',viewport:{width:390,height:844},keyboard:true},
 {language:'en',name:'landscape',viewport:{width:667,height:375},keyboard:false},
] as const)test('G3 long error keeps dialog dismiss actionable '+c.name+' '+c.language,async({page})=>{
 const frame=await openKpi(page,c.language,c.viewport);await frame.locator('#addKpiBtn').click();const modal=frame.locator('#kpiModal');await expect(modal).toHaveClass(/active/);
 await frame.locator('#kpiName').fill('Preserved long-error draft');
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(message:string,type:string)=>void}).showAppStatus('ERR '+('x'.repeat(2044)),'error');});
 const host=page.getByTestId('kpi-error-status');await expect(host).toHaveAttribute('data-state','open');
 await expect(host).toHaveAttribute('data-presentation','dialog');await expect(host).toBeHidden();
 const message=host.locator('p[role="status"]');expect(await message.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
 const dismiss=modal.getByRole('button',{name:c.language==='th'?'ปิดข้อความแจ้งข้อผิดพลาด':'Dismiss error message',exact:true});await expect(dismiss).toBeVisible();await dismiss.focus();
 const box=await dismiss.boundingBox();expect(box).not.toBeNull();
 const hit=await page.evaluate(({x,y})=>{const el=document.elementFromPoint(x,y),notice=document.querySelector('[data-testid="kpi-error-status"]');return {underHost:!!el&&!!notice&&notice.contains(el),isIframe:el?.tagName==='IFRAME'};},{x:box!.x+box!.width/2,y:box!.y+box!.height/2});
 expect(hit).toEqual({underHost:false,isIframe:true});
 if(c.keyboard)await page.keyboard.press('Enter');else await page.mouse.click(box!.x+box!.width/2,box!.y+box!.height/2);
 await expect(host).toHaveAttribute('data-state','closed');await expect(modal).toHaveClass(/active/);await expect(frame.locator('#kpiName')).toHaveValue('Preserved long-error draft');
});

test('G3 long host error can be read and dismissed using the keyboard',async({page})=>{
 const frame=await openKpi(page,'th',{width:390,height:844});
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(message:string,type:string)=>void}).showAppStatus('ERR '+('x'.repeat(2044)),'error');});
 const host=page.getByTestId('kpi-error-status'),message=host.getByRole('status'),dismiss=host.getByRole('button',{name:'ปิดข้อความแจ้งข้อผิดพลาด',exact:true});
 await expect(host).toHaveAttribute('data-state','open');await expect(message).toHaveAttribute('tabindex','0');expect(await message.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
 await dismiss.focus();await page.keyboard.press('Shift+Tab');await expect(message).toBeFocused();await page.keyboard.press('End');
 await expect.poll(()=>message.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
 await page.keyboard.press('Tab');await expect(dismiss).toBeFocused();await page.keyboard.press('Enter');await expect(host).toHaveAttribute('data-state','closed');
});

test('G3 restores the host notice when the dialog leaves the viewport',async({page})=>{
 const frame=await openKpi(page,'en',{width:390,height:844});await frame.locator('#addKpiBtn').click();
 await frame.locator('html').evaluate(()=>{(window as unknown as {showAppStatus:(message:string,type:string)=>void}).showAppStatus('Dialog viewport fallback','error');});
 const host=page.getByTestId('kpi-error-status');await expect(host).toHaveAttribute('data-presentation','dialog');await expect(host).toBeHidden();
 await page.setViewportSize({width:390,height:320});await page.evaluate(()=>window.scrollTo(0,0));
 const box=await page.locator('iframe[title="Smart KPI"]').boundingBox();expect(box).not.toBeNull();expect(box!.y).toBeGreaterThanOrEqual(320);
 await expect(host).toHaveAttribute('data-presentation','host');await expect(host).toBeVisible();await expect(host).toBeInViewport({ratio:1});
 await host.getByRole('button',{name:'Dismiss error message',exact:true}).click();await expect(host).toHaveAttribute('data-state','closed');
});
