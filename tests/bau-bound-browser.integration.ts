import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,expect as baseExpect} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:20000});
const day=(offset=0)=>new Date(Date.now()+7*3600000+offset*86400000).toISOString().slice(0,10);

test('BAU browser recovers a lost committed response inside the open dialog',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT;
 const h=await postgresBrowserHarness({recurringBau:true,allowBauWrites:true,currentSource:!prebuiltRoot,prebuiltRoot,port:3106});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 t.after(async()=>{try{await browser.close();}finally{await h.close();}});
 const context=await browser.newContext({viewport:{width:1280,height:900}}),page=await context.newPage();
 page.setDefaultNavigationTimeout(300000);
 const external:string[]=[],pageErrors:Array<{message:string;stack:string}>=[],consoleErrors:string[]=[],posts:Array<{requestId:string}>=[],apiResponses:Array<{path:string;status:number}>=[];
 const captures:Promise<void>[]= [];let layoutBytes:unknown=null;
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.addInitScript(()=>window.addEventListener('error',event=>{
  console.error('SYNTHETIC_WINDOW_ERROR '+JSON.stringify({message:event.message,filename:event.filename,line:event.lineno,column:event.colno}));
 }));
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();
  else{external.push(url.hostname);await route.abort('blockedbyclient');}
 });
 page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/recurring-bau/commands')posts.push(request.postDataJSON());});
 page.on('pageerror',error=>pageErrors.push({message:error.message.slice(0,500),stack:(error.stack??'').slice(0,2000)}));
 page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text().slice(0,1000));});
 page.on('response',response=>{
  const url=new URL(response.url());if(url.origin===h.origin&&url.pathname.startsWith('/api/'))apiResponses.push({path:url.pathname,status:response.status()});
  if(url.origin===h.origin&&url.pathname==='/_next/static/chunks/app/layout.js')captures.push((async()=>{
   try{
    if(!h.runtimeRoot)throw Error('Synthetic runtime missing');
    const received=await response.body(),disk=await readFile(join(h.runtimeRoot,'.next','dev','static','chunks','app','layout.js'));
    let firstDifference=-1;for(let i=0;i<Math.min(received.length,disk.length);i++)if(received[i]!==disk[i]){firstDifference=i;break;}
    let validUtf8=true;try{new TextDecoder('utf-8',{fatal:true}).decode(received);}catch{validUtf8=false;}
    layoutBytes={received:received.length,disk:disk.length,receivedSha256:createHash('sha256').update(received).digest('hex'),
     diskSha256:createHash('sha256').update(disk).digest('hex'),firstDifference,validUtf8,encoding:response.headers()['content-encoding']??''};
   }catch(error){layoutBytes={error:error instanceof Error?error.name:'Error'};}
  })());
 });
 await page.goto(h.origin+'/__test/session/alice?bare=1');
 await page.goto(h.origin+'/tasks/recurring?schedule=bau-visible');
 const dialog=page.getByRole('dialog',{name:'Recurring schedule',exact:true});
 try{await dialog.getByRole('checkbox',{name:'Select occurrence '+day(-1)}).check();}
 catch(error){
  const view=await page.evaluate(()=>({body:document.body.innerText.slice(0,5000),dialogs:Array.from(document.querySelectorAll('dialog')).map(node=>({label:node.getAttribute('aria-label'),open:node.open}))}));
  await Promise.all(captures);
  console.error(JSON.stringify({phase:'synthetic-bau-browser-diagnostic',url:page.url(),view,apiResponses,pageErrors,consoleErrors,layoutBytes}));throw error;
 }
 let lostFinished!:()=>void;
 const lostResponse=new Promise<void>(resolve=>{lostFinished=resolve;});
 await page.route('**/api/recurring-bau/commands',async route=>{
  try{const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed');}
  finally{lostFinished();}
 });
 await dialog.getByRole('button',{name:'Create 1 Tasks',exact:true}).click();
 await lostResponse;
 const notice=dialog.getByRole('status',{name:'BAU pending request'});
 await expect(notice).toBeVisible();await expect.poll(()=>posts.length).toBe(1);
 const requestId=posts[0].requestId;assert.ok(requestId);await expect(notice).toContainText(requestId);
 await page.unroute('**/api/recurring-bau/commands');
 await page.reload();await expect(notice).toContainText(requestId);assert.equal(posts.length,1);
 await notice.getByRole('button',{name:'Check original result',exact:true}).click();
 await expect(notice).toContainText('Original request confirmed');
 const key='pm-bau-request:v1:'+encodeURIComponent('isolated-wr1-browser-fixture')+':alice';
 assert.equal(await page.evaluate(name=>localStorage.getItem(name),key),null);
 assert.equal(posts.length,1);assert.equal(h.metrics.browserMutations,1);assert.deepEqual(external,[]);
 const other=await context.newPage();await other.goto(h.origin+'/__test');
 const sideKey='pm-journal-sidecar:v2:'+encodeURIComponent(key);
 await other.evaluate(name=>localStorage.setItem(name,JSON.stringify({version:2,state:'shape-acknowledged',requestId:'old-unbound-001'})),sideKey);
 await expect(notice.getByRole('alert')).toBeVisible();
 assert.equal(posts.length,1);assert.deepEqual(pageErrors,[]);
});
