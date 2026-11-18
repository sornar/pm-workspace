import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {chromium,expect as baseExpect,type Browser} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:30000});
const team='MASTER_ORDER_ALLOCATION';
const text={
 en:{SUM:['Sum','Adds the recorded numeric values for the period.'],RATIO_OF_SUMS:['Ratio of sums (%)','Divides the sum of numerators by the sum of denominators, then multiplies by 100. A zero total denominator means no activity.'],WEIGHTED_MEAN:['Weighted mean','Adds each certified total or value times its sample weight, then divides by the total weight. A zero total weight means no activity.'],LAST:['Latest observation','Uses the observation with the latest timestamp. Conflicting values at the same timestamp are invalid.']},
 th:{SUM:['ผลรวม','รวมค่าตัวเลขที่บันทึกไว้ในงวด'],RATIO_OF_SUMS:['อัตราส่วนของผลรวม (%)','นำผลรวมตัวเศษหารด้วยผลรวมตัวส่วน แล้วคูณ 100 หากผลรวมตัวส่วนเป็นศูนย์จะแสดงว่าไม่มีกิจกรรม'],WEIGHTED_MEAN:['ค่าเฉลี่ยถ่วงน้ำหนัก','รวมผลรวมที่รับรอง หรือค่าคูณน้ำหนักของแต่ละรายการ แล้วหารด้วยน้ำหนักรวม หากน้ำหนักรวมเป็นศูนย์จะแสดงว่าไม่มีกิจกรรม'],LAST:['ค่าที่สังเกตล่าสุด','ใช้ค่าที่มีเวลาล่าสุด หากเวลาเดียวกันมีค่าต่างกันจะถือว่าข้อมูลไม่ถูกต้อง']}
} as const;
type Value=keyof typeof text.en;
async function freePort(){return await new Promise<number>((resolve,reject)=>{const server=createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const address=server.address();if(!address||typeof address==='string'){server.close();reject(Error('No synthetic port'));return;}server.close(error=>error?reject(error):resolve(address.port));});});}
async function checkPort(port:number){await new Promise<void>((resolve,reject)=>{const server=createServer();server.once('error',reject);server.listen(port,'127.0.0.1',()=>server.close(error=>error?reject(error):resolve()));});}

test('synthetic browser shows localized aggregation choices and preserves their values',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT,executablePath=process.env.PM_TEST_CHROMIUM_EXECUTABLE;
 if(!prebuiltRoot||!executablePath)throw Error('A verified synthetic build and explicit browser are required');
 const port=await freePort(),h=await postgresBrowserHarness({kpiPeriods:true,prebuiltRoot,port}),launched:{browser?:Browser}={};
 t.after(async()=>{try{await launched.browser?.close();}finally{await h.close();await checkPort(port);}});
 launched.browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking','--disable-sync','--disable-component-update']});
 const external:string[]=[],errors:string[]=[],writes:string[]=[];
 for(const width of [320,1440])for(const variant of ['create','backfill'] as const)await t.test(`${variant} at ${width}px`,async()=>{
  const context=await launched.browser!.newContext({viewport:{width,height:width===320?800:960},serviceWorkers:'block'});
  try{
   await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
   await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();else{external.push(url.hostname);await route.abort('blockedbyclient');}});
   const page=await context.newPage();page.setDefaultNavigationTimeout(120000);
   page.on('pageerror',error=>errors.push(error.message));
   page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/')&&!['GET','HEAD'].includes(request.method()))writes.push(request.method()+' '+url.pathname);});
   const session=await page.goto(h.origin+'/__test/session/charlie?bare=1');assert.equal(session?.status(),200);
   await page.goto(h.origin+'/kpi/periods?teamId='+team+'&month=2026-11');
   await page.getByRole('button',{name:variant==='create'?'Create KPI period':'Backfill certified source',exact:true}).click();
   const form=page.locator(variant==='create'?'.kpi-period-create':'.kpi-period-backfill');
   if(variant==='create')await form.getByRole('button',{name:'Add Visible KPI',exact:true}).click();
   else await form.getByLabel('Source key',{exact:true}).fill('synthetic-keep-this');
   const expectedOrder:Value[]=variant==='create'?['RATIO_OF_SUMS','WEIGHTED_MEAN','SUM','LAST']:['SUM','RATIO_OF_SUMS','WEIGHTED_MEAN','LAST'];
   let select=form.getByRole('combobox',{name:'Aggregation',exact:true});
   await expect(select).toHaveValue('');
   const englishOptions=await select.locator('option').evaluateAll(nodes=>nodes.map(node=>({value:(node as HTMLOptionElement).value,label:node.textContent?.trim()})));
   assert.deepEqual(englishOptions.slice(1),expectedOrder.map(value=>({value,label:text.en[value][0]})));
   await select.focus();await expect(select).toBeFocused();await page.keyboard.press('End');await expect(select).toHaveValue('LAST');
   for(const value of expectedOrder){await select.selectOption(value);await expect(select).toHaveAccessibleDescription(text.en[value][1]);}
   await select.selectOption('RATIO_OF_SUMS');
   await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
   select=form.getByRole('combobox',{name:variant==='create'?'สูตรรวมผล':'สูตรรวมผลของ KPI',exact:true});
   await expect(select).toHaveValue('RATIO_OF_SUMS');await expect(select).toHaveAccessibleDescription(text.th.RATIO_OF_SUMS[1]);
   const thaiOptions=await select.locator('option').evaluateAll(nodes=>nodes.map(node=>({value:(node as HTMLOptionElement).value,label:node.textContent?.trim()})));
   assert.deepEqual(thaiOptions.slice(1),expectedOrder.map(value=>({value,label:text.th[value][0]})));
   if(variant==='backfill')await expect(form.getByLabel('รหัสแหล่งข้อมูล',{exact:true})).toHaveValue('synthetic-keep-this');
   for(const value of expectedOrder){await select.selectOption(value);await expect(select).toHaveAccessibleDescription(text.th[value][1]);}
   await select.selectOption('RATIO_OF_SUMS');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
   const accessibility=await new AxeBuilder({page}).include('.kpi-period-aggregation').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
   assert.deepEqual(accessibility.violations.filter(row=>row.impact==='serious'||row.impact==='critical').map(row=>row.id),[]);
   if(width===320&&variant==='create'&&process.env.PM_SYNTHETIC_SCREENSHOT_DIR){
    const directory=resolve(process.env.PM_SYNTHETIC_SCREENSHOT_DIR),expected=resolve('docs/evidence/workspace-history-20261113/kpi-aggregation-ux-20261116');
    if(directory!==expected||await readFile(join(directory,'OWNER.txt'),'utf8')!=='synthetic-aggregation-ux-20261116')throw Error('Unexpected screenshot destination');
    await select.scrollIntoViewIfNeeded();await page.screenshot({path:join(directory,'aggregation-create-th-320.png')});
   }
   await page.getByRole('button',{name:'English',exact:true}).click();
   select=form.getByRole('combobox',{name:'Aggregation',exact:true});
   await expect(select).toHaveValue('RATIO_OF_SUMS');await expect(select).toHaveAccessibleDescription(text.en.RATIO_OF_SUMS[1]);
  }finally{await context.close();}
 });
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log(JSON.stringify({phase:'synthetic-aggregation-ux',variants:['create','backfill'],widths:[320,1440],languages:['en','th'],valuesPreserved:true,unintendedWrites:writes.length,externalRequests:external.length,productionEvidence:false}));
});
