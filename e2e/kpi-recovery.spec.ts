import {test,expect,type Page,type FrameLocator} from '@playwright/test';
type KpiLookupRow = {id:number;name:string};
async function login(page:Page){await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();await page.getByRole('button',{name:'English',exact:true}).click();await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'KPI',exact:true}).click();const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect.poll(()=>frame.locator('html').evaluate(()=>{const auth=(window as unknown as {SmartKpiAuth?:{getContext:()=>{id:string}|null}}).SmartKpiAuth;return auth?.getContext()?.id??null;})).toBe('demo_pm');await expect(frame.locator('#addKpiBtn')).toBeVisible();await expect(frame.locator('#addKpiBtn')).toBeEnabled();return frame;}
async function command(page:Page,command:unknown){const session=await (await page.request.get('/api/kpi/session')).json();const result=await page.request.post('/api/kpi/commands',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf},data:{requestId:crypto.randomUUID(),command}});expect(result.status()).toBe(200);return result.json();}
const row={id:7001,name:'Recovery fixture',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:100,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{},remark:'Keep this remark'};
test('JOURNAL-A-01 restores the original KPI request after removal and a persistent read failure',async({page})=>{
 test.setTimeout(120000);
 await page.addInitScript(()=>{
  if(window===window.parent)return;
  const get=Storage.prototype.getItem,remove=Storage.prototype.removeItem;let armed=false;
  Storage.prototype.removeItem=function(key){const result=remove.call(this,key);if(key.startsWith('pm:kpi:pending:')&&sessionStorage.getItem('journal-a-kpi-fault')!=='yes'){sessionStorage.setItem('journal-a-kpi-fault','yes');armed=true;}return result;};
  Storage.prototype.getItem=function(key){if(armed&&(key.startsWith('pm:kpi:pending:')||key.startsWith('pm-journal-sidecar:v2:')))throw Error('Synthetic read failure after removal');return get.call(this,key);};
 });
 const frame=await login(page),ids:string[]=[];await page.route('**/api/kpi/commands',async route=>{ids.push(route.request().postDataJSON().requestId);await route.continue();});
 const name=`JOURNAL-A-01 KPI ${Date.now()}`;await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');
 await form.getByLabel('KPI Name *',{exact:true}).fill(name);await form.getByLabel('Owner *',{exact:true}).fill('PM');
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});await form.getByLabel('Target *',{exact:true}).fill('100');await form.getByLabel('Actual *',{exact:true}).fill('100');
 await form.getByLabel('Unit *',{exact:true}).fill('%');await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');
 await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');expect(ids).toHaveLength(1);
 await page.reload();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');await expect(frame.locator('#addKpiBtn')).toBeDisabled();
 await frame.getByRole('button',{name:'Check outcome',exact:true}).click();await expect(frame.locator('body')).not.toHaveClass(/kpi-readonly/);expect(ids).toHaveLength(1);
 const rows=await (await page.request.get('/api/kpi/records')).json();expect(rows.filter((item:{name:string})=>item.name===name)).toHaveLength(1);
});
test('preview imports, partial success, undo protection, archive and restore',async({page})=>{
 const frame=await login(page);await command(page,{type:'save',rows:[row],expected:{7001:null}});await page.reload();await expect(frame.locator('#kpiTableBody')).toContainText(row.name);
 await frame.locator('#importFileInput').setInputFiles({name:'pilot.csv',mimeType:'text/csv',buffer:Buffer.from('KPI ID,KPI Name,Owner,Team,Target,Actual,Unit,Start Date,End Date,Remark\n7001,,,,,0,,,,\n,Imported new KPI,PM,MASTER&ORDER ALLOCATION,100,100,%,2026-01-01,2026-12-31,New\n999999,Unknown,,,,,,,,')});
 await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).toBeVisible();
 expect((await (await page.request.get('/api/kpi/records')).json()).find((r:KpiLookupRow)=>r.id===7001).actual).toBe(100);
 await frame.getByRole('button',{name:'Validate preview',exact:true}).click();await expect(frame.getByRole('dialog',{name:'Import results & preview'})).toBeVisible();await expect(frame.getByRole('dialog')).toContainText('failed: 1');
 await frame.getByRole('button',{name:'Import valid rows',exact:true}).click();await expect(frame.getByRole('dialog')).toContainText('created: 1');await expect(frame.getByRole('dialog')).toContainText('updated: 1');
 const rows=await (await page.request.get('/api/kpi/records')).json();expect(rows.find((r:KpiLookupRow)=>r.id===7001).remark).toBe('Keep this remark');const created=rows.find((r:KpiLookupRow)=>r.name==='Imported new KPI');
 const {revision,...business}=created;delete business.created_at;delete business.updated_at;delete business.pm_revision;await command(page,{type:'save',rows:[{...business,actual:55}],expected:{[created.id]:revision}});
 await frame.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();await frame.getByRole('button',{name:'Imports & recovery',exact:true}).click();await frame.getByRole('button',{name:'Preview undo',exact:true}).first().click();await expect(frame.getByRole('dialog')).toContainText('skipped');await frame.getByRole('button',{name:'Undo eligible rows',exact:true}).click();
 await expect.poll(async()=>((await (await page.request.get('/api/kpi/records')).json()).find((r:KpiLookupRow)=>r.id===7001).actual)).toBe(100);expect((await (await page.request.get('/api/kpi/records')).json()).find((r:KpiLookupRow)=>r.id===created.id).actual).toBe(55);
 await frame.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();const current=(await (await page.request.get('/api/kpi/records')).json()).find((r:KpiLookupRow)=>r.id===7001);await command(page,{type:'delete',ids:[7001],expected:{7001:current.revision}});await frame.getByRole('button',{name:'Imports & recovery',exact:true}).click();await frame.getByRole('button',{name:'Restore',exact:true}).click();await expect.poll(async()=>((await (await page.request.get('/api/kpi/records')).json()).some((r:KpiLookupRow)=>r.id===7001))).toBe(true);
});
test('stale form preserves the draft and reconciles a reviewed version',async({page})=>{
 const frame=await login(page);const saved=(await command(page,{type:'save',rows:[{...row,id:7002,name:'Conflict fixture'}],expected:{7002:null}}))[0];await page.reload();await expect(frame.locator('#kpiTableBody')).toContainText('Conflict fixture');
 await frame.getByRole('button',{name:'More actions for Conflict fixture',exact:true}).click();await frame.getByRole('menuitem',{name:'Edit',exact:true}).click();const form=frame.locator('#kpiForm');await form.getByLabel('Actual *',{exact:true}).fill('110');await form.locator('#kpiRatingJustification').fill('Keep my draft');
 await command(page,{type:'save',rows:[{...row,id:7002,name:'Conflict fixture',actual:90}],expected:{7002:saved.revision}});await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.getByRole('dialog',{name:'Compare changes — your draft is preserved'})).toBeVisible();await expect(form.getByLabel('Actual *',{exact:true})).toHaveValue('110');await frame.getByRole('button',{name:'I reviewed these changes — keep my draft',exact:true}).click();await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.locator('#kpiModal')).not.toHaveClass(/active/);
});
test('pending recovery locks write controls after reload',async({page})=>{
 const frame=await login(page),add=frame.locator('#addKpiBtn');
 await expect(frame.locator('#kpiTeam option').filter({hasText:'MASTER&ORDER ALLOCATION'})).toHaveCount(1);
 let lost=false,commandPosts=0;
 page.on('request',request=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/kpi/commands')commandPosts++;});
 await page.route('**/api/kpi/commands',async route=>{
  if(!lost&&route.request().postDataJSON().command.type==='save'){lost=true;await route.fetch();await route.abort('failed');}
  else await route.continue();
 });
 await add.click();
 const form=frame.locator('#kpiForm'),name='KPI RO01 recovery fixture';
 await form.getByLabel('KPI Name *',{exact:true}).fill(name);
 await form.getByLabel('Owner *',{exact:true}).fill('PM');
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});
 await form.getByLabel('Target *',{exact:true}).fill('100');
 await form.getByLabel('Actual *',{exact:true}).fill('100');
 await form.getByLabel('Unit *',{exact:true}).fill('%');
 await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');
 await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');
 await form.getByRole('button',{name:'Save KPI',exact:true}).click();
 await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');
 expect(lost).toBe(true);expect(commandPosts).toBe(1);
 await page.reload();
 await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');
 await expect(frame.locator('body')).toHaveClass(/kpi-readonly/);
 await expect(add).toBeDisabled();
 await expect(frame.locator('#importFileBtn')).toBeDisabled();
 await frame.locator('#templateCsvBtn').focus();await page.keyboard.press('Tab');
 await expect(add).not.toBeFocused();await expect(frame.locator('#kpiModal')).not.toHaveClass(/active/);
 await expect(frame.locator('#kpiTableBody')).toContainText(name);
 const selected=frame.getByRole('checkbox',{name:'Select '+name,exact:true});
 await selected.check();await expect(frame.locator('#bulkDeleteBtn')).toBeDisabled();
 await frame.getByRole('button',{name:'More actions for '+name,exact:true}).click();
 await expect(frame.getByRole('menuitem',{name:'Edit',exact:true})).toBeDisabled();
 await expect(frame.getByRole('menuitem',{name:'Delete',exact:true})).toBeDisabled();
 const view=frame.getByRole('menuitem',{name:'View Full',exact:true});await view.focus();
 await page.keyboard.press('ArrowDown');await expect(view).toBeFocused();
 await frame.getByRole('button',{name:'Check outcome',exact:true}).click();
 await expect(frame.locator('body')).not.toHaveClass(/kpi-readonly/);
 await expect(add).toBeEnabled();await expect(frame.locator('#importFileBtn')).toBeEnabled();
 await expect(frame.locator('#bulkDeleteBtn')).toBeEnabled();await selected.uncheck();
 await expect(frame.locator('#bulkDeleteBtn')).toBeDisabled();
 expect(commandPosts).toBe(1);
 const rows=await (await page.request.get('/api/kpi/records')).json();
 expect(rows.filter((item:{name:string})=>item.name===name)).toHaveLength(1);
});
test('KPI RO01 locks controls without Web Locks',async({page})=>{
 await page.addInitScript(()=>{if(window!==window.parent)Object.defineProperty(navigator,'locks',{configurable:true,value:undefined});});
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();
 await page.goto('/kpi');const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Web Locks');
 await expect(frame.locator('#addKpiBtn')).toBeDisabled();
 await expect(frame.locator('#importFileBtn')).toBeDisabled();
});

test('KPI RO01 preserves a draft and workstream conditions through offline recovery',async({page})=>{
 const frame=await login(page);await expect(frame.locator('#kpiTeam option').filter({hasText:'MASTER&ORDER ALLOCATION'})).toHaveCount(1);
 await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');
 await form.getByLabel('KPI Name *',{exact:true}).fill('Draft kept through offline');
 await expect(form.locator('#kpiWorkstream')).toBeDisabled();
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});
 await expect(form.getByRole('button',{name:'Save KPI',exact:true})).toBeDisabled();
 await expect(form.getByLabel('KPI Name *',{exact:true})).toBeDisabled();
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>true});window.dispatchEvent(new Event('online'));});
 await expect(frame.locator('body')).not.toHaveClass(/kpi-readonly/);
 await expect(form.getByLabel('KPI Name *',{exact:true})).toHaveValue('Draft kept through offline');
 await expect(form.getByRole('button',{name:'Save KPI',exact:true})).toBeEnabled();
 await expect(form.locator('#kpiWorkstream')).toBeDisabled();
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});
 await expect(form.locator('#kpiWorkstream')).toBeEnabled();
});

test('KPI RO01 keeps import validation disabled while offline',async({page})=>{
 const frame=await login(page);await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 await frame.locator('#importFileInput').setInputFiles({name:'preview.csv',mimeType:'text/csv',buffer:Buffer.from('KPI Name,Owner,Team,Target,Actual,Unit\nOffline preview,PM,MASTER&ORDER ALLOCATION,100,0,%')});
 const dialog=frame.getByRole('dialog',{name:'Preview KPI import'});await expect(dialog).toBeVisible();
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});
 await expect(dialog.getByRole('button',{name:'Validate preview',exact:true})).toBeDisabled();
 await expect(dialog.getByRole('button',{name:'Close',exact:true})).toBeEnabled();
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>true});window.dispatchEvent(new Event('online'));});
 await expect(frame.locator('body')).not.toHaveClass(/kpi-readonly/);
 await expect(dialog.getByRole('button',{name:'Validate preview',exact:true})).toBeEnabled();
});

test('KPI RO01 preserves simulated viewer restrictions after reconnect',async({page})=>{
 const frame=await login(page),add=frame.locator('#addKpiBtn');
 await expect(frame.locator('#authenticatedApp')).toBeVisible();
 await frame.locator('html').evaluate(()=>{
  const win=window as unknown as {SmartKpiAuth:{getContext:()=>Record<string,unknown>};applyPermissionUi:(context:Record<string,unknown>)=>void};
  const current=win.SmartKpiAuth.getContext;win.SmartKpiAuth.getContext=()=>({...current(),authority:'viewer',canCreateKpis:false,canEditKpis:false,canDeleteKpis:false});
  win.applyPermissionUi(win.SmartKpiAuth.getContext());
 });
 await expect(add).toBeHidden();await expect(add).toBeDisabled();
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>false});window.dispatchEvent(new Event('offline'));});
 await frame.locator('html').evaluate(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>true});window.dispatchEvent(new Event('online'));});
 await expect(frame.locator('body')).not.toHaveClass(/kpi-readonly/);
 await expect(add).toBeHidden();await expect(add).toBeDisabled();
});

test('KPI RO01 locks controls while a save is in progress',async({page})=>{
 const frame=await login(page);await expect(frame.locator('#kpiTeam option').filter({hasText:'MASTER&ORDER ALLOCATION'})).toHaveCount(1);
 let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/kpi/commands',async route=>{if(route.request().postDataJSON().command.type==='save')await gate;await route.continue();});
 await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');
 await form.getByLabel('KPI Name *',{exact:true}).fill('KPI RO01 busy fixture');
 await form.getByLabel('Owner *',{exact:true}).fill('PM');
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});
 await form.getByLabel('Target *',{exact:true}).fill('100');await form.getByLabel('Actual *',{exact:true}).fill('100');
 await form.getByLabel('Unit *',{exact:true}).fill('%');
 await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');
 try{
  await form.getByRole('button',{name:'Save KPI',exact:true}).click();
  await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Saving');
  await expect(frame.locator('#addKpiBtn')).toBeDisabled();
  await expect(form.getByRole('button',{name:'Save KPI',exact:true})).toBeDisabled();
  await expect(form.getByLabel('KPI Name *',{exact:true})).toHaveValue('KPI RO01 busy fixture');
 }finally{release();}
 await expect(frame.locator('#kpiModal')).not.toHaveClass(/active/);
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();
});

test('lost create response survives reload and recovery never creates a duplicate',async({page})=>{
 const frame=await login(page);let lost=false;await page.route('**/api/kpi/commands',async route=>{const body=route.request().postDataJSON();if(!lost&&body.command.type==='save'){lost=true;await route.fetch();await route.abort('failed');}else await route.continue();});
 await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');await form.getByLabel('KPI Name *',{exact:true}).fill('Lost response fixture');await form.getByLabel('Owner *',{exact:true}).fill('PM');await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});await form.getByLabel('Target *',{exact:true}).fill('100');await form.getByLabel('Actual *',{exact:true}).fill('100');await form.getByLabel('Unit *',{exact:true}).fill('%');await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');await page.reload();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');await frame.getByRole('button',{name:'Check outcome',exact:true}).click();await expect(frame.locator('#addKpiBtn')).toBeEnabled();expect((await (await page.request.get('/api/kpi/records')).json()).filter((r:KpiLookupRow)=>r.name==='Lost response fixture')).toHaveLength(1);
});

async function saveRecoveryFixture(frame:FrameLocator,name:string){
 await frame.locator('#addKpiBtn').click();const form=frame.locator('#kpiForm');
 await form.getByLabel('KPI Name *',{exact:true}).fill(name);await form.getByLabel('Owner *',{exact:true}).fill('PM');
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});
 await form.getByLabel('Target *',{exact:true}).fill('100');await form.getByLabel('Actual *',{exact:true}).fill('100');await form.getByLabel('Unit *',{exact:true}).fill('%');
 await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');await form.getByRole('button',{name:'Save KPI',exact:true}).click();
}

test('REC-UNKNOWN-01 KPI retains a committed request across an actor switch and checks its original ID',async({page})=>{
 test.setTimeout(90000);
 const frame=await login(page),ids:string[]=[],outcomeIds:string[]=[];
 page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/kpi/outcome')outcomeIds.push(url.searchParams.get('requestId')??'');});
 await page.route('**/api/kpi/commands',async route=>{
  ids.push(route.request().postDataJSON().requestId);
  if(ids.length===1){const committed=await route.fetch();expect(committed.status()).toBe(200);await route.fulfill({status:409,json:{error:{code:'SIMULATED_IDENTITY_UNKNOWN',message:'Synthetic unknown outcome',outcome:'unknown'}}});}
  else await route.continue();
 });
 const name=`REC-UNKNOWN-01 KPI ${Date.now()}`;await saveRecoveryFixture(frame,name);
 await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');
 const journal=()=>page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm:kpi:pending:')).map(key=>({key,value:localStorage.getItem(key)})));
 const saved=await journal();expect(saved).toHaveLength(1);expect(JSON.parse(saved[0].value!).requestId).toBe(ids[0]);
 await page.reload();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');
 let warning='';page.once('dialog',async prompt=>{warning=prompt.message();await prompt.accept();});
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await expect(page.getByRole('button',{name:/Mali · Demo/})).toBeVisible();expect(warning).toContain('unknown outcome');
 await page.getByRole('button',{name:/Mali · Demo/}).click();await expect(page.locator('.sidebar-identity')).toContainText('Mali');
 await expect(frame.locator('#searchInput')).toBeVisible();await expect(frame.locator('#kpiRecoveryStatus')).not.toContainText('Checking outcome');
 expect(ids).toHaveLength(1);expect(await journal()).toEqual(saved);
 await page.getByTestId('desktop-sidebar').getByRole('button',{name:'Sign out',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(frame.locator('#kpiRecoveryStatus')).toContainText('Checking outcome');
 await frame.getByRole('button',{name:'Check outcome',exact:true}).click();await expect(frame.locator('#addKpiBtn')).toBeEnabled();
 expect(outcomeIds).toContain(ids[0]);expect(ids).toHaveLength(1);expect(await journal()).toHaveLength(0);
 expect((await (await page.request.get('/api/kpi/records')).json()).filter((item:KpiLookupRow)=>item.name===name)).toHaveLength(1);
});

for(const outcome of [undefined,'not_committed'] as const){
 test(`REC-UNKNOWN-01 KPI keeps definite 409 rejection behavior (${outcome??'no outcome'})`,async({page})=>{
  const frame=await login(page);let requests=0;
  await page.route('**/api/kpi/commands',async route=>{requests++;await route.fulfill({status:409,json:{error:{code:'SIMULATED_REJECTION',message:'Synthetic definite rejection',...(outcome?{outcome}:{})}}});});
  const name=`REC-UNKNOWN-01 rejected KPI ${outcome??'none'} ${Date.now()}`;await saveRecoveryFixture(frame,name);
  await expect(page.getByTestId('kpi-error-status')).toHaveAttribute('data-state','open');
  expect(requests).toBe(1);expect(await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm:kpi:pending:')))).toHaveLength(0);
  await expect(frame.locator('#kpiRecoveryStatus')).not.toContainText('Checking outcome');
  expect((await (await page.request.get('/api/kpi/records')).json()).filter((item:KpiLookupRow)=>item.name===name)).toHaveLength(0);
 });
}

test('REC-GUARD-01 KPI malformed success and outcome keep the original journal',async({page})=>{
 const frame=await login(page),html=frame.locator('html');let posts=0,outcomes=0;
 await page.route('**/api/kpi/commands',async route=>{posts++;await route.fulfill({status:200,json:{}});});
 await page.route('**/api/kpi/outcome?*',async route=>{outcomes++;await route.fulfill({status:200,json:{status:'completed'}});});
 const key=await html.evaluate(()=>{const win=window as unknown as {SmartKpiAuth:{getContext:()=>{id:string;workspaceId:string}};SmartKpiOperations:{command:(command:unknown)=>Promise<unknown>};guardResult:string};const context=win.SmartKpiAuth.getContext();win.guardResult='waiting';void win.SmartKpiOperations.command({type:'delete',ids:[90001],expected:{90001:null}}).then(()=>{win.guardResult='resolved';},()=>{win.guardResult='rejected';});return 'pm:kpi:pending:'+location.origin+':'+context.workspaceId+':'+context.id;});
 await expect.poll(()=>html.evaluate(()=>(window as unknown as {guardResult:string}).guardResult)).toBe('rejected');
 const journal=await html.evaluate((_node,key)=>localStorage.getItem(key),key);expect(journal).not.toBeNull();expect(posts).toBe(1);await expect(frame.locator('body')).toHaveClass(/kpi-readonly/);
 await frame.getByRole('button',{name:'Check outcome',exact:true}).click();await expect.poll(()=>outcomes).toBe(1);
 await expect.poll(()=>html.evaluate((_node,key)=>localStorage.getItem(key),key)).toBe(journal);expect(posts).toBe(1);await expect(frame.locator('body')).toHaveClass(/kpi-readonly/);
});

test('REC-GUARD-01 KPI queued request does not dispatch after owner changes',async({page})=>{
 const frame=await login(page),html=frame.locator('html');let posts=0;
 await page.route('**/api/kpi/commands',async route=>{posts++;await route.fulfill({status:200,json:{ok:true}});});
 const original=await html.evaluate(()=>{const win=window as unknown as {SmartKpiAuth:{getContext:()=>{id:string;workspaceId:string}};ready:boolean;release:()=>void};const context=win.SmartKpiAuth.getContext(),key='pm:kpi:pending:'+location.origin+':'+context.workspaceId+':'+context.id;win.ready=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{win.release=resolve;win.ready=true;}));return {key,workspaceId:context.workspaceId};});
 await expect.poll(()=>html.evaluate(()=>(window as unknown as {ready:boolean}).ready)).toBe(true);
 await html.evaluate(()=>{const win=window as unknown as {SmartKpiOperations:{command:(command:unknown)=>Promise<unknown>};guardResult:string};win.guardResult='waiting';void win.SmartKpiOperations.command({type:'delete',ids:[90002],expected:{90002:null}}).then(()=>{win.guardResult='resolved';},()=>{win.guardResult='rejected';});});
 await expect.poll(()=>html.evaluate(async (_node,key)=>(await navigator.locks.query()).pending.some(lock=>lock.name===key),original.key)).toBe(true);
 await page.route('**/api/kpi/session',route=>route.fulfill({json:{workspaceId:original.workspaceId,csrf:'synthetic',actor:{id:'synthetic-other',name:'Synthetic',role:'PM'}}}));
 await html.evaluate(()=>{const win=window as unknown as {SmartKpiAuth:{initialize:()=>Promise<unknown>}};return win.SmartKpiAuth.initialize();});
 await html.evaluate(()=>(window as unknown as {release:()=>void}).release());
 await expect.poll(()=>html.evaluate(()=>(window as unknown as {guardResult:string}).guardResult)).toBe('rejected');
 expect(posts).toBe(0);expect(await html.evaluate((_node,key)=>localStorage.getItem(key),original.key)).toBeNull();
 expect(await html.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('pm:kpi:pending:')&&key.endsWith(':synthetic-other')))).toHaveLength(0);
});
