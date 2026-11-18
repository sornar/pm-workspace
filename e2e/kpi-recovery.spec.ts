import {test,expect,type Page} from '@playwright/test';
import {expectUnconfirmedKpiOutcome} from './support/classic-kpi-recovery';
async function login(page:Page){await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByRole('heading',{name:'ภาพรวมการทำงาน',exact:true})).toBeVisible();await page.getByRole('button',{name:'English',exact:true}).click();await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'KPI',exact:true}).click();const frame=page.frameLocator('iframe[title="Smart KPI"]');await expect(frame.locator('#addKpiBtn')).toBeEnabled();return frame;}
async function command(page:Page,command:unknown){const session=await (await page.request.get('/api/kpi/session')).json();const result=await page.request.post('/api/kpi/commands',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':session.csrf},data:{requestId:crypto.randomUUID(),command}});expect(result.status()).toBe(200);return result.json();}
const row={id:7001,name:'Recovery fixture',owner:'PM',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:100,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{},remark:'Keep this remark'};
test('preview imports, partial success, undo protection, archive and restore',async({page})=>{
 const frame=await login(page);await command(page,{type:'save',rows:[row],expected:{7001:null}});await page.reload();await expect(frame.locator('#kpiTableBody')).toContainText(row.name);
 await frame.locator('#importFileInput').setInputFiles({name:'pilot.csv',mimeType:'text/csv',buffer:Buffer.from('KPI ID,KPI Name,Owner,Team,Target,Actual,Unit,Start Date,End Date,Remark\n7001,,,,,0,,,,\n,Imported new KPI,PM,MASTER&ORDER ALLOCATION,100,100,%,2026-01-01,2026-12-31,New\n999999,Unknown,,,,,,,,')});
 await expect(frame.getByRole('dialog',{name:'Preview KPI import'})).toBeVisible();
 expect((await (await page.request.get('/api/kpi/records')).json()).find((r:any)=>r.id===7001).actual).toBe(100);
 await frame.getByRole('button',{name:'Validate preview',exact:true}).click();await expect(frame.getByRole('dialog',{name:'Import results & preview'})).toBeVisible();await expect(frame.getByRole('dialog')).toContainText('failed: 1');
 await frame.getByRole('button',{name:'Import valid rows',exact:true}).click();await expect(frame.getByRole('dialog')).toContainText('created: 1');await expect(frame.getByRole('dialog')).toContainText('updated: 1');
 const rows=await (await page.request.get('/api/kpi/records')).json();expect(rows.find((r:any)=>r.id===7001).remark).toBe('Keep this remark');const created=rows.find((r:any)=>r.name==='Imported new KPI');
 const {revision,created_at,updated_at,pm_revision,...business}=created;await command(page,{type:'save',rows:[{...business,actual:55}],expected:{[created.id]:revision}});
 await frame.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();await frame.getByRole('button',{name:'Imports & recovery',exact:true}).click();await frame.getByRole('button',{name:'Preview undo',exact:true}).first().click();await expect(frame.getByRole('dialog')).toContainText('skipped');await frame.getByRole('button',{name:'Undo eligible rows',exact:true}).click();
 await expect.poll(async()=>((await (await page.request.get('/api/kpi/records')).json()).find((r:any)=>r.id===7001).actual)).toBe(100);expect((await (await page.request.get('/api/kpi/records')).json()).find((r:any)=>r.id===created.id).actual).toBe(55);
 await frame.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();const current=(await (await page.request.get('/api/kpi/records')).json()).find((r:any)=>r.id===7001);await command(page,{type:'delete',ids:[7001],expected:{7001:current.revision}});await frame.getByRole('button',{name:'Imports & recovery',exact:true}).click();await frame.getByRole('button',{name:'Restore',exact:true}).click();await expect.poll(async()=>((await (await page.request.get('/api/kpi/records')).json()).some((r:any)=>r.id===7001))).toBe(true);
});
test('stale form preserves the draft and reconciles a reviewed version',async({page})=>{
 const frame=await login(page);const saved=(await command(page,{type:'save',rows:[{...row,id:7002,name:'Conflict fixture'}],expected:{7002:null}}))[0];await page.reload();await expect(frame.locator('#kpiTableBody')).toContainText('Conflict fixture');
 await frame.getByRole('button',{name:'More actions for Conflict fixture',exact:true}).click();await frame.getByRole('menuitem',{name:'Edit',exact:true}).click();const form=frame.locator('#kpiForm');await form.getByLabel('Actual *',{exact:true}).fill('110');await form.locator('#kpiRatingJustification').fill('Keep my draft');
 await command(page,{type:'save',rows:[{...row,id:7002,name:'Conflict fixture',actual:90}],expected:{7002:saved.revision}});await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.getByRole('dialog',{name:'Compare changes — your draft is preserved'})).toBeVisible();await expect(form.getByLabel('Actual *',{exact:true})).toHaveValue('110');await frame.getByRole('button',{name:'I reviewed these changes — keep my draft',exact:true}).click();await form.getByRole('button',{name:'Save KPI',exact:true}).click();await expect(frame.locator('#kpiModal')).not.toHaveClass(/active/);
});
test('lost create response survives reload and recovery never creates a duplicate',async({page})=>{
 const frame=await login(page);
 let saves=0,blockOutcome=true;
 await page.route('**/api/kpi/commands',async route=>{
  if(route.request().postDataJSON().command.type!=='save')return route.continue();
  saves++;
  if(saves!==1)return route.continue();
  await route.fetch();
  await route.abort('failed');
 });
 await page.route('**/api/kpi/outcome?*',route=>blockOutcome?route.abort('failed'):route.continue());
 await frame.locator('#addKpiBtn').click();
 const form=frame.locator('#kpiForm');
 await form.getByLabel('KPI Name *',{exact:true}).fill('Lost response fixture');
 await form.getByLabel('Owner *',{exact:true}).fill('PM');
 await form.getByLabel('Team *',{exact:true}).selectOption({label:'MASTER&ORDER ALLOCATION'});
 await form.getByLabel('Target *',{exact:true}).fill('100');
 await form.getByLabel('Actual *',{exact:true}).fill('100');
 await form.getByLabel('Unit *',{exact:true}).fill('%');
 await form.getByLabel('Start Date *',{exact:true}).fill('2026-01-01');
 await form.getByLabel('End Date *',{exact:true}).fill('2026-12-31');
 await form.getByRole('button',{name:'Save KPI',exact:true}).click();
 await expectUnconfirmedKpiOutcome(frame);
 await expect(form.getByRole('button',{name:'Save KPI',exact:true})).toBeDisabled();
 await page.reload();
 await expectUnconfirmedKpiOutcome(frame);
 blockOutcome=false;
 await frame.getByRole('button',{name:'Check outcome',exact:true}).click();
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();
 expect(saves).toBe(1);
 const records=await (await page.request.get('/api/kpi/records')).json();
 expect(records.filter((record:{name:string})=>record.name==='Lost response fixture')).toHaveLength(1);
});
