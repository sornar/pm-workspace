import {test as base,expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {createServer,connect,type AddressInfo} from 'node:net';
import {mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {signInDemo} from './demo-sign-in';

// The shared E2E demo is intentionally mutated by other suites. This contract needs
// a pristine access model, so run the existing native build against its own fixture.
const test=base.extend<{isolatedUrl:string}>({
 isolatedUrl:[async({baseURL},use,testInfo)=>{
  // Playwright discovers fixture dependencies from object-destructured parameters.
  void baseURL;
  const reservation=createServer();await new Promise<void>((done,fail)=>{reservation.once('error',fail);reservation.listen(0,'127.0.0.1',done);});
  const port=(reservation.address() as AddressInfo).port;
  await new Promise<void>((done,fail)=>reservation.close(error=>error?fail(error):done()));
  const url='http://127.0.0.1:'+port,dataPath=testInfo.outputPath('isolated-demo.json');mkdirSync(dirname(dataPath),{recursive:true});
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(SUPABASE|GOOGLE|SESSION|WORKSPACE|SCIM|CRON|APP_|PM_TEST|PM_NATIVE|VERCEL)/i.test(key)));
  const child=spawn(process.execPath,[resolve('node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(port)],{cwd:process.cwd(),env:{...env,NODE_ENV:'production',APP_MODE:'demo',APP_URL:url,DEMO_DATA_PATH:dataPath},stdio:['ignore','pipe','pipe'],windowsHide:true});
  let exited=false,diagnostic='';const exit=new Promise<void>(done=>{child.once('exit',()=>{exited=true;done();});child.once('error',error=>{diagnostic=error.message;exited=true;done();});});
  child.stdout.on('data',data=>{diagnostic=(diagnostic+data.toString()).slice(-6000);});child.stderr.on('data',data=>{diagnostic=(diagnostic+data.toString()).slice(-6000);});
  try{
   let ready=false;const deadline=Date.now()+45_000;
   while(!ready&&Date.now()<deadline&&!exited){try{ready=(await fetch(url+'/api/health',{signal:AbortSignal.timeout(1500)})).ok;}catch{/* The isolated loopback server can still be starting. */}if(!ready)await delay(200);}
   expect(ready,diagnostic).toBe(true);await use(url);
  }finally{
   if(!exited)child.kill('SIGTERM');await Promise.race([exit,delay(10_000).then(()=>{throw Error('Isolated Next process did not exit');})]);
   const closed=await new Promise<boolean>(done=>{const socket=connect({host:'127.0.0.1',port});socket.once('error',()=>done(true));socket.once('connect',()=>{socket.destroy();done(false);});socket.setTimeout(1500,()=>{socket.destroy();done(false);});});
   expect(closed,'Isolated Next listener must stop').toBe(true);
  }
 },{timeout:60_000}]
});

test('real KPI iframe reads every authorized page beyond 500 hidden-Team rows',async({page,browser,isolatedUrl})=>{
 test.setTimeout(120_000);
 await page.goto(isolatedUrl+'/settings');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('access-admin')).toBeVisible();
 const workspace=await (await page.request.get(isolatedUrl+'/api/data')).json();
 const member=workspace.data.members.find((row:{name:string})=>row.name==='Mali · Demo');
 const originalMemberships=workspace.data.access.memberships.filter((row:{memberId:string})=>row.memberId===member.id);
 const csrf=workspace.session.csrf,origin=new URL(page.url()).origin;
 const send=async(path:string,command:unknown)=>{
  const response=await page.request.post(isolatedUrl+path,{headers:{Origin:origin,'X-CSRF-Token':csrf},data:{requestId:crypto.randomUUID(),command}});
  expect(response.status(),await response.text()).toBe(200);return response.json();
 };
 const setRole=async(role:string,active=true,teamId='MASTER_ORDER_ALLOCATION')=>{
  const fresh=await (await page.request.get(isolatedUrl+'/api/data')).json();
  const membership=fresh.data.access.memberships.find((row:{memberId:string;teamId:string})=>row.memberId===member.id&&row.teamId===teamId);
  await send('/api/commands',{type:'SET_MEMBER_TEAM_ROLE',memberId:member.id,teamId,expectedVersion:membership.version,role,active});
 };
 const base=Date.now(),prefix='Scoped pagination '+base,created:Array<{id:number;revision:number}>=[];
 const fields={owner:'Synthetic fixture',workstream_id:null,target:100,actual:50,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,smart:{},rating_criteria:{}};
 const rows=Array.from({length:1001},(_,index)=>({...fields,id:base+index,sort_order:-2000000000+index,
  name:prefix+(index<500?' HIDDEN ':' VISIBLE ')+index,
  team:index<500?'DATA&REPORT':'MASTER&ORDER ALLOCATION',team_id:index<500?'DATA_REPORT':'MASTER_ORDER_ALLOCATION'}));
 try{
  for(let offset=0;offset<rows.length;offset+=200){const batch=rows.slice(offset,offset+200);created.push(...await send('/api/kpi/commands',{type:'save',rows:batch,expected:Object.fromEntries(batch.map(row=>[row.id,null]))}));}
  const current=await (await page.request.get(isolatedUrl+'/api/data')).json();
  if(current.data.access.mode!=='ENFORCED')await send('/api/commands',{type:'SET_ACCESS_CUTOVER_MODE',version:current.data.access.version,mode:'ENFORCED'});
  // Demo seed grants every Team; narrow the fixture explicitly before testing visibility.
  for(const membership of originalMemberships)if(membership.teamId!=='MASTER_ORDER_ALLOCATION'&&membership.active)await setRole(membership.role,false,membership.teamId);
  for(const role of ['TEAM_PM','TEAM_MEMBER']){
   await setRole(role);
   const context=await browser.newContext({baseURL:origin});const memberPage=await context.newPage();
   const reads:Array<Promise<Array<{name:unknown}>>>=[],offsets:number[]=[];let writes=0;
   memberPage.on('response',response=>{const url=new URL(response.url());if(url.pathname==='/api/kpi/records'&&response.ok()){offsets.push(Number(url.searchParams.get('offset')??0));reads.push(response.json());}});
   memberPage.on('request',request=>{if(request.method()!=='GET'&&/\/api\/(commands|kpi\/commands)$/.test(new URL(request.url()).pathname))writes++;});
   try{
    await memberPage.goto('/kpi');await signInDemo(memberPage,/Mali · Demo/);
    await memberPage.getByRole('button',{name:'English',exact:true}).click();
    const bootstrap=await memberPage.request.get('/api/bootstrap');
    await expect(bootstrap).toBeOK();
    const checked=await bootstrap.json();
    expect(checked.actorScope.visibleTeamIds).toEqual(['MASTER_ORDER_ALLOCATION']);
    const frame=memberPage.frameLocator('iframe[title="Smart KPI"]');
    await expect(frame.locator('#searchInput')).toBeEnabled();
    await frame.locator('#searchInput').fill(prefix+' VISIBLE 1000');
    await expect(frame.locator('#kpiTableBody')).toContainText(prefix+' VISIBLE 1000');
    await expect.poll(()=>offsets.slice()).toEqual(expect.arrayContaining([0,500]));
    const returned=(await Promise.all(reads)).flat();
    expect(returned.filter(row=>String(row.name).startsWith(prefix+' VISIBLE '))).toHaveLength(501);
    expect(returned.some(row=>String(row.name).includes(prefix+' HIDDEN '))).toBe(false);
    expect(offsets).toContain(0);expect(offsets).toContain(500);expect(writes).toBe(0);
   }finally{await context.close();}
  }
 }finally{
  for(const membership of originalMemberships)await setRole(membership.role,membership.active,membership.teamId);
  const current=await (await page.request.get(isolatedUrl+'/api/data')).json();
  if(current.data.access.mode!==workspace.data.access.mode)await send('/api/commands',{type:'SET_ACCESS_CUTOVER_MODE',version:current.data.access.version,mode:workspace.data.access.mode});
  for(let offset=0;offset<created.length;offset+=200){const batch=created.slice(offset,offset+200);await send('/api/kpi/commands',{type:'delete',ids:batch.map(row=>row.id),expected:Object.fromEntries(batch.map(row=>[row.id,row.revision]))});}
 }
});
