import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {chromium,expect as baseExpect,type Browser,type BrowserContext,type Page} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';

const expect=baseExpect.configure({timeout:30000});
const team='MASTER_ORDER_ALLOCATION',month='2026-11',scheme='synthetic-browser-create';
const source='synthetic-source-november',evidence='fixture:synthetic-evidence-november',contentHash='b'.repeat(64);
type Envelope={requestId:string;cycleId:string;command:Record<string,unknown>};
type Post={raw:string;envelope:Envelope};

function sorted(value:unknown):unknown {
 if(Array.isArray(value))return value.map(sorted);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,sorted(item)]));
 return value;
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
async function freePort(){
 return await new Promise<number>((resolve,reject)=>{
  const server=createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{
   const address=server.address();if(!address||typeof address==='string'){server.close();reject(Error('No synthetic port'));return;}
   server.close(error=>error?reject(error):resolve(address.port));
  });
 });
}
async function assertPortReleased(port:number){
 await new Promise<void>((resolve,reject)=>{
  const server=createServer();server.once('error',reject);
  server.listen(port,'127.0.0.1',()=>server.close(error=>error?reject(error):resolve()));
 });
}
function checkReceipt(row:{actor_id:string;request_id:string;body:Record<string,unknown>},post:Post,actor:string,version:number){
 assert.equal(row.actor_id,actor);assert.equal(row.request_id,post.envelope.requestId);
 assert.equal(row.body.action,post.envelope.command.type);assert.equal(row.body.cycleId,post.envelope.cycleId);
 assert.deepEqual(row.body.result,{id:post.envelope.cycleId,version});
 assert.deepEqual(row.body.binding,{version:1,commandHash:hash({version:1,service:'period',envelope:post.envelope})});
 assert.equal(row.body.hash,hash({cycleId:post.envelope.cycleId,command:post.envelope.command}));
}

test('synthetic browser creates, saves, replays and isolates a KPI period through PostgreSQL',{timeout:480000},async t=>{
 const prebuiltRoot=process.env.PM_SYNTHETIC_BUILT_ROOT,sourcePreflight=process.env.PM_SYNTHETIC_SOURCE_PREFLIGHT==='1';
 if((!prebuiltRoot&&!sourcePreflight)||!process.env.PM_TEST_CHROMIUM_EXECUTABLE)throw Error('A synthetic source preflight or verified build and an explicit browser are required');
 const port=await freePort();
 const h=await postgresBrowserHarness({kpiPeriods:true,allowKpiPeriodWrites:true,currentSource:sourcePreflight,prebuiltRoot:sourcePreflight?undefined:prebuiltRoot,port});
 const launched:{browser?:Browser}={};
 t.after(async()=>{
  try{await launched.browser?.close();}finally{await h.close();await assertPortReleased(port);}
 });
 launched.browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE,
  args:['--disable-background-networking','--disable-sync','--disable-component-update']});
 const external:string[]=[],errors:string[]=[],posts:Post[]=[];
 async function actor(id:string,viewport:{width:number;height:number}):Promise<{context:BrowserContext;page:Page}>{
  const context=await launched.browser!.newContext({viewport,serviceWorkers:'block'});
  await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
  await context.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin===h.origin||['data:','blob:'].includes(url.protocol))await route.continue();
   else{external.push(url.hostname);await route.abort('blockedbyclient');}
  });
  const page=await context.newPage();
  page.setDefaultNavigationTimeout(120000);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{
   if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/kpi-periods/commands'){
    const raw=request.postData();if(raw)posts.push({raw,envelope:JSON.parse(raw) as Envelope});
   }
  });
  const response=await page.goto(h.origin+'/__test/session/'+id+'?bare=1');assert.equal(response?.status(),200);
  return {context,page};
 }
 const baseline=await h.periodLedger();
 const manager=await actor('charlie',{width:1440,height:960});
 await manager.page.goto(h.origin+'/kpi/periods?teamId='+team+'&month='+month);
 await manager.page.getByRole('button',{name:'Create KPI period',exact:true}).click();
 const create=manager.page.getByRole('region',{name:'Create KPI period'});
 await create.getByLabel('Period scheme ID').fill(scheme);
 await create.getByRole('button',{name:'Add Visible KPI',exact:true}).click();
 const definition=create.getByRole('group',{name:'Visible KPI · items'});
 await definition.getByLabel('Aggregation').selectOption('SUM');
 await definition.getByLabel('Direction').selectOption('HIGHER_IS_BETTER');
 await definition.getByLabel('Weight (basis points)').fill('10000');
 await definition.getByLabel('Assigned editor').selectOption('alice');
 await definition.getByLabel('Input key').fill('monthly');
 await definition.getByLabel('Source contract').fill('synthetic-contract');
 const submit=create.getByRole('button',{name:'Create cycle',exact:true});await expect(submit).toBeEnabled();await submit.click();
 const createdDialog=manager.page.getByRole('dialog',{name:'KPI period '+month});await expect(createdDialog).toBeVisible();
 await expect.poll(()=>posts.length).toBe(1);
 const createPost=posts[0],id=createPost.envelope.cycleId;
 assert.match(id,/^period-[0-9a-f-]{36}$/);assert.equal(createPost.envelope.command.id,id);
 assert.deepEqual(createPost.envelope.command,{type:'CREATE_KPI_CYCLE',id,teamId:team,periodSchemeId:scheme,month,manifest:[{
  kpiId:1,definitionVersion:1,title:'Visible KPI',unit:'items',aggregation:'SUM',direction:'HIGHER_IS_BETTER',sourceTarget:'10',target:'10',weightBps:10000,
  editorIds:['alice'],slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-contract'}]
 }]});
 await expect.poll(()=>manager.page.evaluate(()=>localStorage.getItem('pm-period-request:v1:isolated-wr1-browser-fixture:charlie'))).toBeNull();
 const created=await h.periodLedger();
 assert.deepEqual(created.cycles.filter(row=>row.id!==id),baseline.cycles);
 const cycle=created.cycles.filter(row=>row.id===id);assert.equal(cycle.length,1);
 assert.equal(cycle[0].team_id,team);assert.equal(cycle[0].period_scheme_id,scheme);assert.equal(cycle[0].month,month);assert.equal(cycle[0].version,1);
 assert.deepEqual(cycle[0].body.manifest,createPost.envelope.command.manifest);
 assert.deepEqual(created.measurements,baseline.measurements);assert.deepEqual(created.publications,baseline.publications);assert.deepEqual(created.legacy,baseline.legacy);
 const createAudits=created.audit.filter(row=>row.request_id===createPost.envelope.requestId);
 assert.equal(createAudits.length,1);assert.deepEqual(created.audit.filter(row=>row.request_id!==createPost.envelope.requestId),baseline.audit);
 assert.equal(createAudits[0].actor_id,'charlie');assert.equal(createAudits[0].cycle_id,id);assert.equal(createAudits[0].body.action,'CREATE_KPI_CYCLE');
 assert.equal(createAudits[0].body.beforeVersion,null);assert.equal(createAudits[0].body.afterVersion,1);
 const createReceipts=created.receipts.filter(row=>row.request_id===createPost.envelope.requestId);
 assert.equal(createReceipts.length,1);assert.deepEqual(created.receipts.filter(row=>row.request_id!==createPost.envelope.requestId),baseline.receipts);
 checkReceipt(createReceipts[0],createPost,'charlie',1);

 const editor=await actor('alice',{width:390,height:844});
 await editor.page.goto(h.origin+'/kpi/periods?teamId='+team+'&month='+month+'&period='+encodeURIComponent(id));
 const dialog=editor.page.getByRole('dialog',{name:'KPI period '+month});
 await dialog.getByRole('button',{name:'Input editor',exact:true}).click();
 const slot=dialog.getByRole('group',{name:'monthly measurement'});
 await slot.getByRole('button',{name:'Edit measurement',exact:true}).click();
 await slot.getByLabel('Source key').fill(source);await slot.getByLabel('Value',{exact:true}).fill('7');
 await slot.getByLabel('Evidence reference').fill(evidence);await slot.getByLabel('SHA-256 content hash').fill(contentHash);
 await slot.getByLabel('I attest this source').check();
 const save=slot.getByRole('button',{name:'Save measurement',exact:true});await expect(save).toBeEnabled();await save.click();
 await expect(slot).toContainText('Recorded');await expect.poll(()=>posts.length).toBe(2);
 await expect.poll(()=>editor.page.evaluate(()=>localStorage.getItem('pm-period-request:v1:isolated-wr1-browser-fixture:alice'))).toBeNull();
 const savePost=posts[1];assert.equal(savePost.envelope.cycleId,id);
 assert.deepEqual(savePost.envelope.command,{type:'SAVE_KPI_MEASUREMENT',version:1,kpiId:1,
  observation:{inputKey:'monthly',sourceKey:source,value:'7'},evidence:{reference:evidence,contentHash},attested:true,reason:''});
 const saved=await h.periodLedger();
 assert.deepEqual(saved.cycles.filter(row=>row.id!==id),created.cycles.filter(row=>row.id!==id));
 const updated=saved.cycles.find(row=>row.id===id);assert.ok(updated);assert.equal(updated.version,2);
 const beforeBody={...cycle[0].body},afterBody={...updated.body};
 for(const key of ['version','updatedAt','measurements','events']){delete beforeBody[key];delete afterBody[key];}
 assert.deepEqual(afterBody,beforeBody);
 assert.equal(updated.body.measurements.length,1);assert.equal(updated.body.events.at(-1).action,'SAVE_KPI_MEASUREMENT');assert.equal(updated.body.events.at(-1).actorId,'alice');
 assert.deepEqual(saved.measurements.filter(row=>row.cycle_id!==id),created.measurements);
 const measurement=saved.measurements.filter(row=>row.cycle_id===id);assert.equal(measurement.length,1);
 assert.equal(measurement[0].body.recordedBy,'alice');assert.deepEqual(measurement[0].body.observation,savePost.envelope.command.observation);
 assert.deepEqual(measurement[0].body.evidence,savePost.envelope.command.evidence);assert.equal(measurement[0].body.attested,true);
 assert.deepEqual(saved.audit.filter(row=>row.request_id!==savePost.envelope.requestId),created.audit);
 const saveAudits=saved.audit.filter(row=>row.request_id===savePost.envelope.requestId);assert.equal(saveAudits.length,1);
 assert.equal(saveAudits[0].actor_id,'alice');assert.equal(saveAudits[0].body.action,'SAVE_KPI_MEASUREMENT');assert.equal(saveAudits[0].body.beforeVersion,1);assert.equal(saveAudits[0].body.afterVersion,2);
 assert.deepEqual(saved.receipts.filter(row=>row.request_id!==savePost.envelope.requestId),created.receipts);
 const saveReceipts=saved.receipts.filter(row=>row.request_id===savePost.envelope.requestId);assert.equal(saveReceipts.length,1);
 checkReceipt(saveReceipts[0],savePost,'alice',2);
 assert.deepEqual(saved.publications,created.publications);assert.deepEqual(saved.legacy,created.legacy);

 const replay=await editor.page.evaluate(async raw=>{
  const bootstrap=await (await fetch('/api/bootstrap')).json();
  const response=await fetch('/api/kpi-periods/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':bootstrap.session.csrf},body:raw});
  return {status:response.status,body:await response.json()};
 },savePost.raw);
 assert.deepEqual(replay,{status:200,body:{id,version:2}});
 await expect.poll(()=>posts.length).toBe(3);assert.equal(posts[2].raw,savePost.raw);assert.deepEqual(await h.periodLedger(),saved);

 const unassigned=await actor('frank',{width:1280,height:900});
 await unassigned.page.goto(h.origin+'/kpi/periods?teamId='+team+'&month='+month+'&period='+encodeURIComponent(id));
 const publicDialog=unassigned.page.getByRole('dialog',{name:'KPI period '+month});await expect(publicDialog).toContainText('Visible KPI');
 await expect(publicDialog.getByRole('button',{name:'Input editor',exact:true})).toHaveCount(0);
 const publicChecks=await unassigned.page.evaluate(async period=>{
  const detail=await fetch('/api/kpi-periods/'+encodeURIComponent(period));const privateEditor=await fetch('/api/kpi-periods/'+encodeURIComponent(period)+'/editor');
  return {detail:{status:detail.status,body:await detail.text()},editor:{status:privateEditor.status,body:await privateEditor.text()},text:document.body.innerText};
 },id);
 assert.equal(publicChecks.detail.status,200);assert.equal(publicChecks.editor.status,403);
 for(const secret of [source,evidence,contentHash])for(const body of [publicChecks.detail.body,publicChecks.editor.body,publicChecks.text])assert.equal(body.includes(secret),false);
 const other=await actor('bob',{width:1280,height:900});
 const otherChecks=await other.page.evaluate(async period=>{
  const read=async(path:string)=>{const response=await fetch(path);return {status:response.status,body:await response.text()};};
  return {control:await read('/api/kpi-periods/period-hidden'),detail:await read('/api/kpi-periods/'+encodeURIComponent(period)),editor:await read('/api/kpi-periods/'+encodeURIComponent(period)+'/editor')};
 },id);
 assert.equal(otherChecks.control.status,200);assert.equal(otherChecks.detail.status,403);assert.equal(otherChecks.editor.status,403);
 for(const secret of [source,evidence,contentHash])for(const body of [otherChecks.detail.body,otherChecks.editor.body])assert.equal(body.includes(secret),false);
 assert.deepEqual(await h.periodLedger(),saved);assert.equal(h.metrics.browserMutations,3);
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({phase:'synthetic-browser-period-create',create:'one cycle, receipt and audit',save:'one measurement, receipt and audit',replay:'same result and ledger',roles:['team-pm','assigned-member','unassigned-team-member','other-team-member'],mobileEditor:true,commandPosts:posts.length,externalRequests:external.length,productionEvidence:false}));
});
