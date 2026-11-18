import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {chromium,expect as baseExpect,type Browser,type BrowserContext,type Page} from '@playwright/test';
import {commandHash} from '../src/domain/engine.ts';
import type {Envelope} from '../src/domain/model.ts';
import {recoveryKey} from '../src/lib/request-recovery.ts';
import {recoverySidecarKey} from '../src/lib/recovery-journal.ts';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:30000});
const workspace='isolated-wr1-browser-fixture';
async function freePort(){
 return new Promise<number>((resolve,reject)=>{
  const server=createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{
   const address=server.address();if(!address||typeof address==='string'){server.close();reject(Error('No synthetic port'));return;}
   server.close(error=>error?reject(error):resolve(address.port));
  });
 });
}
async function assertPortReleased(port:number){
 await new Promise<void>((resolve,reject)=>{const server=createServer();server.once('error',reject);server.listen(port,'127.0.0.1',()=>server.close(error=>error?reject(error):resolve()));});
}
async function bounded<T>(label:string,promise:Promise<T>,timeoutMs=30000):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic test deadline: '+label)),timeoutMs);})]);}
 finally{if(timer)clearTimeout(timer);}
}
const stage=(name:string)=>console.log(JSON.stringify({phase:'synthetic-replan-browser-stage',name}));

test('synthetic browser checks scoped Replan receipts through real HTTP and PostgreSQL without mutation',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT,browserPath=process.env.PM_TEST_CHROMIUM_EXECUTABLE;
 if(!prebuiltRoot||!browserPath)throw Error('A verified synthetic build and explicit browser are required');
 const port=await freePort(),h=await postgresBrowserHarness({syntheticReplanReceipt:true,prebuiltRoot,port});
 const launched:{browser?:Browser}={};
 t.after(async()=>{
  stage('browser-close-start');
  try{if(launched.browser)await bounded('browser close',launched.browser.close());stage('browser-close-done');}
  finally{stage('fixture-close-start');await bounded('fixture close',h.close());stage('fixture-close-done');await bounded('port release',assertPortReleased(port));stage('port-release-done');}
 });
 const {envelope,result}=await h.seedSyntheticReplan();
 const seeded=await h.replanLedger();
 assert.equal(seeded.receipts.filter(row=>row.actor_id==='charlie'&&row.request_id===envelope.requestId).length,1);
 assert.equal(seeded.documents.filter(row=>row.id===result.id).length,1);
 launched.browser=await chromium.launch({headless:true,executablePath:browserPath,args:['--disable-background-networking','--disable-sync','--disable-component-update']});
 const external:string[]=[],pageErrors:string[]=[],consoleErrors:string[]=[],posts:string[]=[];
 async function actor(id:string,pending:Envelope):Promise<{context:BrowserContext;page:Page;key:string;sideKey:string}>{
  const context=await launched.browser!.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'});
  await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
  await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();else{external.push(url.hostname);await route.abort('blockedbyclient');}});
  const page=await context.newPage();page.setDefaultNavigationTimeout(120000);
  page.on('pageerror',error=>pageErrors.push(error.message));
  page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text());});
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/')&&request.method()!=='GET')posts.push(request.method()+' '+url.pathname);});
  assert.equal((await page.goto(h.origin+'/__test/session/'+id+'?bare=1'))?.status(),200);
  const key=recoveryKey(workspace,id),sideKey=recoverySidecarKey(key);
  await page.evaluate(({key,sideKey,pending})=>{localStorage.setItem(key,JSON.stringify(pending));localStorage.setItem(sideKey,JSON.stringify({version:2,state:'pending',envelope:pending}));},{key,sideKey,pending});
  await page.goto(h.origin+'/');await expect(page.getByRole('button',{name:'Check request result',exact:true})).toBeVisible();
  return {context,page,key,sideKey};
 }
 async function journal(page:Page,key:string,sideKey:string){return page.evaluate(({key,sideKey})=>[localStorage.getItem(key),localStorage.getItem(sideKey)],{key,sideKey});}
 async function check(page:Page,status:number,message:string){
  const response=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/replan/receipt'&&response.request().method()==='POST');
  await page.getByRole('button',{name:'Check request result',exact:true}).click();const received=await response;assert.equal(received.status(),status);
  const body=await received.json();await expect(page.locator('.global-error[role="alert"]')).toContainText(message);return body;
 }

 stage('matching');const matching=await actor('charlie',envelope),original=await journal(matching.page,matching.key,matching.sideKey);
 assert.deepEqual(await check(matching.page,200,'A matching result was found. This request remains pending because earlier attempts have not been confirmed as finished.'),{
  status:'completed',workspaceId:workspace,actorId:'charlie',requestId:envelope.requestId,commandHash:commandHash(envelope.command),result});
 assert.deepEqual(await journal(matching.page,matching.key,matching.sideKey),original);assert.deepEqual(await h.replanLedger(),seeded);
 await matching.context.close();

 stage('missing');const missingEnvelope={...envelope,requestId:'synthetic-replan-missing'};
 const missing=await actor('charlie',missingEnvelope),missingJournal=await journal(missing.page,missing.key,missing.sideKey);
 assert.deepEqual(await check(missing.page,200,'No verified result is available; the request remains pending.'),{status:'pending'});
 assert.deepEqual(await journal(missing.page,missing.key,missing.sideKey),missingJournal);assert.deepEqual(await h.replanLedger(),seeded);
 await missing.context.close();

 stage('mismatch');if(envelope.command.type!=='CREATE_PROJECT_PLAN')throw Error('Unexpected synthetic command');
 const changed:Envelope={...envelope,command:{...envelope.command,title:'Different synthetic title'}};
 const mismatch=await actor('charlie',changed),mismatchJournal=await journal(mismatch.page,mismatch.key,mismatch.sideKey);
 const conflict=await check(mismatch.page,409,'Request ID already used for different data.');
 assert.equal(conflict.error.code,'IDEMPOTENCY_CONFLICT');assert.equal('result' in conflict,false);
 assert.deepEqual(await journal(mismatch.page,mismatch.key,mismatch.sideKey),mismatchJournal);assert.deepEqual(await h.replanLedger(),seeded);
 await mismatch.context.close();

 stage('other-actor');const other=await actor('alice',envelope),otherJournal=await journal(other.page,other.key,other.sideKey);
 assert.deepEqual(await check(other.page,200,'No verified result is available; the request remains pending.'),{status:'pending'});
 assert.deepEqual(await journal(other.page,other.key,other.sideKey),otherJournal);assert.deepEqual(await h.replanLedger(),seeded);
 await other.context.close();

 stage('denied');const denied=await actor('bob',envelope),deniedJournal=await journal(denied.page,denied.key,denied.sideKey);
 const deniedBody=await check(denied.page,403,'Project information is unavailable.');
 const deniedMissing=await actor('bob',missingEnvelope);
 assert.deepEqual(await check(deniedMissing.page,403,'Project information is unavailable.'),deniedBody);
 assert.deepEqual(await journal(denied.page,denied.key,denied.sideKey),deniedJournal);assert.deepEqual(await h.replanLedger(),seeded);
 await denied.context.close();await deniedMissing.context.close();

 stage('lost-response');const lost=await actor('charlie',envelope),lostJournal=await journal(lost.page,lost.key,lost.sideKey);
 let receivedOnServer=false;
 await lost.page.route('**/api/replan/receipt',async route=>{const response=await route.fetch({timeout:30000});receivedOnServer=response.status()===200&&(await response.json()).status==='completed';await route.abort('failed');});
 await lost.page.getByRole('button',{name:'Check request result',exact:true}).click();
 await expect(lost.page.locator('.global-error[role="alert"]')).toContainText('Failed to fetch');assert.equal(receivedOnServer,true);
 assert.deepEqual(await journal(lost.page,lost.key,lost.sideKey),lostJournal);
 await lost.page.unroute('**/api/replan/receipt');
 await check(lost.page,200,'A matching result was found. This request remains pending because earlier attempts have not been confirmed as finished.');
 assert.deepEqual(await journal(lost.page,lost.key,lost.sideKey),lostJournal);assert.deepEqual(await h.replanLedger(),seeded);
 await lost.context.close();

 stage('stale-actor-response');const stale=await actor('charlie',envelope),staleJournal=await journal(stale.page,stale.key,stale.sideKey);
 const aliceEnvelope={...envelope,requestId:'synthetic-alice-unrelated'},aliceKey=recoveryKey(workspace,'alice'),aliceSide=recoverySidecarKey(aliceKey);
 await stale.page.evaluate(({aliceKey,aliceSide,aliceEnvelope})=>{localStorage.setItem(aliceKey,JSON.stringify(aliceEnvelope));localStorage.setItem(aliceSide,JSON.stringify({version:2,state:'pending',envelope:aliceEnvelope}));},{aliceKey,aliceSide,aliceEnvelope});
 const aliceJournal=await journal(stale.page,aliceKey,aliceSide);
 let announce!:()=>void,rejectEntry!:(error:unknown)=>void,release!:()=>void,done!:()=>void,handlerError:unknown;
 const entered=new Promise<void>((resolve,reject)=>{announce=resolve;rejectEntry=reject;}),gate=new Promise<void>(resolve=>{release=resolve;}),finished=new Promise<void>(resolve=>{done=resolve;});
 void entered.catch(()=>{});
 await stale.page.route('**/api/replan/receipt',async route=>{try{stage('stale-route-fetch');const response=await route.fetch({timeout:30000});assert.equal(response.status(),200);assert.equal((await response.json()).status,'completed');announce();await gate;await route.fulfill({response});}catch(error){handlerError=error;rejectEntry(error);await route.abort('failed').catch(()=>{});}finally{done();}});
 try{
  await stale.page.getByRole('button',{name:'Check request result',exact:true}).click();await bounded('stale receipt entry',entered);
  assert.equal((await stale.context.request.get(h.origin+'/__test/session/alice?bare=1')).status(),200);
  await stale.page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(stale.page.locator('.request-id')).toHaveText(aliceEnvelope.requestId);
 }finally{release();}
 await bounded('stale receipt completion',finished);if(handlerError)throw handlerError;await expect(stale.page.getByRole('button',{name:'Check request result',exact:true})).toBeEnabled();
 await expect(stale.page.locator('.request-id')).toHaveText(aliceEnvelope.requestId);
 await expect(stale.page.getByText('A matching result was found. This request remains pending because earlier attempts have not been confirmed as finished.')).toHaveCount(0);
 assert.deepEqual(await journal(stale.page,stale.key,stale.sideKey),staleJournal);assert.deepEqual(await journal(stale.page,aliceKey,aliceSide),aliceJournal);
 assert.deepEqual(await h.replanLedger(),seeded);
 await stale.context.close();

 stage('revoked');await h.memberTeamActive('charlie',false);const revokedLedger=await h.replanLedger();
 const revoked=await actor('charlie',envelope),revokedJournal=await journal(revoked.page,revoked.key,revoked.sideKey);
 const revokedBody=await check(revoked.page,403,'Project information is unavailable.');
 const revokedMissing=await actor('charlie',missingEnvelope);
 assert.deepEqual(await check(revokedMissing.page,403,'Project information is unavailable.'),revokedBody);
 assert.deepEqual(await journal(revoked.page,revoked.key,revoked.sideKey),revokedJournal);assert.deepEqual(await h.replanLedger(),revokedLedger);
 await revoked.context.close();await revokedMissing.context.close();

 stage('archived');await h.memberTeamActive('charlie',true);await h.archiveSyntheticReplanProject();const archivedLedger=await h.replanLedger();
 const archived=await actor('charlie',envelope),archivedJournal=await journal(archived.page,archived.key,archived.sideKey);
 const archivedBody=await check(archived.page,200,'A matching result was found. This request remains pending because earlier attempts have not been confirmed as finished.');
 assert.deepEqual(archivedBody,{status:'completed',workspaceId:workspace,actorId:'charlie',requestId:envelope.requestId,commandHash:commandHash(envelope.command),result});
 assert.deepEqual(await journal(archived.page,archived.key,archived.sideKey),archivedJournal);assert.deepEqual(await h.replanLedger(),archivedLedger);
 await archived.context.close();

 assert.equal(h.metrics.browserMutations,0);assert.equal(h.metrics.replanReceiptReads,posts.length);
 assert.ok(posts.length>=10);assert.ok(posts.every(item=>item==='POST /api/replan/receipt'));
 assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
 const unexpectedConsole=consoleErrors.filter(message=>!/^Failed to load resource: (the server responded with a status of (403|409)|net::ERR_FAILED)/.test(message));
 assert.deepEqual(unexpectedConsole,[]);h.assertEnvironmentIsolated();
 console.log(JSON.stringify({phase:'synthetic-replan-browser-postgres',matching:true,missing:true,mismatch:true,otherActor:true,deniedAndRevoked:true,archived:true,lostResponse:true,staleActorResponse:true,receiptReads:posts.length,browserMutationPosts:0,unexpectedPageErrors:0,externalRequests:0,productionEvidence:false}));
});
