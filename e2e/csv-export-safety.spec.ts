import {test,expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {parseCsv} from '../src/domain/data-transfer';
import type {ProjectReviewPage} from '../src/domain/project-review';

test.beforeEach(async({page,baseURL})=>{
 if(!baseURL)throw Error('Loopback demo URL required');const base=new URL(baseURL);
 if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Loopback demo URL required');
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{
  const request=route.request(),url=new URL(request.url());
  const allowed=url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&['/api/auth/demo','/api/kpi/commands','/api/kpi/records'].includes(url.pathname));
  return allowed?route.fallback():route.abort();
 });
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
});

test('Project Review CSV keeps a numeric negative and escapes formula-like text',async({page})=>{
 const checkedAt='2026-10-04T10:00:00.000Z',week='2026-09-14',id='fixture-project';
 const body:ProjectReviewPage={query:{projectId:id,weekStart:week},project:{id,title:'＝1+1',archived:false,ownerId:'demo_pm',ownerName:'Synthetic owner'},weekStart:week,latestStateCheckedAt:checkedAt,
  facts:{total:3,done:1,open:2,blocked:1,overdue:1,review:0,unscheduled:0,progress:33},weeklyHours:{plannedHours:8,actualHours:-5,planEntryCount:1,actualEntryCount:1},
  sources:{pm:{status:'ready',checkedAt},fte:{status:'ready',checkedAt,window:{from:week,to:'2026-09-20'}},outcomes:{status:'ready',checkedAt}},outcomes:[],items:[]};
 await page.route('**/api/project-review?*',route=>route.fulfill({json:body}));
 await page.goto(`/project-review?project=${id}&weekStart=${week}`);await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByRole('heading',{name:'＝1+1',exact:true})).toBeVisible();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'Download review CSV',exact:true}).click();
 const exported=await download,content=await readFile((await exported.path())!,'utf8'),rows=parseCsv(content);
 const fte=rows.find(row=>row.source==='FTE');expect(fte?.actualHours).toBe('-5');expect(fte?.project).toBe("'＝1+1");
 await expect(page.getByRole('heading',{name:'＝1+1',exact:true})).toBeVisible();
});

test('Classic KPI and audit CSV preserve a formula-like synthetic KPI name safely',async({page})=>{
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.goto('/kpi');const frame=page.frameLocator('iframe[title="Smart KPI"]');
 await expect(frame.locator('#addKpiBtn')).toBeEnabled();await expect(frame.locator('html')).toHaveAttribute('data-file-bridge','ready');
 const importButton=frame.locator('#importFileBtn');
 await expect(importButton).toBeVisible();
 await expect(importButton).toBeEnabled();
 const [fileChooser]=await Promise.all([page.waitForEvent('filechooser'),importButton.click()]);
 await fileChooser.setFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from('KPI ID,KPI Name,Owner,Team,Target,Actual,Unit,Start Date,End Date\n,＝1+1,PM,MASTER&ORDER ALLOCATION,100,10,%,2026-01-01,2026-12-31')});
 const preview=frame.getByRole('dialog',{name:'Preview KPI import'});await expect(preview).toBeVisible();await preview.getByRole('button',{name:'Validate preview'}).click();
 const results=frame.getByRole('dialog',{name:'Import results & preview'});await results.getByRole('button',{name:'Import valid rows',exact:true}).click();
 await expect(results).toContainText('created: 1');await results.getByRole('button',{name:'Close',exact:true}).click();
 const download=page.waitForEvent('download');await frame.locator('#exportCsvBtn').click();const exported=await download,content=await readFile((await exported.path())!,'utf8');
 expect(content).toContain('"\t＝1+1"');await expect(frame.locator('body')).toContainText('＝1+1');

 const session = await (await page.request.get('/api/auth/status')).json() as {csrf:string};
 await page.goto('/activity');
 await page.getByRole('button',{name:'KPI audit & imports',exact:true}).click();
 await expect(page.getByRole('heading',{name:'KPI audit trail',exact:true})).toBeVisible();
 const format = page.locator('#format-kpi-audit');
 await format.selectOption('csv');
 const [auditFile] = await Promise.all([page.waitForEvent('download'),format.locator('..').getByRole('button',{name:'Export',exact:true}).click()]);
 expect(auditFile.suggestedFilename()).toBe('kpi-audit.csv');
 const auditCsv = await readFile((await auditFile.path())!,'utf8');
 const rows = parseCsv(auditCsv);
 const imported = rows.find(row=>row.action==='IMPORT_CREATE' && JSON.parse(String(row.after))?.name==='＝1+1');
 expect(imported).toMatchObject({before:'null',actorId:'demo_pm'});
 expect(Object.keys(rows[0])).toEqual(['id','actorId','actorName','action','importId','kpiId','createdAt','before','after']);
 const secrets = [session.csrf, ...(await page.context().cookies()).map(cookie=>cookie.value)];
 expect(secrets.some(value=>value.length >= 16 && auditCsv.includes(value))).toBe(false);
 expect(auditCsv).not.toContain('demo:pm');
});
