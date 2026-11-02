import {test,expect,type Page,type Locator} from '@playwright/test';

async function expectAuthenticatedWorkspace(page:Page){
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await expect(page.getByRole('heading',{level:1,name:/^(ภาพรวมการทำงาน|Workspace overview)$/})).toBeVisible();
}

test('KPI import preview opens in Thai before any import command',async({page})=>{
 test.setTimeout(90_000);
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expectAuthenticatedWorkspace(page);
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await page.goto('/kpi');
 await expect(page.getByRole('heading',{level:1,name:'KPI',exact:true})).toBeVisible();
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('html')).toHaveAttribute('lang','th');
 const writes:string[]=[];
 page.on('request',request=>{
  if(['POST','PUT','PATCH','DELETE'].includes(request.method())
   &&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(new URL(request.url()).pathname))writes.push(request.url());
 });
 await expect(frame.locator('input[type="file"]')).toBeEnabled();
 const chooserEvent=page.waitForEvent('filechooser');
 await frame.getByRole('button',{name:'นำเข้าไฟล์',exact:true}).click();
 await (await chooserEvent).setFiles({
  name:'thai-preview.csv',mimeType:'text/csv',
  buffer:Buffer.from('\uFEFFKPI Name,Owner,Team,Target,Actual,Unit\r\nUAT ข้อมูลจำลอง,PM,MASTER&ORDER ALLOCATION,100,0,%\r\n'),
 });
 const preview=frame.getByRole('dialog');
 await expect(preview).toHaveCount(1);
 await expect(preview).toBeVisible();
 await expect(preview).toHaveAttribute('aria-label','ตรวจสอบข้อมูลก่อนนำเข้า KPI');
 await expect(preview.getByRole('heading',{name:'ตรวจสอบข้อมูลก่อนนำเข้า KPI',exact:true})).toBeVisible();
 for(const label of ['แถวใน CSV','รหัส KPI','ข้อมูลจากไฟล์','ล้างค่าฟิลด์ที่เลือก']){
  await expect(preview.getByRole('columnheader',{name:label,exact:true})).toBeVisible();
 }
 await expect(preview.getByRole('cell',{name:'KPI ใหม่',exact:true})).toBeVisible();
 await expect(preview).toContainText('UAT ข้อมูลจำลอง');
 await expect(preview).toContainText('"actual":0');
 await expect(preview.getByRole('button',{name:'ตรวจสอบข้อมูล',exact:true})).toBeVisible();
 await preview.getByRole('button',{name:'ปิด',exact:true}).click();
 await expect(preview).not.toBeVisible();
 expect(writes).toEqual([]);
});

test('KPI import preview keeps selected fields and command values through live locale changes',async({page})=>{
 test.setTimeout(90_000);
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expectAuthenticatedWorkspace(page);
 const english=page.getByRole('button',{name:'English',exact:true});
 const thai=page.getByRole('button',{name:'ภาษาไทย',exact:true});
 await english.click();
 await page.goto('/kpi');
 await expect(page.getByRole('heading',{level:1,name:'KPI',exact:true})).toBeVisible();
 // CSV identity is synthetic; the Validate request is intercepted below.
 const recordId='900001';
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('html')).toHaveAttribute('lang','en');
 await expect(frame.locator('input[type="file"]')).toBeEnabled();
 const writes:string[]=[],envelopes:unknown[]=[];
 page.on('request',request=>{
  const pathname=new URL(request.url()).pathname;
  if(['POST','PUT','PATCH','DELETE'].includes(request.method())
   &&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(pathname))writes.push(pathname);
 });
 await page.route('**/api/kpi/commands',async route=>{
  if(route.request().method()!=='POST'){await route.continue();return;}
  const envelope=route.request().postDataJSON() as {requestId:string;command:{rows:unknown[]}};envelopes.push(envelope);
  const sessionResponse=await page.request.get('/api/kpi/session');expect(sessionResponse.ok()).toBe(true);
  const session=await sessionResponse.json() as {actor:{id:string}};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
   id:envelope.requestId,actorId:session.actor.id,createdAt:'2026-10-29T00:00:00Z',
   rows:envelope.command.rows.map((_row,index)=>({line:index+2,status:'invalid',reason:'Synthetic preview'})),
  })});
 });
 const chooserEvent=page.waitForEvent('filechooser');
 await frame.getByRole('button',{name:'Import File',exact:true}).click();
 await (await chooserEvent).setFiles({
  name:'locale-preview.csv',mimeType:'text/csv',
  buffer:Buffer.from(`\uFEFFKPI ID,KPI Name,Actual,Remark\r\n${recordId},"Close ภาษาไทย\nบรรทัดสอง",0,\r\n`),
 });
 const preview=frame.getByRole('dialog');
 await expect(preview).toHaveCount(1);
 await expect(preview).toHaveAttribute('aria-label','Preview KPI import');
 const remark=preview.getByRole('checkbox',{name:'Remark',exact:true});
 await remark.check();
 await expect(remark).toBeChecked();
 await expect(preview).toContainText('Close ภาษาไทย\\nบรรทัดสอง');
 await expect(preview).toContainText('"actual":0');

 await thai.click();
 await expect(preview).toHaveAttribute('aria-label','ตรวจสอบข้อมูลก่อนนำเข้า KPI');
 await expect(thai).toBeFocused();
 await expect(preview.getByRole('heading',{name:'ตรวจสอบข้อมูลก่อนนำเข้า KPI',exact:true})).toBeVisible();
 await expect(preview.getByRole('checkbox',{name:'หมายเหตุ',exact:true})).toBeChecked();
 await expect(preview.getByRole('button',{name:'ตรวจสอบข้อมูล',exact:true})).toBeVisible();
 await expect(preview.getByRole('button',{name:'ปิด',exact:true})).toBeVisible();
 await expect(preview).toContainText('Close ภาษาไทย\\nบรรทัดสอง');
 await expect(preview).toContainText('"actual":0');

 await english.click();
 await expect(preview).toHaveAttribute('aria-label','Preview KPI import');
 await expect(english).toBeFocused();
 await expect(preview).toHaveCount(1);
 await expect(remark).toBeChecked();
 await expect(preview.getByRole('button',{name:'Close',exact:true})).toBeVisible();
 await expect(preview).toContainText('Close ภาษาไทย\\nบรรทัดสอง');
 await expect(preview).toContainText('"actual":0');
 expect(writes).toEqual([]);
 expect(envelopes).toEqual([]);

 await preview.getByRole('button',{name:'Validate preview',exact:true}).click();
 await expect.poll(()=>envelopes.length).toBe(1);
 expect(envelopes[0]).toEqual({
  requestId:expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  command:{type:'previewImport',rows:[{
   id:recordId,fields:{name:'Close ภาษาไทย\nบรรทัดสอง',actual:0},clear:['remark'],
  }]},
 });
 await expect(frame.getByRole('dialog',{name:'Import results & preview',exact:true})).toBeVisible();
 expect(writes).toEqual(['/api/kpi/commands']);
});

const previewLabels={
 en:{language:'English',import:'Import File',title:'Preview KPI import',region:'KPI import preview table',close:'Close',validate:'Validate preview',remark:'Remark',dismiss:'Dismiss error message'},
 th:{language:'ภาษาไทย',import:'นำเข้าไฟล์',title:'ตรวจสอบข้อมูลก่อนนำเข้า KPI',region:'ตารางข้อมูลก่อนนำเข้า KPI',close:'ปิด',validate:'ตรวจสอบข้อมูล',remark:'หมายเหตุ',dismiss:'ปิดข้อความแจ้งข้อผิดพลาด'},
} as const;

async function openGeometryPreview(page:Page,language:'en'|'th',viewport:{width:number;height:number},pendingError?:string){
 const labels=previewLabels[language],browserErrors:string[]=[];
 let authenticated=false;
 page.on('pageerror',error=>browserErrors.push(error.message));
 page.on('console',message=>{if(authenticated&&message.type()==='error')browserErrors.push(message.text());});
 await page.setViewportSize(viewport);
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expectAuthenticatedWorkspace(page);
 authenticated=true;
 await page.getByRole('button',{name:labels.language,exact:true}).click();
 await page.goto('/kpi');
 await expect(page.getByRole('heading',{level:1,name:'KPI',exact:true})).toBeVisible();
 const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('html')).toHaveAttribute('lang',language);
 await expect(frame.locator('input[type="file"]')).toBeEnabled();
 const writes:string[]=[];
 page.on('request',request=>{
  const pathname=new URL(request.url()).pathname;
  if(['POST','PUT','PATCH','DELETE'].includes(request.method())
   &&['/api/commands','/api/kpi/commands','/api/kpi/records','/api/kpi/delete'].includes(pathname))writes.push(pathname);
 });
 await page.route('**/api/kpi/commands',async route=>{
  if(route.request().method()!=='POST'){await route.continue();return;}
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
   id:'ux01-geometry-fixture',createdAt:'2026-10-29T00:00:00Z',rows:[],
  })});
 });
 const chooseFile=async(error?:string)=>{
  const chooserEvent=page.waitForEvent('filechooser');
  await frame.getByRole('button',{name:labels.import,exact:true}).click();
  const chooser=await chooserEvent;
  if(error){
   // Exercise the existing host-to-iframe error transport before the preview opens.
   await page.evaluate(message=>{
    const iframe=document.querySelector<HTMLIFrameElement>('iframe[title="Smart KPI"]');
    iframe!.contentWindow!.postMessage({type:'pm-kpi-file-error',error:message},location.origin);
   },error);
   await expect(page.getByTestId('kpi-error-status')).toHaveAttribute('data-state','open');
  }
  await chooser.setFiles({
   name:'mobile-preview.csv',mimeType:'text/csv',
   buffer:Buffer.from('\uFEFFKPI ID,KPI Name,Actual,Remark\r\n900001,Close ข้อมูลจำลอง,0,\r\n'),
  });
 };
 await chooseFile(pendingError);
 const preview=frame.getByRole('dialog',{name:labels.title,exact:true});
 await expect(preview).toBeVisible();
 return {frame,preview,labels,writes,browserErrors,chooseFile};
}

async function expectReachableAction(action:Locator,viewport:{width:number;height:number}){
 await action.scrollIntoViewIfNeeded();
 await action.focus();
 await expect(action).toBeFocused();
 const box=await action.boundingBox();
 expect(box,'Action must have a rendered position').not.toBeNull();
 expect(box!.x).toBeGreaterThanOrEqual(0);
 expect(box!.y).toBeGreaterThanOrEqual(0);
 expect(box!.x+box!.width).toBeLessThanOrEqual(viewport.width);
 expect(box!.y+box!.height).toBeLessThanOrEqual(viewport.height);
 await action.click({trial:true});
}

const previewViewports=[
 {name:'desktop',width:1440,height:960},
 {name:'narrow-mobile',width:320,height:740},
 {name:'mobile',width:390,height:844},
 {name:'landscape',width:667,height:375},
] as const;
for(const viewport of previewViewports)for(const language of ['en','th'] as const)test(`KPI import preview keeps headings readable and actions reachable ${viewport.name} ${language} ${viewport.width}px`,async({page},testInfo)=>{
 test.setTimeout(90_000);
 const {frame,preview,labels,writes,browserErrors,chooseFile}=await openGeometryPreview(page,language,viewport);
 await expect(preview.getByRole('button',{name:labels.close,exact:true})).toBeFocused();
 const headingWords=language==='en'?[['Fields supplied','supplied'],['Clear optional fields','optional']]:[['ข้อมูลจากไฟล์','ข้อมูลจากไฟล์'],['ล้างค่าฟิลด์ที่เลือก','ล้างค่าฟิลด์ที่เลือก']];
 for(const [heading,word] of headingWords){
  const lineCount=await preview.getByRole('columnheader',{name:heading,exact:true}).evaluate((element,token)=>{
   const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
   for(let node=walker.nextNode();node;node=walker.nextNode()){
    const index=(node.textContent??'').indexOf(token);
    if(index<0)continue;
    const range=document.createRange();range.setStart(node,index);range.setEnd(node,index+token.length);
    return new Set(Array.from(range.getClientRects()).filter(rect=>rect.width>0&&rect.height>0).map(rect=>Math.round(rect.top))).size;
   }
   throw new Error('Expected visible heading word was not found: '+token);
  },word);
  expect(lineCount,`Heading word "${word}" must remain readable on one line, not fragment inside a word.`).toBe(1);
 }
 const tableRegion=preview.getByRole('region',{name:labels.region,exact:true});
 await expect(tableRegion).toBeVisible();
 await page.screenshot({path:testInfo.outputPath(`kpi-import-preview-${language}-${viewport.width}.png`),fullPage:false});
 await tableRegion.focus();
 await expect(tableRegion).toBeFocused();
 if(viewport.width<680){
  expect(await tableRegion.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  await tableRegion.press('ArrowRight');
  await expect.poll(()=>tableRegion.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
 }
 for(const name of [labels.validate,labels.close])await expectReachableAction(preview.getByRole('button',{name,exact:true}),viewport);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await frame.locator('html').evaluate(element=>element.scrollWidth<=window.innerWidth)).toBe(true);
 await preview.getByRole('button',{name:labels.close,exact:true}).press('Enter');
 await expect(preview).not.toBeVisible();
 if(viewport.name==='mobile'&&language==='th'){
  await chooseFile();
  await expect(preview).toBeVisible();
  await expect(preview.getByRole('button',{name:labels.close,exact:true})).toBeFocused();
  await expect(preview).toContainText('900001');
  await expect(preview).toContainText('"actual":0');
  await expect(preview.getByRole('checkbox',{name:labels.remark,exact:true})).not.toBeChecked();
  await page.keyboard.press('Tab');
  await expect(preview.getByRole('button',{name:labels.validate,exact:true})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(preview.getByRole('button',{name:labels.close,exact:true})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(preview).not.toBeVisible();
 }
 expect(writes).toEqual([]);
 expect(browserErrors).toEqual([]);
});

test('KPI import preview keeps actions and a pending long error reachable in short Thai landscape',async({page},testInfo)=>{
 test.setTimeout(90_000);
 const viewport={width:667,height:375},message='ERR '+('x'.repeat(2044));
 const {preview,labels,writes,browserErrors}=await openGeometryPreview(page,'th',viewport,message);
 const host=page.getByTestId('kpi-error-status');
 await expect(preview.getByRole('status')).toHaveText(message);
 const remark=preview.getByRole('checkbox',{name:labels.remark,exact:true});
 await remark.check();
 for(const name of [labels.validate,labels.close])await expectReachableAction(preview.getByRole('button',{name,exact:true}),viewport);
 const dismiss=preview.getByRole('button',{name:labels.dismiss,exact:true});
 let reached=false;
 for(let step=0;step<24;step++){
  await page.keyboard.press('Tab');
  if(await dismiss.evaluate(element=>element===document.activeElement)){reached=true;break;}
 }
 expect(reached,'Pending-error dismissal must be keyboard reachable inside the native preview dialog.').toBe(true);
 await expectReachableAction(dismiss,viewport);
 await page.screenshot({path:testInfo.outputPath('kpi-import-preview-th-667-pending-error.png'),fullPage:false});
 await page.keyboard.press('Enter');
 await expect(host).toHaveAttribute('data-state','closed');
 await expect(dismiss).toHaveCount(0);
 await expect(preview).toBeVisible();
 await expect(remark).toBeChecked();
 await expect(preview).toContainText('"actual":0');
 await expectReachableAction(preview.getByRole('button',{name:labels.close,exact:true}),viewport);
 await page.keyboard.press('Enter');
 await expect(preview).not.toBeVisible();
 expect(writes).toEqual([]);
 expect(browserErrors).toEqual([]);
});
