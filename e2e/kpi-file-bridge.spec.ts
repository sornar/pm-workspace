import {test,expect} from '@playwright/test';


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
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/kpi');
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
