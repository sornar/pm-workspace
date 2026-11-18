import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect as baseExpect} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:30000});

test('An authorized stale Task response cannot reopen the draft after a newer revoked read',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT;
 const h=await postgresBrowserHarness({allowTaskWrites:true,currentSource:!prebuiltRoot,prebuiltRoot,port:3108});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 let releaseStale=()=>{};
 t.after(async()=>{releaseStale();try{await browser.close();}finally{await h.close();}});
 const ownerContext=await browser.newContext({viewport:{width:1440,height:960}}),adminContext=await browser.newContext();
 const external:string[]=[],pageErrors:string[]=[];
 for(const context of [ownerContext,adminContext]){
  await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();
   else{external.push(url.hostname);await route.abort('blockedbyclient');}
  });
 }
 const admin=await adminContext.newPage(),page=await ownerContext.newPage();
 page.setDefaultNavigationTimeout(300000);admin.setDefaultNavigationTimeout(300000);
 page.on('pageerror',error=>pageErrors.push(error.message));
 await admin.goto(h.origin+'/__test/session/pm?bare=1');
 await page.goto(h.origin+'/__test/session/alice?bare=1');
 await page.goto(h.origin+'/tasks?task=blocked');await page.bringToFront();
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer).toBeVisible();
 const note='Synthetic stale-read Task draft 20261114',input=drawer.locator('.note-form textarea');
 await input.fill(note);
 const setTeam=async(active:boolean,version:number,requestId:string)=>admin.evaluate(async value=>{
  const state=await fetch('/api/data');if(!state.ok)throw Error('Synthetic admin session unavailable');
  const data=await state.json();
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},
   body:JSON.stringify({requestId:value.requestId,command:{type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:value.active,expectedVersion:value.version}})});
  return {status:response.status,body:await response.json()};
 },{active,version,requestId});

 let firstStatus:number|null=null,secondStatus:number|null=null,firstIdentity=false,secondCode='',firstReleased=false,firstDelivery='';
 const gate=new Promise<void>(resolve=>{releaseStale=resolve;});let first=true;
 await page.route('**/api/task-detail?*',async route=>{
  if(new URL(route.request().url()).searchParams.get('taskId')!=='blocked'){await route.continue();return;}
  const upstream=await route.fetch();
  if(first){
   first=false;const body=await upstream.json();firstIdentity=body.task?.id==='blocked'&&body.task?.title==='Blocked task';firstStatus=upstream.status();await gate;
   try{await route.fulfill({response:upstream});firstDelivery='fulfill-resolved';}catch{firstDelivery='fulfill-rejected';}
   firstReleased=true;return;
  }
  const body=await upstream.json();secondCode=body.error?.code??'';secondStatus=upstream.status();await route.fulfill({response:upstream}).catch(()=>{});
 });
 // Simulate the documented online/focus revalidation after one minute without
 // changing the server clock or calling application internals directly.
 await page.evaluate(()=>{const now=Date.now;Date.now=()=>now()+61000;window.dispatchEvent(new Event('online'));});
 await expect.poll(()=>firstStatus).toBe(200);assert.equal(firstIdentity,true);await expect(drawer).toHaveCount(0);
 const revoked=await setTeam(false,1,'synthetic-stale-revoke-001');
 assert.equal(revoked.status,200);assert.deepEqual(revoked.body,{result:{id:'tm-alice',version:2}});
 const revokedState=await h.taskWriteEvidence('blocked','alice','synthetic-no-request');
 assert.deepEqual(revokedState.membership,[{active:false,version:2}]);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect.poll(()=>secondStatus).toBe(404);assert.equal(secondCode,'NOT_FOUND');
 await expect(page.getByTestId('entity-unavailable')).toBeVisible();
 releaseStale();await expect.poll(()=>firstReleased).toBe(true);
 assert.ok(['fulfill-resolved','fulfill-rejected'].includes(firstDelivery));
 console.info(JSON.stringify({phase:'synthetic-stale-task-read',firstStatus,secondStatus,firstDelivery}));
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await expect(drawer).toHaveCount(0);await expect(page.getByText(note,{exact:true})).toHaveCount(0);
 assert.equal(await page.evaluate(value=>Array.from(document.querySelectorAll('input,textarea')).some(node=>(node as HTMLInputElement|HTMLTextAreaElement).value===value),note),false);
 const noWrite=await h.taskWriteEvidence('blocked','alice','synthetic-no-request');
 assert.deepEqual(noWrite.task,revokedState.task);assert.deepEqual(noWrite.updates,revokedState.updates);

 const restored=await setTeam(true,2,'synthetic-stale-restore-001');
 assert.equal(restored.status,200);assert.deepEqual(restored.body,{result:{id:'tm-alice',version:3}});
 const reread=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await reread;
 await expect(drawer).toBeVisible();await expect(input).toHaveValue(note);
 const acceptedResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');
 await drawer.locator('.note-form button').click();
 const accepted=await acceptedResponse,envelope=accepted.request().postDataJSON();
 assert.equal(accepted.status(),200);assert.equal(envelope.command.type,'ADD_UPDATE');assert.equal(envelope.command.message,note);
 const saved=await h.taskWriteEvidence('blocked','alice',envelope.requestId);
 assert.equal(saved.updates.filter(row=>row.message===note&&row.authorId==='alice').length,1);
 assert.equal(saved.receipts.length,1);assert.deepEqual(saved.audit,[{actor_id:'alice',action:'ADD_UPDATE',entity_id:'blocked',request_id:envelope.requestId}]);
 assert.equal(h.metrics.browserMutations,3);assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
});
