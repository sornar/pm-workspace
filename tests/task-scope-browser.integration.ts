import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium,expect as baseExpect} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:30000});

test('Task draft is hidden on Team revocation and recovered after authorized refresh',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT;
 const h=await postgresBrowserHarness({allowTaskWrites:true,currentSource:!prebuiltRoot,prebuiltRoot,port:3107});
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE});
 let releaseRead=()=>{};
 t.after(async()=>{releaseRead();try{await browser.close();}finally{await h.close();}});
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
 const page=await ownerContext.newPage(),admin=await adminContext.newPage();
 page.setDefaultNavigationTimeout(300000);admin.setDefaultNavigationTimeout(300000);
 page.on('pageerror',error=>pageErrors.push(error.message));
 await admin.goto(h.origin+'/__test/session/pm?bare=1');
 await page.goto(h.origin+'/__test/session/alice?bare=1');
 await page.goto(h.origin+'/tasks?task=blocked');
 const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
 await expect(drawer).toBeVisible();await expect(drawer).toContainText('Blocked task');
 const note='Synthetic held Task note 20261114',input=drawer.locator('.note-form textarea');
 await input.fill(note);
 const initial=await h.taskWriteEvidence('blocked','alice','synthetic-no-request');
 assert.deepEqual(initial.membership,[{active:true,version:1}]);
 assert.equal(initial.updates.some(row=>row.message===note),false);

 const setTeam=async(active:boolean,version:number,requestId:string)=>admin.evaluate(async value=>{
  const state=await fetch('/api/data');if(!state.ok)throw Error('Synthetic admin session unavailable');
  const data=await state.json();
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},
   body:JSON.stringify({requestId:value.requestId,command:{type:'SET_MEMBER_TEAM_ROLE',memberId:'alice',teamId:'MASTER_ORDER_ALLOCATION',role:'TEAM_MEMBER',active:value.active,expectedVersion:value.version}})});
  return {status:response.status,body:await response.json()};
 },{active,version,requestId});
 const revoked=await setTeam(false,1,'synthetic-browser-revoke-001');
 assert.equal(revoked.status,200);assert.deepEqual(revoked.body,{result:{id:'tm-alice',version:2}});
 const afterRevoke=await h.taskWriteEvidence('blocked','alice','synthetic-no-request');
 assert.deepEqual(afterRevoke.membership,[{active:false,version:2}]);

 let readStatus:number|null=null;
 const gate=new Promise<void>(resolve=>{releaseRead=resolve;});let hold=true;
 await page.route('**/api/task-detail?*',async route=>{
  if(!hold||new URL(route.request().url()).searchParams.get('taskId')!=='blocked'){await route.continue();return;}
  hold=false;const response=await route.fetch();readStatus=response.status();
  await gate;await route.fulfill({response}).catch(()=>{});
 });
 const deniedResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');
 await drawer.locator('.note-form button').click();
 const denied=await deniedResponse,deniedEnvelope=denied.request().postDataJSON();
 assert.equal(denied.status(),403);assert.equal((await denied.json()).error.code,'FORBIDDEN');
 assert.equal(deniedEnvelope.command.type,'ADD_UPDATE');assert.equal(deniedEnvelope.command.id,'blocked');assert.equal(deniedEnvelope.command.message,note);
 assert.ok(typeof deniedEnvelope.requestId==='string'&&deniedEnvelope.requestId.length>0);
 await expect.poll(()=>readStatus).not.toBeNull();assert.equal(readStatus,404);
 await expect(drawer).toHaveCount(0);await expect(page.getByText(note,{exact:true})).toHaveCount(0);
 assert.equal(await page.evaluate(value=>Array.from(document.querySelectorAll('input,textarea')).some(node=>(node as HTMLInputElement|HTMLTextAreaElement).value===value),note),false);
 const deniedState=await h.taskWriteEvidence('blocked','alice',deniedEnvelope.requestId);
 assert.deepEqual(deniedState.task,afterRevoke.task);assert.deepEqual(deniedState.updates,afterRevoke.updates);
 assert.deepEqual(deniedState.receipts,[]);assert.deepEqual(deniedState.audit,[]);
 releaseRead();await expect(page.getByTestId('entity-unavailable')).toBeVisible();await expect(drawer).toHaveCount(0);

 const restored=await setTeam(true,2,'synthetic-browser-restore-001');
 assert.equal(restored.status,200);assert.deepEqual(restored.body,{result:{id:'tm-alice',version:3}});
 const reread=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await reread;
 await expect(drawer).toBeVisible();await expect(input).toHaveValue(note);
 const acceptedResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');
 await drawer.locator('.note-form button').click();
 const accepted=await acceptedResponse,acceptedEnvelope=accepted.request().postDataJSON();
 assert.equal(accepted.status(),200);assert.equal(acceptedEnvelope.command.type,'ADD_UPDATE');assert.equal(acceptedEnvelope.command.message,note);
 assert.notEqual(acceptedEnvelope.requestId,deniedEnvelope.requestId);
 await expect(drawer.locator('.note-item').getByText(note,{exact:true})).toBeVisible();await expect(input).toHaveValue('');
 const saved=await h.taskWriteEvidence('blocked','alice',acceptedEnvelope.requestId);
 assert.deepEqual(saved.membership,[{active:true,version:3}]);
 assert.equal(saved.updates.filter(row=>row.message===note&&row.authorId==='alice').length,1);
 assert.equal(saved.receipts.length,1);assert.equal(saved.receipts[0].actor_id,'alice');
 assert.deepEqual(saved.audit,[{actor_id:'alice',action:'ADD_UPDATE',entity_id:'blocked',request_id:acceptedEnvelope.requestId}]);
 assert.equal(h.metrics.browserMutations,4);assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
});
