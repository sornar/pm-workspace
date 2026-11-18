import assert from 'node:assert/strict';
import {join} from 'node:path';
import test from 'node:test';
import {chromium,expect as baseExpect,type Browser,type Request,type Response} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const actionTimeout=20_000;
const expect=baseExpect.configure({timeout:actionTimeout});
const commandPath='/api/recurring-bau/commands';
const outcomePath='/api/recurring-bau/outcome/check';
const journalKey='pm-bau-request:v1:isolated-wr1-browser-fixture:alice';
const sidecarKey='pm-journal-sidecar:v2:'+encodeURIComponent(journalKey);
const startTime=Date.parse('2026-11-18T05:00:00.000Z');
const expiredTime=startTime+10*60_000+1_000;
const schedulePath='/tasks/recurring?schedule=bau-visible';
const prebuiltRoot=process.env.PM_BAU_EXPIRY_PREBUILT_ROOT;
const legacyBaseline=process.env.PM_BAU_EXPIRY_LEGACY_BASELINE==='1';
const labels={
 en:{dialog:'Recurring schedule',occurrence:'Select occurrence 2026-11-17',confirm:'Create 1 Tasks',
  notice:'BAU pending request',retry:'Check then retry original request',lookup:'Check original result',
  unfinished:'No confirmed receipt yet',expiry:'The saved preview has expired. Use Check original result to see whether the request was recorded.'},
 th:{dialog:'ตารางงานประจำ',occurrence:'เลือกรอบ 2026-11-17',confirm:'สร้าง 1 Tasks',
  notice:'คำขอ BAU ที่ค้างอยู่',retry:'ตรวจแล้วส่งคำขอเดิมซ้ำ',lookup:'ตรวจผลคำขอเดิม',
  unfinished:'ยังไม่พบผลที่ยืนยันได้',expiry:'ตัวอย่างในคำขอเดิมหมดอายุแล้ว ใช้ปุ่มตรวจผลคำขอเดิมเพื่อดูว่าระบบบันทึกผลไว้หรือยัง'},
};

test('BAU keeps the original request after a retried preview expires',{timeout:300_000},async t=>{
 t.mock.timers.enable({apis:['Date'],now:startTime});
 const h=await postgresBrowserHarness({recurringBau:true,allowBauWrites:true,port:3111,prebuiltRoot});
 let browser:Browser|undefined;
 try{
  browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
  const locales:('en'|'th')[]=legacyBaseline?['en']:['en','th'];
  for(const locale of locales){
   t.mock.timers.setTime(startTime);
   await verifyExpiredPreview(h,browser,locale,()=>t.mock.timers.setTime(expiredTime));
  }
 }finally{
  try{await browser?.close();}finally{t.mock.timers.reset();await h.close();}
 }
});

async function verifyExpiredPreview(h:Awaited<ReturnType<typeof postgresBrowserHarness>>,browser:Browser,locale:'en'|'th',expirePreview:()=>void){
 const copy=labels[locale];
 const desktop={width:1440,height:960},mobile={width:390,height:844};
 const viewport=locale==='th'?mobile:desktop;
 const context=await browser.newContext({viewport,serviceWorkers:'block'});
 context.setDefaultTimeout(actionTimeout);
 try{
  const external:string[]=[];
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();
   else{external.push(url.origin);await route.abort('blockedbyclient');}
  });
  await context.routeWebSocket('**/*',socket=>{external.push('WebSocket');socket.close();});
  await context.addInitScript(language=>localStorage.setItem('pm-language',language),locale);
  const page=await context.newPage();
  await page.clock.setFixedTime(startTime);
  page.on('dialog',prompt=>prompt.type()==='beforeunload'?void prompt.accept():void prompt.dismiss());
  const requests:Array<{path:string;body:string|null}>=[];
  const pageErrors:string[]=[];
  const unexpectedConsole:string[]=[];
  const isPost=(request:Request,path:string)=>request.method()==='POST'&&request.url()===h.origin+path;
  const responseTo=(response:Response,path:string)=>isPost(response.request(),path);
  page.on('request',request=>{
   for(const path of [commandPath,outcomePath]){
    if(isPost(request,path))requests.push({path,body:request.postData()});
   }
  });
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('console',message=>{
   if(message.type()==='error'&&!(
    message.location().url===h.origin+commandPath&&/ERR_CONNECTION_RESET|409.*Conflict/i.test(message.text())
   ))unexpectedConsole.push(message.text());
  });
  const readJournal=()=>page.evaluate(({primary,sidecar})=>({
   primary:localStorage.getItem(primary),sidecar:localStorage.getItem(sidecar),
  }),{primary:journalKey,sidecar:sidecarKey});

  await page.goto(h.origin+'/__test/session/alice?bare=1');
  const scheduleUrl=h.origin+schedulePath;
  await page.goto(scheduleUrl);
  await expect(page).toHaveURL(scheduleUrl);
  await expect(page).toHaveTitle('PM Workspace | Supply Chain Development');
  const dialog=page.getByRole('dialog',{name:copy.dialog,exact:true});
  await expect(dialog.getByRole('heading',{name:'Synthetic team routine'})).toBeVisible();
  const occurrence=dialog.getByRole('checkbox',{name:copy.occurrence,exact:true});
  const confirm=dialog.getByRole('button',{name:copy.confirm,exact:true});
  await occurrence.check();
  await expect(confirm).toBeEnabled();
  const before=await h.bauWriteEvidence();
  const mutations=h.metrics.browserMutations;

  // The owner sees a lost response, while the fixture can verify this first
  // attempt never reached the server. The real retry must use its old token.
  await page.route(h.origin+commandPath,route=>route.abort('connectionreset'),{times:1});
  await confirm.click();
  const notice=dialog.getByRole('status',{name:copy.notice,exact:true});
  await expect(dialog.getByRole('alert').filter({hasText:'BAU write outcome is unknown'})).toBeVisible();
  await expect(notice).toBeVisible();
  const initial=requests[0];
  assert.equal(requests.length,1);
  assert.equal(initial.path,commandPath);
  assert.ok(initial.body);
  const envelope=JSON.parse(initial.body);
  assert.ok(envelope.requestId);
  assert.equal(envelope.command.type,'CONFIRM_BAU_OCCURRENCES');
  assert.equal(h.metrics.browserMutations,mutations);
  const journal=await readJournal();
  assert.ok(journal.primary&&journal.sidecar);
  assert.deepEqual(JSON.parse(journal.primary),envelope);
  await expect(notice).toContainText(envelope.requestId);

  expirePreview();
  await page.clock.setFixedTime(expiredTime);
  const retry=notice.getByRole('button',{name:copy.retry,exact:true});
  await retry.focus();
  const [expired]=await Promise.all([
   page.waitForResponse(response=>responseTo(response,commandPath)),
   page.keyboard.press('Enter'),
  ]);
  assert.equal(expired.status(),409);
  assert.equal((await expired.json()).error.code,'TOKEN_EXPIRED');
  const expiryAlert=notice.getByRole('alert');
  await expect(expiryAlert).toHaveText(legacyBaseline?'Refresh the BAU preview.':copy.expiry);
  assert.deepEqual(requests.map(row=>row.path),[commandPath,outcomePath,commandPath]);
  assert.deepEqual(requests.map(row=>JSON.parse(row.body??'')),[envelope,envelope,envelope]);
  assert.deepEqual(await readJournal(),journal);
  await expect(confirm).toBeDisabled();
  await expect(notice.getByRole('button',{name:copy.lookup,exact:true})).toBeEnabled();
  const artifactDir=process.env.PM_BAU_ACCEPTANCE_ARTIFACT_DIR;
  if(artifactDir){
   const filename=legacyBaseline?'bau-expired-desktop.png':`bau-expired-${locale}.png`;
   await expiryAlert.scrollIntoViewIfNeeded();
   await page.screenshot({path:join(artifactDir,filename)});
  }

  await page.setViewportSize(mobile);
  await page.reload();
  await expect(page).toHaveURL(scheduleUrl);
  await expect(notice).toContainText(envelope.requestId);
  await occurrence.check();
  await expect(confirm).toBeDisabled();
  const [lookup]=await Promise.all([
   page.waitForResponse(response=>responseTo(response,outcomePath)),
   notice.getByRole('button',{name:copy.lookup,exact:true}).click(),
  ]);
  assert.equal(lookup.status(),200);
  assert.equal((await lookup.json()).status,'unfinished');
  await expect(notice).toContainText(copy.unfinished);
  assert.deepEqual(JSON.parse(requests[3].body??''),envelope);
  assert.deepEqual(requests.map(row=>row.path),[commandPath,outcomePath,commandPath,outcomePath]);
  assert.deepEqual(await readJournal(),journal);
  assert.equal(h.metrics.browserMutations,mutations+1);
  assert.deepEqual(await h.bauWriteEvidence(),before);
  assert.deepEqual(external,[]);
  assert.deepEqual(pageErrors,[]);
  assert.deepEqual(unexpectedConsole,[]);
  await expect(page.locator('nextjs-portal')).toHaveCount(0);
  if(artifactDir)await page.screenshot({path:join(artifactDir,legacyBaseline?'bau-expired-mobile.png':`bau-result-${locale}.png`)});
  console.log(JSON.stringify({scenario:'BAU-01 expired preview',browserCommandAttempts:2,apiCommandAttempts:1,
   realExpiryStatus:409,receiptState:'unfinished',sameEnvelope:true,journalPreserved:true,
   verifiedUnchangedTables:Object.keys(before).length,viewports:locale==='th'?['390x844']:['1440x960','390x844'],locale,releaseEvidence:false}));
 }finally{await context.close();}
}
