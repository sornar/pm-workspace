import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,expect as baseExpect} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:20000});
test('Period browser retains a lost response and quarantines a legacy marker',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT;
 const h=await postgresBrowserHarness({kpiPeriods:true,allowKpiPeriodWrites:true,currentSource:!prebuiltRoot,prebuiltRoot});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 t.after(async()=>{try{await browser.close();}finally{await h.close();}});
 const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage();
 page.setDefaultNavigationTimeout(300000);
 const external:string[]=[],pageErrors:Array<{message:string;stack:string}>=[],consoleErrors:string[]=[],posts:Array<{requestId:string}>=[],apiResponses:Array<{path:string;status:number}>=[];
 const captures:Promise<void>[]=[],parseCaptures:Promise<void>[]=[];
 const parseFailures:Array<{url:string;line?:number;column?:number;codeUnits?:number;utf16Sha256?:string;error?:string;matches?:number[]}>=[];
 let layoutBytes:unknown=null,layoutBody:Buffer|null=null;
 const cdp=await context.newCDPSession(page);await cdp.send('Debugger.enable');
 cdp.on('Debugger.scriptFailedToParse',event=>{
  parseCaptures.push((async()=>{
   try{
    const source=(await cdp.send('Debugger.getScriptSource',{scriptId:event.scriptId})).scriptSource;
    parseFailures.push({url:event.url,line:event.startLine,column:event.startColumn,codeUnits:source.length,
     utf16Sha256:createHash('sha256').update(Buffer.from(source,'utf16le')).digest('hex')});
   }catch(error){parseFailures.push({url:event.url,error:error instanceof Error?error.name:'Error'});}
  })());
 });
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.addInitScript(()=>window.addEventListener('error',event=>{
  console.error('SYNTHETIC_WINDOW_ERROR '+JSON.stringify({message:event.message,filename:event.filename,line:event.lineno,column:event.colno}));
 }));
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();
  else{external.push(url.hostname);await route.abort('blockedbyclient');}
 });
 page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/kpi-periods/commands')posts.push(request.postDataJSON());});
 page.on('pageerror',error=>pageErrors.push({message:error.message.slice(0,500),stack:(error.stack??'').slice(0,2000)}));
 page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text().slice(0,1000));});
 page.on('response',response=>{
  const url=new URL(response.url());if(url.origin===h.origin&&url.pathname.startsWith('/api/'))apiResponses.push({path:url.pathname,status:response.status()});
  if(url.origin===h.origin&&url.pathname==='/_next/static/chunks/app/layout.js')captures.push((async()=>{
   try{
    if(!h.runtimeRoot)throw Error('Synthetic runtime missing');
    const received=await response.body(),disk=await readFile(join(h.runtimeRoot,'.next','dev','static','chunks','app','layout.js'));layoutBody=received;
    let firstDifference=-1;for(let i=0;i<Math.min(received.length,disk.length);i++)if(received[i]!==disk[i]){firstDifference=i;break;}
    let validUtf8=true;try{new TextDecoder('utf-8',{fatal:true}).decode(received);}catch{validUtf8=false;}
    layoutBytes={received:received.length,disk:disk.length,receivedSha256:createHash('sha256').update(received).digest('hex'),
     diskSha256:createHash('sha256').update(disk).digest('hex'),firstDifference,validUtf8,encoding:response.headers()['content-encoding']??''};
   }catch(error){layoutBytes={error:error instanceof Error?error.name:'Error'};}
  })());
 });
 const diagnose=async(phase:string)=>{
  const view=await page.evaluate(()=>({body:document.body.innerText.slice(0,5000),dialogs:Array.from(document.querySelectorAll('dialog')).map(node=>({label:node.getAttribute('aria-label'),open:node.open}))}));
  await Promise.all(captures);await Promise.all(parseCaptures);
  const evalHashes:Array<{outerLine:number;utf16Sha256:string}>=[];
  if(layoutBody){
   const lines=(layoutBody as Buffer).toString('utf8').split('\n');
   for(let lineNo=0;lineNo<lines.length;lineNo++){
    const line=lines[lineNo];if(!line.startsWith('eval(__webpack_require__.ts("'))continue;
    const start=line.indexOf('"');let escaped=false,end=-1;
    for(let i=start+1;i<line.length;i++){const char=line[i];if(escaped){escaped=false;continue;}if(char==='\\'){escaped=true;continue;}if(char==='"'){end=i;break;}}
    if(end<0)continue;
    try{const code=JSON.parse(line.slice(start,end+1)) as string;evalHashes.push({outerLine:lineNo+1,utf16Sha256:createHash('sha256').update(Buffer.from(code,'utf16le')).digest('hex')});}catch{/* A malformed literal cannot be compared. */}
   }
  }
  for(const failure of parseFailures)failure.matches=evalHashes.filter(row=>row.utf16Sha256===failure.utf16Sha256).map(row=>row.outerLine);
  console.error(JSON.stringify({phase,url:page.url(),view,apiResponses,pageErrors,consoleErrors,layoutBytes,parseFailures,evalsCompared:evalHashes.length}));
 };
 await page.goto(h.origin+'/__test/session/alice?bare=1');
 await page.goto(h.origin+'/kpi/periods?month=2026-10&period=period-open');
 const dialog=page.getByRole('dialog',{name:'KPI period 2026-10'});
 try{await dialog.getByRole('button',{name:'Input editor',exact:true}).click();}
 catch(error){
  await diagnose('synthetic-period-browser-diagnostic');
  throw error;
 }
 const submit=dialog.getByRole('button',{name:'Submit for review',exact:true});await expect(submit).toBeEnabled();
 let lostFinished!:()=>void;
 const lostResponse=new Promise<void>(resolve=>{lostFinished=resolve;});
 await page.route('**/api/kpi-periods/commands',async route=>{
  try{const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed');}
  finally{lostFinished();}
 });
 await submit.click();
 await lostResponse;
 const notice=dialog.getByRole('status',{name:'KPI pending request'});await expect(notice).toBeVisible();
 await expect.poll(()=>posts.length).toBe(1);const requestId=posts[0].requestId;assert.ok(requestId);
 await expect(notice).toContainText(requestId);await page.unroute('**/api/kpi-periods/commands');
 await page.reload();await expect(notice).toContainText(requestId);assert.equal(posts.length,1);
 await notice.getByRole('button',{name:'Check original result'}).click();
 await expect(notice).toContainText('Original request confirmed');
 const key='pm-period-request:v1:isolated-wr1-browser-fixture:alice';
 assert.equal(await page.evaluate(name=>localStorage.getItem(name),key),null);assert.equal(posts.length,1);
 await page.reload();await expect(page.getByRole('dialog',{name:'KPI period 2026-10'})).toContainText('In review');

 const managerKey='pm-period-request:v1:isolated-wr1-browser-fixture:pm';
 const marker='pm-journal-sidecar:v2:'+encodeURIComponent(managerKey);
 await page.evaluate(({marker})=>localStorage.setItem(marker,JSON.stringify({version:2,state:'shape-acknowledged',requestId:'old-unbound-001'})),{marker});
 await page.goto(h.origin+'/__test/session/pm?bare=1');
 await page.goto(h.origin+'/kpi/periods?month=2026-10&period=period-open');
 const manager=page.getByRole('dialog',{name:'KPI period 2026-10'});
 try{await expect(manager.getByRole('status',{name:'KPI pending request'}).getByRole('alert')).toBeVisible();}
 catch(error){await diagnose('synthetic-period-marker-diagnostic');throw error;}
 await manager.getByRole('button',{name:'Input editor',exact:true}).click();
 const review=manager.getByRole('button',{name:'Accept measurement',exact:true});await expect(review).toBeEnabled();
 await review.click();await expect(manager).toContainText(/legacy marker|journal|unresolved/i);
 assert.equal(posts.length,1);assert.equal(h.metrics.browserMutations,1);assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
});
