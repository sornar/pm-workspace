import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium,expect as baseExpect,type Page} from '@playwright/test';
import {postgresBrowserHarness} from './support/postgres-browser-harness.ts';
import type {ProjectReviewPage} from '../src/domain/project-review.ts';
import type {TaskQueryPage} from '../src/domain/task-query.ts';

const expect=baseExpect.configure({timeout:15000});
const A='MASTER_ORDER_ALLOCATION',B='DEMAND_SUPPLY';
const artifacts=process.env.PM_REVIEW_ARTIFACT_DIR??join(tmpdir(),'smartkpi-readiness-20261004','browser-pg18');
function csvRows(text:string){
 const rows:string[][]=[],row:string[]=[],data=text.replace(/^\uFEFF/,'');let field='',quoted=false;
 for(let i=0;i<data.length;i++){const c=data[i];
  if(c==='"'){if(quoted&&data[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}
  else if(c===','&&!quoted){row.push(field);field='';}
  else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&data[i+1]==='\n')i++;row.push(field);rows.push([...row]);row.length=0;field='';}
  else field+=c;
 }
 if(field||row.length){row.push(field);rows.push(row);}
 const [header,...body]=rows;return body.map(values=>Object.fromEntries(header.map((key,i)=>[key,values[i]??''])));
}

test('Weekly Review browser uses actual isolated PostgreSQL, with simulated sessions only',{timeout:360000},async t=>{
 await mkdir(artifacts,{recursive:true});
 const harness=await postgresBrowserHarness(),startedAt=Date.now();
 const browser=await chromium.launch({headless:true,executablePath:process.env.PM_TEST_CHROMIUM_EXECUTABLE}).catch(async (error:unknown)=>{
  await harness.close();
  throw error;
 });
 t.after(async()=>{try{await browser.close();}finally{await harness.close();}});
 const pageErrors:string[]=[],externalHosts=new Set<string>(),checks:string[]=[],pages:Page[]=[];
 async function actor(id:string){
 const context=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});
 await context.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await context.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port==='3105')await route.continue();
  else if(url.protocol==='data:'||url.protocol==='blob:')await route.continue();
  else {externalHosts.add(url.hostname);await route.abort('blockedbyclient');}
 });
  const page=await context.newPage();pages.push(page);page.on('pageerror',error=>pageErrors.push(error.message));
  await page.goto(harness.origin+'/__test/session/'+id);
  await expect(page.getByRole('region',{name:'Weekly project review'})).toBeVisible();
  return page;
 }
 function metric(page:Page,label:string){return page.locator('.project-review-metrics > div').filter({has:page.getByText(label,{exact:true})}).locator('dd');}
 async function dto(page:Page){
  await expect(page.getByRole('button',{name:'Download review CSV',exact:true})).toBeEnabled();
  const response=await page.request.get(harness.origin+'/api/project-review'+new URL(page.url()).search);
  assert.equal(response.status(),200);
  const data=await response.json() as ProjectReviewPage;
  assert.ok(Date.parse(data.latestStateCheckedAt)>=startedAt-1000,'Actual server check time, not a frozen fixture timestamp');
  await expect(metric(page,'Counted tasks')).toHaveText(String(data.facts.total));
  const hours=page.getByRole('region',{name:'Weekly review hours'});
  if(data.weeklyHours){for(const [label,value,count] of [['Plan',data.weeklyHours.plannedHours,data.weeklyHours.planEntryCount],['Actual',data.weeklyHours.actualHours,data.weeklyHours.actualEntryCount]] as const)await expect(hours.locator('dl > div').filter({has:page.getByText(label,{exact:true})}).locator('dd')).toHaveText(count?value+'h':'No entries');}
  else await expect(hours.getByText('FTE unavailable',{exact:true})).toBeVisible();
  if(data.outcomes!==null)await expect(page.locator('.project-review-outcomes li a')).toHaveText(data.outcomes.map(row=>row.title));
  else await expect(page.getByText('KPI unavailable',{exact:true})).toBeVisible();
  return data;
 }
 async function select(page:Page,key:'Project'|'Team',value:string){
  await page.locator('.project-review-controls select').nth(key==='Team'?0:1).selectOption(value);
  if(key==='Team'){await expect(page.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();await page.locator('.project-review-controls select').nth(1).selectOption('cross');}
  return dto(page);
 }
 async function week(page:Page,value:string){await page.getByLabel('FTE week starting Monday',{exact:true}).fill(value);return dto(page);}
 async function refresh(page:Page){
  const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/bootstrap');
  await page.getByRole('button',{name:'Refresh',exact:true}).click();await response;
 }
 async function csv(page:Page,label:string){
  const pending=page.waitForEvent('download');await page.getByRole('button',{name:'Download review CSV',exact:true}).click();
  const download=await pending,path=join(artifacts,label+'.csv');await download.saveAs(path);
  const text=await readFile(path,'utf8');return {text,rows:csvRows(text)};
 }
 let admin:Page,alice:Page,charlie:Page;
 try{
  await t.test('Admin, Team PM and Member read scoped facts and real PM/FTE/KPI sources',async()=>{
   admin=await actor('pm');const all=await dto(admin);
   assert.equal(all.facts.total,6);assert.deepEqual(all.weeklyHours,{plannedHours:28,actualHours:11,planEntryCount:2,actualEntryCount:2});
   assert.deepEqual(all.outcomes?.map(row=>row.id),[1,2]);assert.ok(all.items.some(row=>row.sourceKind==='PROJECT_PLAN'));
   await expect(admin.getByRole('region',{name:'Source checks'}).locator('time')).toHaveCount(3);
   charlie=await actor('charlie');const team=await dto(charlie);
   assert.equal(team.facts.total,5);assert.equal(team.items.find(row=>row.sourceId==='review')?.canAct,true);
   assert.ok(team.items.some(row=>row.sourceKind==='PROJECT_PLAN'));
   assert.ok(team.items.some(row=>row.sourceKind==='FTE'&&row.requesterName==='FTE requester [SIMULATED TEST]'));
   alice=await actor('alice');const member=await dto(alice);
   assert.equal(member.facts.total,5);assert.deepEqual(member.outcomes?.map(row=>row.id),[1]);
   assert.equal(member.project.ownerName,undefined);assert.ok(!member.items.some(row=>row.sourceKind==='PROJECT_PLAN'));
   await expect(alice.locator('.project-review-controls select').nth(0).locator('option')).toHaveCount(2);
   const text=await alice.locator('.project-review-workspace').innerText();
   assert.doesNotMatch(text,/HIDDEN|PRIVATE|bob \[SIMULATED TEST\]/);
   await expect(alice.locator('.project-review-controls select').nth(1).locator('option[value="hidden"]')).toHaveCount(0);
   await admin.screenshot({path:join(artifacts,'admin-1440.png'),fullPage:true});
   await alice.screenshot({path:join(artifacts,'member-1440.png'),fullPage:true});
   checks.push('Admin / Team PM / Member: actual PostgreSQL scoped facts, KPI links, source check times');
  });
  await t.test('Team and FTE week filters change hours without rebuilding historical task state',async()=>{
   let data=await select(admin,'Team',A);assert.equal(data.facts.total,5);assert.equal(data.weeklyHours?.plannedHours,8);
   data=await week(admin,'2026-09-07');assert.equal(data.weeklyHours?.plannedHours,10);assert.equal(data.weeklyHours?.actualHours,7);
   assert.equal(data.facts.blocked,1);
   data=await week(admin,'2026-09-21');assert.deepEqual(data.weeklyHours,{plannedHours:0,actualHours:0,planEntryCount:0,actualEntryCount:0});
   await expect(admin.getByText('No Plan or Actual entries recorded this week',{exact:true})).toBeVisible();
   await week(admin,'2026-09-14');data=await select(admin,'Team',B);
   assert.equal(data.facts.total,1);assert.equal(data.weeklyHours?.plannedHours,20);assert.deepEqual(data.outcomes?.map(row=>row.id),[2]);
   await select(admin,'Team','');
   checks.push('Team filter; prior week and empty week; latest task facts retained');
  });
  await t.test('Owner choices and task queues preserve the actual Team A and Team B boundaries',async()=>{
   const actorUndatedTasks=(owner:string)=>owner==='alice'?['undated']:[];
   const scenarios=[{page:alice,team:A,owner:'alice',other:'bob',count:5},
    {page:await actor('bob'),team:B,owner:'bob',other:'alice',count:1}];
   for(const scenario of scenarios){
    const {page,team,owner,other,count}=scenario;
    const unfiltered=await select(page,'Team',team);
    assert.deepEqual(unfiltered.ownerOptions.map(option=>option.id),[owner]);
    const choice=page.getByRole('combobox',{name:'Owner',exact:true});
    await expect(choice.locator(`option[value="${other}"]`)).toHaveCount(0);
    await choice.selectOption(owner);
    await expect(page).toHaveURL(url=>url.searchParams.get('owner')===owner);
    const filtered=await dto(page);
    assert.equal(filtered.query.ownerId,owner);
    assert.equal(filtered.facts.total,count);
    assert.deepEqual(filtered.weeklyHours,unfiltered.weeklyHours);
    for(const [label,key,value,total] of [
     ['Open tasks','queue','open',filtered.facts.open],
     ['Done tasks','status','DONE',filtered.facts.done],
     ['Blocked tasks','status','BLOCKED',filtered.facts.blocked],
     ['Overdue tasks','queue','overdue',filtered.facts.overdue],
     ['Tasks in review','status','IN_REVIEW',filtered.facts.review],
     ['Open tasks without a due date','queue','unscheduled',filtered.facts.unscheduled],
    ] as const){
     const filters=new URLSearchParams({project:'cross',team,owner,[key]:value});
     await expect(metric(page,label)).toHaveText(String(total));
     const link=page.getByRole('link',{name:label,exact:true});
     if(total){
      await expect(link).toBeVisible();
      assert.deepEqual(Object.fromEntries(new URL((await link.getAttribute('href'))!,page.url()).searchParams),Object.fromEntries(filters));
     }else await expect(link).toHaveCount(0);
     const response=await page.request.get(harness.origin+'/api/tasks?'+filters);
     assert.equal(response.status(),200);
     const queue=await response.json() as TaskQueryPage;
     assert.equal(queue.total,total);
     assert.ok(queue.items.every(task=>task.ownerId===owner));
     if(value==='unscheduled')assert.deepEqual(queue.items.map(task=>task.id),actorUndatedTasks(owner));
    }
    const download=await csv(page,'owner-'+owner);
    const summary=download.rows.find(row=>row.source==='PM');
    assert.equal(summary?.taskUnscheduled,String(filtered.facts.unscheduled));
    assert.ok(download.rows.filter(row=>row.source!=='PM').every(row=>row.taskUnscheduled===''));
    await choice.selectOption('');
    await expect(page).toHaveURL(url=>!url.searchParams.has('owner'));
    assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),{project:'cross',team,weekStart:'2026-09-14'});
    assert.deepEqual((await dto(page)).facts,unfiltered.facts);
   }
   await alice.getByRole('combobox',{name:'Owner',exact:true}).selectOption('alice');
   await expect(alice).toHaveURL(url=>url.searchParams.get('owner')==='alice');
   const reviewUrl=alice.url();
   for(const [label,key,value,ids] of [
    ['Open tasks','queue','open',['blocked','review','returned','undated']],
    ['Done tasks','status','DONE',['done']],
    ['Open tasks without a due date','queue','unscheduled',['undated']],
   ] as const){
    const link=alice.getByRole('link',{name:label,exact:true});
    await expect(link).toBeVisible();
    const inScope=(url:URL)=>url.searchParams.get(key)===value&&url.searchParams.get('project')==='cross'&&
     url.searchParams.get('team')===A&&url.searchParams.get('owner')==='alice';
    const listed=alice.waitForResponse(response=>{
     const url=new URL(response.url());
     return response.request().method()==='GET'&&url.pathname==='/api/tasks'&&inScope(url);
    });
    await link.click();
    await expect(alice).toHaveURL(url=>url.pathname==='/tasks'&&inScope(url));
    const taskResponse=await listed;
    assert.equal(taskResponse.status(),200);
    const taskPage=await taskResponse.json() as TaskQueryPage;
    assert.equal(taskPage.total,ids.length);
    assert.deepEqual(taskPage.items.map(task=>task.id),ids);
    await expect(alice.locator('.result-count')).toHaveText(new RegExp('^'+ids.length+'\\s'));
    await expect(alice.getByRole('button',{name:'Sample task',exact:true})).toBeVisible();
    await expect(alice.getByRole('button',{name:'HIDDEN TASK',exact:true})).toHaveCount(0);
    if(value!=='unscheduled')await alice.goto(reviewUrl);
   }
   const deniedUrl=harness.origin+'/project-review?'+new URLSearchParams({project:'cross',team:A,weekStart:'2026-09-14',owner:'bob'});
   await alice.goto(deniedUrl);
   const denied=await alice.request.get(deniedUrl.replace('/project-review?','/api/project-review?'));
   assert.equal(denied.status(),403);
   assert.doesNotMatch(await denied.text(),/bob|HIDDEN|ownerOptions/);
   await expect(alice.getByRole('alert').getByText('You cannot view this review with the selected filters.',{exact:true})).toBeVisible();
   await expect(alice.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();
   const deniedChoice=alice.getByRole('combobox',{name:'Owner',exact:true});
   await expect(deniedChoice.getByRole('option',{name:'Owner unavailable in this scope',exact:true})).toHaveCount(1);
   await deniedChoice.selectOption('');
   await expect(alice).toHaveURL(url=>!url.searchParams.has('owner'));
   assert.equal((await dto(alice)).facts.total,5);
   await alice.goto(harness.origin+'/project-review?project=cross&weekStart=2026-09-14');await dto(alice);
   checks.push('Owner-scoped queue totals and exact links for both teams; hidden owner denied and clear retains scope');
  });
  await t.test('Empty and archived projects remain readable; archived actions are read only',async()=>{
   let data=await select(admin,'Project','empty');assert.equal(data.facts.total,0);assert.equal(data.items.length,0);
   await expect(admin.getByText('No items need attention',{exact:true})).toBeVisible();
   for(const label of ['Open tasks','Done tasks'])await expect(admin.getByRole('link',{name:label,exact:true})).toHaveCount(0);
   data=await select(admin,'Project','archived');assert.equal(data.project.archived,true);assert.ok(data.items.length>0);
   assert.ok(data.items.every(row=>row.canAct===false));await expect(admin.getByText('Archived project',{exact:true})).toBeVisible();
   await expect(admin.getByRole('button',{name:'Print review',exact:true})).toBeEnabled();
   await select(admin,'Project','cross');checks.push('Empty project; archived read and export with read-only actions');
  });
  await t.test('CSV and print use the permitted SQL-backed report, including individual source check times',async()=>{
   const data=await dto(alice),download=await csv(alice,'member-ready');
   assert.doesNotMatch(download.text,/HIDDEN|PRIVATE|bob|synthetic-test-|example\.invalid/);
   const pm=download.rows.find(row=>row.source==='PM'),fte=download.rows.find(row=>row.source==='FTE'),kpi=download.rows.find(row=>row.source==='KPI_SOURCE');
   assert.ok(pm);
   assert.deepEqual(Object.keys(pm),[
    'project','view','checkedAt','fteWeek','source','title','reason','owner','requester',
    'sourceDate','sourceStatus','sourceCheckedAt','plannedHours','actualHours','planEntryCount','actualEntryCount',
    'taskTotal','taskDone','taskOpen','taskBlocked','taskOverdue','taskReview','canAct','href','taskUnscheduled',
   ]);
   assert.equal(pm.taskTotal,'5');assert.equal(fte?.plannedHours,'8');assert.equal(fte?.actualHours,'2');
   assert.equal(pm?.sourceStatus,'ready');assert.ok(pm?.sourceCheckedAt);assert.ok(fte?.sourceCheckedAt);assert.ok(kpi?.sourceCheckedAt);
   assert.ok(download.rows.every(row=>row.checkedAt===download.rows[0].checkedAt));
   await alice.evaluate(()=>{(window as unknown as {testPrintCalls:number}).testPrintCalls=0;window.print=()=>{(window as unknown as {testPrintCalls:number}).testPrintCalls++;};});
   await alice.getByRole('button',{name:'Print review',exact:true}).click();
   assert.equal(await alice.evaluate(()=>(window as unknown as {testPrintCalls:number}).testPrintCalls),1);
   await alice.emulateMedia({media:'print'});await expect(alice.locator('.project-review-controls')).toBeHidden();
   await expect(alice.getByRole('region',{name:'Source checks'})).toBeVisible();
   assert.equal(await alice.getByRole('region',{name:'Source checks'}).locator('time').count(),3);
   await alice.pdf({path:join(artifacts,'member-print.pdf'),format:'A4',printBackground:true});
   await alice.screenshot({path:join(artifacts,'member-print.png'),fullPage:true});
   assert.equal(data.facts.total,5);await alice.emulateMedia({media:'screen'});
   await alice.setViewportSize({width:390,height:844});await alice.screenshot({path:join(artifacts,'member-390.png'),fullPage:true});await alice.setViewportSize({width:1440,height:1000});
   checks.push('Actual CSV download; print button and Chromium PDF; desktop and 390px member view');
  });
  await t.test('Current Team PM downgrade is reflected in the browser and CSV with the same session',async()=>{
   await harness.teamRole('charlie','TEAM_MEMBER');await refresh(charlie);
   const data=await dto(charlie);assert.ok(!data.items.some(row=>row.sourceKind==='PROJECT_PLAN'));
   assert.equal(data.items.find(row=>row.sourceId==='review')?.canAct,false);
   await expect(charlie.getByRole('heading',{name:'Submitted project plan',exact:true})).toHaveCount(0);
   const download=await csv(charlie,'team-pm-downgraded');
   assert.doesNotMatch(download.text,/Submitted project plan/);
   assert.ok(download.rows.filter(row=>row.title==='Review task').every(row=>row.canAct==='false'));
   await harness.teamRole('charlie','TEAM_PM');
   checks.push('Team PM to Member: same signed test session, fresh DB role; stale plan/action removed from UI/CSV');
  });
  await t.test('Current Admin demotion and membership revocation disable export and hide prior data',async()=>{
   await harness.adminRole(false);await refresh(admin);
   await expect(admin.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();
   await expect(admin.locator('.project-review-report')).toHaveCount(0);
   const denied=await admin.request.get(harness.origin+'/api/project-review?project=cross&weekStart=2026-09-14');assert.equal(denied.status(),404);
   assert.doesNotMatch(await denied.text(),/HIDDEN|PRIVATE|plannedHours|taskTotal/);
   await harness.adminRole(true);await refresh(admin);await dto(admin);
   await harness.memberTeamActive('alice',false);await refresh(alice);
   await expect(alice.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();await expect(alice.locator('.project-review-report')).toHaveCount(0);
   await harness.memberTeamActive('alice',true);await refresh(alice);await dto(alice);
   await alice.goto(harness.origin+'/project-review?project=cross&team='+B+'&weekStart=2026-09-14');
   await expect(alice.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();await expect(alice.locator('.project-review-report')).toHaveCount(0);
   const crossTeam=await alice.request.get(harness.origin+'/api/project-review?project=cross&team='+B+'&weekStart=2026-09-14');assert.equal(crossTeam.status(),403);
   assert.doesNotMatch(await crossTeam.text(),/HIDDEN|PRIVATE|plannedHours|taskTotal/);
   await alice.goto(harness.origin+'/project-review?project=cross&weekStart=2026-09-14');await dto(alice);
   checks.push('Admin demotion; membership revocation; forbidden Team URL: no prior report, export disabled');
  });
  await t.test('Real SQL errors yield PM partial results, unavailable hours, and successful Retry',async()=>{
   harness.sourceAvailability(false,false);await refresh(alice);const partial=await dto(alice);
   assert.equal(partial.facts.total,5);assert.equal(partial.sources.pm.status,'ready');assert.equal(partial.sources.fte.status,'unavailable');assert.equal(partial.sources.outcomes.status,'unavailable');
   assert.equal(partial.weeklyHours,null);assert.equal(partial.outcomes,null);
   await expect(alice.getByText('FTE unavailable',{exact:true})).toBeVisible();await expect(alice.getByText('KPI unavailable',{exact:true})).toBeVisible();
   const download=await csv(alice,'member-source-unavailable');
   const fte=download.rows.find(row=>row.source==='FTE');assert.equal(fte?.sourceStatus,'unavailable');assert.equal(fte?.plannedHours,'');assert.equal(fte?.actualHours,'');assert.ok(fte?.sourceCheckedAt);
   await alice.screenshot({path:join(artifacts,'member-source-unavailable.png'),fullPage:true});
   harness.sourceAvailability(true,true);await alice.getByRole('button',{name:'Retry FTE',exact:true}).click();
   await expect(alice.getByText('FTE unavailable',{exact:true})).toHaveCount(0);
   const recovered=await dto(alice);assert.equal(recovered.weeklyHours?.plannedHours,8);assert.equal(recovered.sources.outcomes.status,'ready');
   checks.push('Actual SQL division-by-zero in optional FTE/KPI reads; PM survives savepoint; blank unavailable CSV values; Retry recovers');
  });
  assert.ok(harness.metrics.reviewPmQueries>0);assert.ok(harness.metrics.reviewFteQueries>0);assert.ok(harness.metrics.kpiReads>0);
  assert.equal(harness.metrics.aggregateRequests,0,'Weekly Review must not fetch /api/data');
  assert.equal(harness.metrics.browserMutations,0,'No business mutations from browser/CSV/print');
  harness.assertEnvironmentIsolated();assert.deepEqual(pageErrors,[]);assert.equal(checks.length,8,'Every browser subtest must pass before evidence is marked complete');
  await writeFile(join(artifacts,'evidence.json'),JSON.stringify({checkedAt:new Date().toISOString(),database:'Actual isolated local PostgreSQL',identity:'Signed simulated sessions; synthetic fixtures only; no Google login',frontend:'Existing production Next build served from env-free test runtime',checks,metrics:harness.metrics,pageErrors,externalRequestsBlocked:[...externalHosts],productionRequests:0,connectorEnvironmentAbsent:true},null,2));
  console.log(JSON.stringify({browserArtifacts:artifacts,checks:checks.length,metrics:harness.metrics}));
 }catch(error){
  for(let i=0;i<pages.length;i++)await pages[i].screenshot({path:join(artifacts,'failure-'+i+'.png'),fullPage:true}).catch(()=>{});
  await writeFile(join(artifacts,'failure.json'),JSON.stringify({checks,pageErrors,metrics:harness.metrics,error:error instanceof Error?error.message:String(error)},null,2));throw error;
 }
});
