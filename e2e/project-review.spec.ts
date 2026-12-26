import {test,expect,type Locator,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {readFile} from 'node:fs/promises';
import {parseCsv} from '../src/domain/data-transfer';
import type {ProjectReviewPage} from '../src/domain/project-review';

const week='2026-09-14';

async function expectTouchTarget(control:Locator) {
 await expect.poll(()=>control.evaluateAll(elements=>{
  if(elements.length!==1)return 0;
  const element=elements[0];
  return getComputedStyle(element).visibility==='visible'?element.getBoundingClientRect().height:0;
 }),{timeout:5_000}).toBeGreaterThanOrEqual(44);
}
function reviewPage(id='fixture-project',partial=false):ProjectReviewPage {
 const checkedAt='2026-10-04T10:00:00.000Z';
 return {query:{projectId:id,weekStart:week},project:{id,title:'Fixture project '+id,archived:false,ownerId:'demo_pm',ownerName:'Pakkad · Demo PM'},weekStart:week,latestStateCheckedAt:checkedAt,
  ownerOptions:[{id:'demo_mali',name:'Mali · Demo'}],
  facts:{total:3,done:1,open:2,blocked:1,overdue:1,review:0,unscheduled:0,progress:33},weeklyHours:partial?null:{plannedHours:8,actualHours:2,planEntryCount:1,actualEntryCount:1},
  sources:{pm:{status:'ready',checkedAt},fte:{status:partial?'unavailable':'ready',checkedAt,window:{from:week,to:'2026-09-20'}},outcomes:{status:'ready',checkedAt}},outcomes:[],
  items:[{id:'task:fixture-blocked',sourceKind:'TASK',sourceId:'fixture-blocked',title:'Current blocked task',reasons:['BLOCKED','OVERDUE'],ownerId:'demo_mali',ownerName:'Mali · Demo',dueDate:'2026-10-03',canAct:false,href:'/tasks?task=fixture-blocked'}]
 };
}
async function login(page:Page,member='Pakkad · Demo PM',team?:string) {
 await page.addInitScript(()=>{if(!localStorage.getItem('pm-language'))localStorage.setItem('pm-language','en');});
 await page.goto('/project-review?'+new URLSearchParams({project:'fixture-project',weekStart:week,...(team?{team}:{})}));
 await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}
const review=(page:Page)=>page.getByRole('region',{name:'Weekly project review',exact:true});

test('meeting brief uses the signed-in demo report end to end without a model or a browser key',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/project-review?project=prj_allocation&weekStart='+week);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const brief=page.getByRole('region',{name:'Meeting brief',exact:true});
 const create=brief.getByRole('button',{name:'Create brief',exact:true});
 await expectTouchTarget(create);
 const incoming=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/project-review/brief');
 await create.click();
 const response=await incoming;
 expect(response.status()).toBe(200);
 expect(response.headers()['cache-control']).toBe('no-store');
 expect(await response.json()).toEqual({source:'local'});
 expect(response.request().headers().authorization).toBeUndefined();
 await expect(brief).toContainText('Local brief');
 await expect(brief).toContainText('Which blocker can the team remove first?');
 await expect(brief).not.toContainText('ARSA');
 await expect(brief.getByRole('button',{name:'Copy brief'})).toBeVisible();
 await brief.getByRole('button',{name:'Hide brief'}).click();
 await expect(create).toBeEnabled();
});

function outsideBriefApp(url:URL,origin:string){
 return (url.protocol==='https:'||url.protocol==='http:')&&url.origin!==origin;
}

test('meeting brief network guard checks the full app origin',()=>{
 const origin='http://localhost:3100';
 expect(outsideBriefApp(new URL('/api/project-review/brief',origin),origin)).toBe(false);
 expect(outsideBriefApp(new URL('data:text/plain,fixture'),origin)).toBe(false);
 for(const target of ['https://api.openai.com/v1/responses','https://example.invalid/api/project-review/brief',
  'http://localhost:3101/','https://localhost:3100/','http://localhost.example.invalid:3100/']){
  expect(outsideBriefApp(new URL(target),origin)).toBe(true);
 }
});

test('meeting brief is opt-in, shows scoped numbers, and switches to a local Thai brief on mobile',async({page,baseURL})=>{
 const snapshot=reviewPage();
 const sent:Array<{url:string;body:unknown;csrf:boolean}>=[];
 const origin=new URL('/',baseURL).origin;
 const externalMethods:string[]=[];
 const external=(url:URL)=>outsideBriefApp(url,origin);
 page.on('request',request=>{if(external(new URL(request.url())))externalMethods.push(request.method());});
 await page.route('**/api/project-review?*',route=>route.fulfill({json:snapshot}));
 await page.route('**/api/project-review/brief?*',route=>{
  const request=route.request();
  sent.push({url:request.url(),body:request.postDataJSON(),csrf:Boolean(request.headers()['x-csrf-token'])});
  return route.fulfill({json:sent.length===1?{source:'arsa',focus:'overdue',question:'Which deadline should we renegotiate first?'}:{source:'local'}});
 });
 // Playwright checks routes in reverse order. Refuse external traffic before matching any API mock.
 await page.route(external,route=>route.abort('blockedbyclient'));
 await login(page);
 const brief=page.getByRole('region',{name:'Meeting brief',exact:true});
 await expect(brief).toContainText('Only task counts');
 expect(sent).toEqual([]);
 await brief.getByRole('button',{name:'Create brief',exact:true}).press('Enter');
 await expect(brief).toContainText('1 of 3 complete · 2 open');
 await expect(brief).toContainText('8h planned · 2h recorded');
 await expect(brief).toContainText('Blocked 1 · Overdue 1 (tasks may overlap)');
 await expect(brief).toContainText('Which deadline should we renegotiate first?');
 await expect(brief).toContainText('ARSA');
 expect(sent).toEqual([{url:origin+'/api/project-review/brief?project=fixture-project&weekStart='+week,body:{language:'en',snapshot:'3/1/2/1/1/0/0'},csrf:true}]);
 await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{document.body.dataset.brief=value;}}});});
 await brief.getByRole('button',{name:'Copy brief'}).click();
 await expect(brief).toContainText('Copied');
 const copy=await page.locator('body').getAttribute('data-brief');
 expect(copy).toContain('tasks may overlap');
 expect(copy).toContain(week);expect(copy).toContain('ARSA');expect(copy).not.toContain('fixture-project');
 snapshot.weeklyHours=null;snapshot.sources.fte.status='unavailable';
 await showRefreshedThaiReview(page,snapshot);
 const thai=page.getByRole('region',{name:'สรุปสำหรับประชุม',exact:true});
 await expect(thai).not.toContainText('renegotiate');
 const create=thai.getByRole('button',{name:'สร้างสรุป',exact:true});
 await expectTouchTarget(create);await create.click();
 await expect(thai).toContainText('สรุปจากรายงาน');
 await expect(thai).toContainText('ไม่มีข้อมูล FTE');
 await expect(thai).toContainText('เสร็จแล้ว 1 จาก 3');
 expect(sent[1].body).toEqual({language:'th',snapshot:'3/1/2/1/1/0/0'});
 expect(await thai.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 expect((await new AxeBuilder({page}).include('.review-brief').analyze()).violations).toEqual([]);
 expect(externalMethods).toEqual([]);
});

test('meeting brief drops late answers across owner changes, handles outages and removes revoked data',async({page})=>{
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 let requests=0;
 await page.route('**/api/project-review?*',route=>{
  const snapshot=reviewPage();
  snapshot.query.ownerId=new URL(route.request().url()).searchParams.get('owner')??undefined;
  return route.fulfill({json:snapshot});
 });
 await page.route('**/api/project-review/brief?*',async route=>{
  requests++;
  if(requests===1){
   await pending;return route.fulfill({json:{source:'arsa',focus:'blocked',question:'Old scope question?'}});
  }
  if(requests===2)return route.fulfill({status:503,json:{error:{code:'UPSTREAM',message:'PRIVATE'}}});
  if(requests===3)return route.fulfill({status:409,json:{error:{code:'REVIEW_CHANGED',message:'PRIVATE'}}});
  return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'PRIVATE'}}});
 });
 await login(page);
 const brief=page.getByRole('region',{name:'Meeting brief',exact:true});
 const create=brief.getByRole('button',{name:'Create brief',exact:true});
 await create.click();await expect.poll(()=>requests).toBe(1);
 await expect(brief.getByRole('button')).toBeDisabled();
 await review(page).getByRole('combobox',{name:'Owner',exact:true}).selectOption('demo_mali');
 await expect(create).toBeEnabled();release();
 await create.click();await expect(brief).toContainText('Local brief');
 await expect(brief).not.toContainText('Old scope');await expect(brief).not.toContainText('PRIVATE');
 await brief.getByRole('button',{name:'Hide brief'}).click();
 await create.click();await expect(brief).toContainText('Task counts changed');
 await brief.getByRole('button',{name:'Refresh review'}).click();
 await create.click();await expect(brief).toHaveCount(0);
 await expect(review(page)).not.toContainText('Current blocked task');
 await expect(review(page)).not.toContainText('PRIVATE');
});

for(const {team,owner} of [{team:undefined,owner:true},{team:'team-fixture',owner:true},{team:'team-fixture',owner:false}]){
 const scenario=owner?'distinguishes owner tasks and visible '+(team?'team':'project')+' hours':'labels task and effort scope for team alone';
 test('meeting brief '+scenario+' on screen and clipboard',async({page})=>{
  const snapshot=reviewPage();
  snapshot.query.teamId=team;
  await page.route('**/api/project-review?*',route=>{
   snapshot.query.ownerId=new URL(route.request().url()).searchParams.get('owner')??undefined;
   return route.fulfill({json:snapshot});
  });
  await page.route('**/api/project-review/brief?*',route=>route.fulfill({json:{source:'local'}}));
  await login(page,'Pakkad · Demo PM',team);
  if(owner){
   await review(page).getByRole('combobox',{name:'Owner',exact:true}).selectOption('demo_mali');
   await expect(review(page).getByText('Tasks assigned to',{exact:false})).toBeVisible();
  }
  await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(value:string)=>{document.body.dataset.brief=value;}}});});
  for(const th of [false,true]){
   if(th)await showRefreshedThaiReview(page,snapshot);
   const brief=page.getByRole('region',{name:th?'สรุปสำหรับประชุม':'Meeting brief',exact:true});
   await brief.getByRole('button',{name:th?'สร้างสรุป':'Create brief',exact:true}).click();
   const scope=owner?(th?'งานล่าสุดของผู้รับผิดชอบที่เลือก':'Current tasks for the selected owner')
    :(th?'งานล่าสุดของทีมที่เลือก':'Current tasks for the selected team');
   const effort=th?(team?'ทุกงานที่ดูได้ในโปรเจกต์และทีมที่เลือก':'ทุกงานที่ดูได้ในโปรเจกต์นี้')
    :(team?'All visible project tasks for this team':'All visible tasks in this project');
   await expect(brief).toContainText(scope);
   await expect(brief).toContainText(effort);
   await brief.getByRole('button',{name:th?'คัดลอกสรุป':'Copy brief',exact:true}).click();
   await expect(brief).toContainText(th?'คัดลอกแล้ว':'Copied');
   const copy=await page.locator('body').getAttribute('data-brief');
   expect(copy).toContain(scope);
   expect(copy).toContain(effort);
   expect(copy).toContain(week);
   expect(copy).not.toMatch(/Mali|demo_mali|team-fixture|fixture-project/i);
   expect(await brief.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
 });
}

for(const late of [false,true]){
 test('meeting brief clears on workspace refresh when the previous reply arrives '+(late?'after':'before')+' a failed bootstrap',async({page})=>{
  const snapshot=reviewPage();
  await page.route('**/api/project-review?*',route=>route.fulfill({json:snapshot}));
  let releaseBrief!:()=>void,releaseBootstrap!:()=>void,calls=0;
  const waiting=new Promise<void>(resolve=>{releaseBrief=resolve;});
  const bootstrap=new Promise<void>(resolve=>{releaseBootstrap=resolve;});
  await page.route('**/api/project-review/brief?*',async route=>{
   if(++calls===1){
    await waiting;
    return route.fulfill({json:{source:'arsa',focus:'blocked',question:'Old question before refresh?'}});
   }
   return route.fulfill({json:{source:'local'}});
  });
  await login(page);
  const brief=page.getByRole('region',{name:'Meeting brief',exact:true});
  const create=brief.getByRole('button',{name:'Create brief',exact:true});
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await create.click();await expect.poll(()=>calls).toBe(1);
  await page.route('**/api/bootstrap',async route=>{
   await bootstrap;
   return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Refresh interrupted'}}});
  },{times:1});
  try{
   await Promise.all([page.waitForRequest('**/api/bootstrap'),refresh.click()]);
   await expect(refresh).toBeDisabled();
   if(!late)releaseBrief();
   await expect(brief).toHaveCount(0);
   releaseBootstrap();
   await expect(refresh).toBeEnabled();
   if(late)releaseBrief();
   await expect(create).toBeEnabled();
   await create.click();
   await expect(brief).toContainText('Local brief');
   await expect(brief).not.toContainText('Old question');
   expect(calls).toBe(2);
  }finally{releaseBootstrap();releaseBrief();}
 });
}

async function showRefreshedThaiReview(page:Page,snapshot:ProjectReviewPage) {
 await page.setViewportSize({width:320,height:844});
 // The previous report gets translated before the language-triggered refresh replaces it.
 snapshot.latestStateCheckedAt=new Date(Date.parse(snapshot.latestStateCheckedAt)+1000).toISOString();
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(page.locator('.project-review-windows time')).toHaveAttribute('datetime',snapshot.latestStateCheckedAt);
}

test('weekly review counts open the same scoped list with one link per active metric',async({page})=>{
 const snapshot=reviewPage(),team='MASTER_ORDER_ALLOCATION',owner='demo_mali';
 snapshot.query.teamId=team;
 await page.route('**/api/project-review?*',route=>{
  const ownerId=new URL(route.request().url()).searchParams.get('owner');
  return route.fulfill({json:ownerId?{...snapshot,query:{...snapshot.query,ownerId}}:snapshot});
 });
 await login(page,'Mali · Demo',team);
 const region=review(page);
 await region.getByRole('combobox',{name:'Owner',exact:true}).selectOption(owner);
 await expect(region.getByText('Tasks assigned to Mali · Demo',{exact:true})).toBeVisible();
 const metrics=page.locator('.project-review-metrics');
 const count=(label:string)=>metrics.locator('div').filter({has:page.getByText(label,{exact:true})}).locator('dd');
 const digitHit=(number:Locator)=>number.evaluate(el=>{
  const text=document.createRange();
  text.selectNodeContents(el);
  const box=text.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
  if(!box.width||!box.height)throw new Error('The task count is not visible');
  const target=document.elementFromPoint(x,y)?.closest('a');
  return {x,y,link:!target?'none':target===el.parentElement?.querySelector('a')?'own':'different'};
 });
 for(const [label,isLink] of [['Counted tasks',false],['Open tasks',true],['Done tasks',true],['Tasks in review',false]] as const){
  const number=count(label);
  await expect(number).toBeVisible();
  await expect(metrics.getByRole('link',{name:label,exact:true})).toHaveCount(isLink?1:0);
  await number.scrollIntoViewIfNeeded();
  expect((await digitHit(number)).link).toBe(isLink?'own':'none');
 }
 await showRefreshedThaiReview(page,snapshot);
 const number=count('งานที่ยังเปิด');
 await expect(number).toHaveText('2');
 await number.scrollIntoViewIfNeeded();
 const hit=await digitHit(number);
 expect(hit.link).toBe('own');
 const loaded=page.waitForRequest(request=>{
  const url=new URL(request.url());
  return request.method()==='GET'&&url.pathname==='/api/tasks'&&url.searchParams.get('queue')==='open';
 });
 await page.mouse.click(hit.x,hit.y);
 const expected={project:snapshot.project.id,team,owner,queue:'open'};
 await expect(page).toHaveURL(url=>url.pathname==='/tasks'&&url.searchParams.get('queue')==='open');
 expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(expected);
 const query=new URL((await loaded).url()).searchParams;
 for(const [key,value] of Object.entries(expected))expect(query.get(key)).toBe(value);
 expect(query.has('cursor')).toBe(false);
});

test('weekly review opens task queues with the review project and team filters',async({page})=>{
 const snapshot=reviewPage();
 snapshot.query.teamId='team-fixture';
 snapshot.facts.review=1;
 await page.route('**/api/project-review?*',route=>route.fulfill({json:snapshot}));
 let commands=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')commands++;});
 await login(page,'Mali · Demo',snapshot.query.teamId);
 const region=review(page);
 for(const [label,parameter,value] of [
  ['Open tasks','queue','open'],
  ['Done tasks','status','DONE'],
  ['Blocked tasks','status','BLOCKED'],
  ['Overdue tasks','queue','overdue'],
  ['Tasks in review','status','IN_REVIEW'],
 ]){
  const link=region.getByRole('link',{name:label,exact:true});
  await expect(link).toBeVisible();
  const target=new URL((await link.getAttribute('href'))!,page.url());
  expect(target.pathname).toBe('/tasks');
  expect(Object.fromEntries(target.searchParams)).toEqual({project:snapshot.project.id,team:'team-fixture',[parameter]:value});
 }
 await showRefreshedThaiReview(page,snapshot);
 const overdue=page.getByRole('region',{name:'ทบทวนโปรเจกต์รายสัปดาห์'}).getByRole('link',{name:'เกินกำหนด',exact:true});
 await expect(overdue).toBeVisible();
 await expectTouchTarget(overdue);
 await overdue.focus();
 const filteredRead=page.waitForRequest(request=>{
  const url=new URL(request.url());
  return request.method()==='GET'&&url.pathname==='/api/tasks'&&url.searchParams.get('queue')==='overdue';
 });
 await page.keyboard.press('Enter');
 await expect(page).toHaveURL(/\/tasks\?/);
 const filters=new URL((await filteredRead).url()).searchParams;
 expect(filters.get('project')).toBe(snapshot.project.id);
 expect(filters.get('team')).toBe(snapshot.query.teamId);
 expect(commands).toBe(0);
});

for(const [label,thaiLabel,key,value] of [
 ['Open tasks','งานที่ยังเปิด','queue','open'],
 ['Done tasks','งานเสร็จ','status','DONE'],
] as const)test(`weekly review opens ${label} by keyboard with all filters on a narrow screen`,async({page})=>{
 const team='MASTER_ORDER_ALLOCATION',owner='demo_mali',snapshot=reviewPage();
 snapshot.query.teamId=team;
 await page.route('**/api/project-review?*',route=>{
  const scoped=new URL(route.request().url()).searchParams.get('owner')===owner;
  return route.fulfill({json:scoped?{...snapshot,query:{...snapshot.query,ownerId:owner}}:snapshot});
 });
 await login(page,'Mali · Demo',team);
 const region=review(page);
 await region.getByRole('combobox',{name:'Owner',exact:true}).selectOption(owner);
 await expect(region.getByText('Tasks assigned to Mali · Demo',{exact:true})).toBeVisible();
 const expected={project:snapshot.project.id,team,owner,[key]:value};
 const englishLink=region.getByRole('link',{name:label,exact:true});
 await expect(englishLink).toBeVisible();
 const href=await englishLink.getAttribute('href');
 expect(Object.fromEntries(new URL(href!,page.url()).searchParams)).toEqual(expected);
 await showRefreshedThaiReview(page,snapshot);
 const link=page.getByRole('region',{name:'ทบทวนโปรเจกต์รายสัปดาห์',exact:true}).getByRole('link',{name:thaiLabel,exact:true});
 await expectTouchTarget(link);
 await link.focus();
 await expect(link).toBeFocused();
 const read=page.waitForRequest(request=>{
  const url=new URL(request.url());
  return request.method()==='GET'&&url.pathname==='/api/tasks'&&url.searchParams.get(key)===value;
 });
 await page.keyboard.press('Enter');
 await expect(page).toHaveURL(url=>url.pathname==='/tasks'&&url.searchParams.get(key)===value);
 expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(expected);
 const filters=new URL((await read).url()).searchParams;
 for(const [param,setting] of Object.entries(expected))expect(filters.get(param)).toBe(setting);
 expect(filters.has(key==='queue'?'status':'queue')).toBe(false);
 expect(filters.has('cursor')).toBe(false);
});

test('owner scope follows all review queues and can be cleared with a Thai keyboard at 320px',async({page})=>{
 const team='MASTER_ORDER_ALLOCATION',ownerId='demo_mali';
 const all=reviewPage();
 all.query.teamId=team;
 const scoped:ProjectReviewPage={...all,query:{...all.query,ownerId},facts:{total:2,done:0,open:2,blocked:1,overdue:1,review:1,unscheduled:1,progress:0}};
 let releaseOwner!:()=>void;
 const ownerReady=new Promise<void>(resolve=>{releaseOwner=resolve;});
 await page.route('**/api/project-review?*',async route=>{
  const owner=new URL(route.request().url()).searchParams.get('owner');
  if(owner===ownerId)await ownerReady;
  return route.fulfill({json:owner===ownerId?scoped:all});
 });
 let commands=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')commands++;});
 await login(page,'Mali · Demo',team);
 const english=review(page),owner=english.getByRole('combobox',{name:'Owner',exact:true});
 await expect(owner.getByRole('option',{name:'All owners',exact:true})).toHaveCount(1);
 await expect(english.getByRole('button',{name:'Print review',exact:true})).toBeEnabled();
 await owner.selectOption(ownerId);
 await expect(english.getByRole('link',{name:'Blocked tasks',exact:true})).toHaveCount(0);
 await expect(english.getByRole('button',{name:'Print review',exact:true})).toBeDisabled();
 releaseOwner();
 await expect(english.getByText('Tasks assigned to Mali · Demo',{exact:true})).toBeVisible();
 await expect(english.getByRole('link',{name:'Done tasks',exact:true})).toHaveCount(0);
 await expect(english.getByRole('link',{name:'Counted tasks',exact:true})).toHaveCount(0);
 for(const [label,parameter,value] of [['Open tasks','queue','open'],['Blocked tasks','status','BLOCKED'],['Overdue tasks','queue','overdue'],['Tasks in review','status','IN_REVIEW'],['Open tasks without a due date','queue','unscheduled']]){
  const link=english.getByRole('link',{name:label,exact:true});
  await expect(link).toBeVisible();
  const target=new URL((await link.getAttribute('href'))!,page.url());
  expect(target.pathname).toBe('/tasks');
  expect(Object.fromEntries(target.searchParams)).toEqual({project:all.project.id,team,owner:ownerId,[parameter]:value});
 }
 await showRefreshedThaiReview(page,scoped);
 const thai=page.getByRole('region',{name:'ทบทวนโปรเจกต์รายสัปดาห์',exact:true});
 const thaiOwner=thai.getByRole('combobox',{name:'ผู้รับผิดชอบ',exact:true});
 await expect(thaiOwner.getByRole('option',{name:'ผู้รับผิดชอบทั้งหมด',exact:true})).toHaveCount(1);
 await expectTouchTarget(thaiOwner);
 const accessibility=await new AxeBuilder({page}).include('.project-review-owner-select').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
 expect(accessibility.violations).toEqual([]);
 await thaiOwner.focus();
 await expect(thaiOwner).toBeFocused();
 await thaiOwner.press('Home');
 await expect(page).toHaveURL(url=>!url.searchParams.has('owner'));
 expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({project:all.project.id,team,weekStart:week});
 await expect(thai.getByLabel('สัปดาห์ FTE เริ่มวันจันทร์')).toHaveValue(week);
 await expect(thai.getByRole('link',{name:'ติดปัญหา',exact:true})).toBeVisible();
 await expect(thai.getByRole('link',{name:'รอการตรวจ',exact:true})).toHaveCount(0);
 await expect(thaiOwner).toBeFocused();
 await thaiOwner.press('ArrowDown');
 await expect(page).toHaveURL(url=>url.searchParams.get('owner')===ownerId);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 const undated=thai.getByRole('link',{name:'งานเปิดที่ยังไม่มีกำหนดส่ง',exact:true});
 await expect(undated).toHaveAttribute('href',/owner=demo_mali/);
 await expectTouchTarget(undated);
 const csvDownload=page.waitForEvent('download');
 await thai.getByRole('button',{name:'ดาวน์โหลดรายงาน CSV',exact:true}).click();
 const csvFile=await csvDownload;
 const csvRows=parseCsv(await readFile((await csvFile.path())!,'utf8'));
 expect(csvRows[0]).toMatchObject({source:'PM',view:'ข้อมูลล่าสุด',owner:'Mali · Demo',taskUnscheduled:'1'});
 const queueRead=page.waitForRequest(request=>{
  const url=new URL(request.url());
  return request.method()==='GET'&&url.pathname==='/api/tasks'&&url.searchParams.get('queue')==='unscheduled';
 });
 await undated.press('Enter');
 await expect(page).toHaveURL(/\/tasks\?/);
 const filters=new URL((await queueRead).url()).searchParams;
 expect(filters.get('owner')).toBe(ownerId);
 expect(filters.get('project')).toBe(all.project.id);
 expect(filters.get('team')).toBe(team);
 await expect(page.getByRole('button',{name:'ล้าง คิวงาน: งานเปิดที่ยังไม่มีกำหนดส่ง',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'ตัวกรอง',exact:true}).click();
 const taskQueue=page.getByRole('combobox',{name:'คิวงาน',exact:true});
 await expect(taskQueue).toHaveValue('unscheduled');
 await expectTouchTarget(taskQueue);
 await taskQueue.selectOption('');
 await expect(page).toHaveURL(url=>!url.searchParams.has('queue')&&url.searchParams.get('project')===all.project.id&&url.searchParams.get('team')===team&&url.searchParams.get('owner')===ownerId);
 await taskQueue.selectOption('unscheduled');
 await expect(taskQueue).toHaveValue('unscheduled');
 await expect(page).toHaveURL(url=>url.searchParams.get('queue')==='unscheduled');
 expect(commands).toBe(0);
});

test('latest-state review separates the past FTE week, permitted source links and user-only print/download',async({page})=>{
 let commands=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')commands++;});
 await page.route('**/api/project-review?*',route=>route.fulfill({json:reviewPage()}));
 await login(page,'Mali · Demo');const region=review(page);
 await expect(region.getByText('Latest state checked at',{exact:true})).toBeVisible();
 await expect(region.getByText('FTE week',{exact:true})).toBeVisible();await expect(region).toContainText(week);
 await expect(region.getByRole('link',{name:'Tasks in review',exact:true})).toHaveCount(0);
 await expect(region.getByRole('link',{name:'Overdue tasks',exact:true})).toHaveAttribute('href','/tasks?project=fixture-project&queue=overdue');
 const item=region.getByRole('article');await expect(item).toContainText('Blocked');await expect(item).toContainText('Past due date');await expect(item).toContainText('Read only');
 await expect(item.getByRole('link',{name:'Open source',exact:true})).toHaveAttribute('href','/tasks?task=fixture-blocked');
 await page.evaluate(()=>{
  const browser=window as Window&{__printCount:number};
  browser.__printCount=0;
  window.print=()=>{browser.__printCount++;};
 });
 await region.getByRole('button',{name:'Print review',exact:true}).click();
 expect(await page.evaluate(()=>(window as Window&{__printCount:number}).__printCount)).toBe(1);
 const download=page.waitForEvent('download');await region.getByRole('button',{name:'Download review CSV',exact:true}).click();
 const file=await download,content=await readFile((await file.path())!,'utf8');
 expect(parseCsv(content)[0]).toMatchObject({source:'PM',view:'Latest state',taskUnscheduled:'0'});
 expect(content).toContain('Latest state');expect(content).toContain(week);expect(content).toContain('2026-10-04T10:00:00.000Z');expect(content).toContain('Current blocked task');expect(content).not.toContain('PRIVATE');
 expect(commands).toBe(0);
});

test('loading, partial source failure and Retry keep successful facts distinct from empty data',async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/project-review?*',async route=>{await gate;return route.fulfill({json:reviewPage('fixture-project',true)});});
 await login(page);const region=review(page);
 await expect(region.getByRole('status')).toContainText('Loading review');await expect(region.getByRole('button',{name:'Print review',exact:true})).toBeDisabled();
 release();await expect(region).toContainText('Current blocked task');await expect(region).toContainText('FTE unavailable');await expect(region.getByLabel('Weekly review hours')).not.toContainText('0h');
 await page.unroute('**/api/project-review?*');
 let retryRelease!:()=>void;const retryGate=new Promise<void>(resolve=>{retryRelease=resolve;});
 await page.route('**/api/project-review?*',async route=>{await retryGate;return route.fulfill({json:reviewPage()});});
 await region.getByRole('button',{name:'Retry FTE',exact:true}).click();await expect(region).toContainText('Current blocked task');retryRelease();
 await expect(region.getByLabel('Weekly review hours')).toContainText('8h');await expect(region.getByLabel('Weekly review hours')).toContainText('2h');
});

test('an access denial removes the prior owner name and report without dropping the other filters',async({page})=>{
 const team='MASTER_ORDER_ALLOCATION',ownerId='demo_mali';
 const snapshot=reviewPage('fixture-project',true);
 snapshot.query.teamId=team;
 let denyOwner=false;
 await page.route('**/api/project-review?*',route=>{
  const owner=new URL(route.request().url()).searchParams.get('owner');
  if(denyOwner&&owner)return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'Review scope is unavailable'}}});
  return route.fulfill({json:{...snapshot,query:{...snapshot.query,...(owner?{ownerId:owner}:{})}}});
 });
 await login(page,'Mali · Demo',team);
 const region=review(page),owner=region.getByRole('combobox',{name:'Owner',exact:true});
 await owner.selectOption(ownerId);
 await expect(region.getByText('Tasks assigned to Mali · Demo',{exact:true})).toBeVisible();
 await expect(owner.getByRole('option',{name:'Mali · Demo',exact:true})).toHaveCount(1);
 denyOwner=true;
 await region.getByRole('button',{name:'Retry FTE',exact:true}).click();
 const denied=region.getByRole('alert');
 await expect(denied.getByText('You cannot view this review with the selected filters.',{exact:true})).toBeVisible();
 await expect(denied).not.toContainText('Review scope is unavailable');
 await expect(owner.getByRole('option',{name:'Mali · Demo',exact:true})).toHaveCount(0);
 await expect(region.getByText('Current blocked task',{exact:true})).toHaveCount(0);
 await expect(region.getByRole('button',{name:'Print review',exact:true})).toBeDisabled();
 await expect(owner).toHaveValue(ownerId);
 await expect(owner.getByRole('option',{name:'Owner unavailable in this scope',exact:true})).toHaveCount(1);
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 const thai=page.getByRole('region',{name:'ทบทวนโปรเจกต์รายสัปดาห์',exact:true});
 await expect(thai.getByRole('alert').getByText('คุณไม่มีสิทธิ์ดูรายงานนี้ตามตัวกรองที่เลือก',{exact:true})).toBeVisible();
 const thaiOwner=thai.getByRole('combobox',{name:'ผู้รับผิดชอบ',exact:true});
 await expect(thaiOwner.getByRole('option',{name:'ไม่มีผู้รับผิดชอบในขอบเขตนี้',exact:true})).toHaveCount(1);
 await thaiOwner.selectOption('');
 await expect(page).toHaveURL(url=>!url.searchParams.has('owner'));
 expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({project:snapshot.project.id,team,weekStart:week});
 await expect(thai.getByRole('button',{name:'พิมพ์รายงาน',exact:true})).toBeEnabled();
});

test('all-failed reads offer Retry and empty review is shown only after a successful response',async({page})=>{
 await page.route('**/api/project-review?*',route=>route.fulfill({status:503,json:{error:{code:'DEPENDENCY_UNAVAILABLE',message:'Review temporarily unavailable'}}}));
 await login(page);const region=review(page);
 await expect(region.getByRole('alert')).toContainText('Review temporarily unavailable');await expect(region.getByRole('heading',{name:'No items need attention',exact:true})).toHaveCount(0);
 await expect(region.getByRole('button',{name:'Download review CSV',exact:true})).toBeDisabled();
 await page.unroute('**/api/project-review?*');const empty=reviewPage();empty.items=[];empty.facts={total:0,done:0,open:0,blocked:0,overdue:0,review:0,unscheduled:0,progress:null};empty.weeklyHours={plannedHours:0,actualHours:0,planEntryCount:0,actualEntryCount:0};
 await page.route('**/api/project-review?*',route=>route.fulfill({json:empty}));await region.getByRole('button',{name:'Retry review',exact:true}).click();
 await expect(region.getByRole('heading',{name:'No items need attention',exact:true})).toBeVisible();await expect(region).toContainText('No Plan or Actual entries recorded this week');
});

test('mobile Thai review, keyboard disclosure, reload and back keep selected week without writes',async({page})=>{
 await page.setViewportSize({width:390,height:844});let writes=0;
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')writes++;});
 await page.route('**/api/project-review?*',route=>{const url=new URL(route.request().url()),value=reviewPage();value.weekStart=url.searchParams.get('weekStart')!;value.query.weekStart=value.weekStart;value.sources.fte.window={from:value.weekStart,to:value.weekStart};return route.fulfill({json:value});});
 await login(page);await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 const region=page.getByRole('region',{name:'ทบทวนโปรเจกต์รายสัปดาห์',exact:true});await expect(region).toContainText('ข้อมูลล่าสุด ณ เวลาตรวจ');
 await region.getByLabel('สัปดาห์ FTE เริ่มวันจันทร์').fill('2026-09-21');await expect(page).toHaveURL(/weekStart=2026-09-21/);
 await page.reload();await expect(region).toContainText('2026-09-21');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.goto('/projects');await page.goBack();await expect(page).toHaveURL(/weekStart=2026-09-21/);await expect(region).toBeVisible();expect(writes).toBe(0);
});

test('superseded project responses never render old facts or enable an old export',async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/project-review?*',async route=>{
  const url=new URL(route.request().url()),id=url.searchParams.get('project')!;
  if(id==='slow-project')await gate;
  return route.fulfill({json:reviewPage(id)});
 });
 await login(page);await expect(review(page)).toContainText('Fixture project fixture-project');
 await page.evaluate(()=>window.history.pushState(null,'','/project-review?project=slow-project&weekStart=2026-09-14'));
 await expect(review(page).getByRole('button',{name:'Print review',exact:true})).toBeDisabled();
 await page.evaluate(()=>window.history.pushState(null,'','/project-review?project=new-project&weekStart=2026-09-14'));
 await expect(review(page)).toContainText('Fixture project new-project');release();
 await expect(review(page)).not.toContainText('Fixture project slow-project');
});

test('Projects entry reads the real local memory review without aggregate reads or business writes',async({page})=>{
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/projects');await page.getByRole('button',{name:/Mali · Demo/}).click();
 const card=page.locator('.project-card').first(),title=await card.getByRole('heading').first().innerText();
 let aggregates=0,commands=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/commands')commands++;});
 await page.route('**/api/data',route=>{aggregates++;return route.abort();});
 await card.getByRole('link',{name:'Weekly review',exact:true}).click();
 const region=review(page);await expect(region.getByRole('heading',{name:title,exact:true})).toBeVisible();
 await expect(region.getByRole('button',{name:'Print review',exact:true})).toBeEnabled();
 await region.getByLabel('FTE week starting Monday').fill(week);await expect(region).toContainText(week);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();await expect(region.getByRole('button',{name:'Download review CSV',exact:true})).toBeEnabled();
 expect(aggregates).toBe(0);expect(commands).toBe(0);
});

test('print retains every source status and independent check time when optional sources fail',async({page},testInfo)=>{
 const partial=reviewPage('fixture-project',true);
 partial.sources.fte.checkedAt='2026-10-04T10:03:00.000Z';
 partial.sources.outcomes={status:'unavailable',checkedAt:'2026-10-04T10:07:00.000Z'};partial.outcomes=null;
 await page.route('**/api/project-review?*',route=>route.fulfill({json:partial}));await login(page);
 const checks=review(page).getByRole('region',{name:'Source checks',exact:true});
 await expect(checks).toBeVisible();await expect(checks.getByText('Unavailable',{exact:true})).toHaveCount(2);
 for(const source of Object.values(partial.sources))await expect(checks.locator(`time[datetime="${source.checkedAt}"]`)).toBeVisible();
 await page.setViewportSize({width:320,height:844});await page.emulateMedia({media:'print'});
 await expect(review(page).locator('.project-review-controls')).not.toBeVisible();await expect(page.locator('.mobile-topbar')).not.toBeVisible();
 await expect(checks).toBeVisible();await expect(checks.getByText('Unavailable',{exact:true})).toHaveCount(2);
 await expect(review(page).getByText('Current blocked task',{exact:true})).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('review-print-partial-en.png'),fullPage:true});
});

test('review starts the filtered task read after bootstrap and before context resolves',async({page})=>{
 await page.route('**/api/project-review?*',route=>route.fulfill({json:reviewPage()}));
 await login(page);
 const link=review(page).getByRole('link',{name:'Open tasks',exact:true});
 await expect(link).toBeVisible();

 const requests:string[]=[];
 let releaseContext!:()=>void;
 const held=new Promise<void>(resolve=>{releaseContext=resolve;});
 await page.route('**/api/task-context',async route=>{
  requests.push('context');
  await held;
  await route.continue();
 });
 await page.route('**/api/tasks?*',route=>{
  requests.push('tasks');
  return route.fulfill({json:{items:[],total:0,nextCursor:null}});
 });
 try{
  const [bootstrap,firstPage]=await Promise.all([
   page.waitForResponse('**/api/bootstrap'),
   page.waitForResponse('**/api/tasks?*',{timeout:10000}),
   link.click()
  ]);
  expect(bootstrap.status()).toBe(200);
  expect(Object.fromEntries(new URL(firstPage.url()).searchParams)).toEqual({
   project:'fixture-project',queue:'open',limit:'50',sort:'due'
  });
  await expect(page.getByTestId('route-data-state')).toBeVisible();
  await expect(page.locator('.result-count')).toHaveCount(0);
 }finally{releaseContext();}
 await expect(page.locator('.result-count')).toHaveText(/^0\s/);
 expect(requests.sort()).toEqual(['context','tasks']);
});

test('review discards early task results if context fails and reads again on retry',async({page})=>{
 await page.route('**/api/project-review?*',route=>route.fulfill({json:reviewPage()}));
 await login(page);
 const link=review(page).getByRole('link',{name:'Done tasks',exact:true});
 await expect(link).toBeVisible();
 let count=0,deny!:()=>void;
 const held=new Promise<void>(resolve=>{deny=resolve;});
 await page.route('**/api/tasks?*',route=>{
  count++;
  return route.fulfill({json:{items:[],total:count===1?91:0,nextCursor:null}});
 });
 await page.route('**/api/task-context',async route=>{
  await held;
  await route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Context unavailable'}}});
 },{times:1});
 try{
  const [early]=await Promise.all([page.waitForResponse('**/api/tasks?*',{timeout:10000}),link.click()]);
  expect(new URL(early.url()).searchParams.get('status')).toBe('DONE');
  expect((await early.json()).total).toBe(91);
 }finally{deny();}
 const recovery=page.getByTestId('route-data-state');
 await expect(recovery).toContainText('Context unavailable');
 await expect(page.locator('.result-count')).toHaveCount(0);
 await recovery.getByRole('button',{name:'Retry'}).click();
 await expect.poll(()=>count).toBe(2);
 await expect(page.locator('.result-count')).toHaveText(/^0\s/);
});

test('review does not request the task list when bootstrap denies access',async({page})=>{
 await page.route('**/api/project-review?*',route=>route.fulfill({json:reviewPage()}));
 await login(page);
 const link=review(page).getByRole('link',{name:'Open tasks',exact:true});
 await expect(link).toBeVisible();
 const reads:string[]=[];
 page.on('request',request=>{
  const path=new URL(request.url()).pathname;
  if(path==='/api/tasks'||path==='/api/task-context')reads.push(path);
 });
 await page.route('**/api/bootstrap',route=>route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'Review access denied'}}}));
 await link.click();
 await expect(page.getByText('Review access denied',{exact:true})).toBeVisible();
 await expect(page.locator('.result-count')).toHaveCount(0);
 expect(reads).toEqual([]);
});

test('saved English starts one bootstrap and an explicit language switch refreshes the review',async({page})=>{
 const snapshot=reviewPage();
 await page.route('**/api/project-review?*',route=>route.fulfill({json:snapshot}));
 await login(page);
 await expect(page.locator('.project-review-windows time')).toHaveAttribute('datetime',snapshot.latestStateCheckedAt);
 const bootstrapCount=()=>page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>new URL(entry.name).pathname==='/api/bootstrap').length);
 await page.reload();
 await expect(page.locator('.project-review-windows time')).toHaveAttribute('datetime',snapshot.latestStateCheckedAt);
 expect(await bootstrapCount()).toBe(1);
 await showRefreshedThaiReview(page,snapshot);
 expect(await bootstrapCount()).toBe(2);
 await page.reload();
 await expect(page.locator('html')).toHaveAttribute('lang','th');
 await expect(page.locator('.project-review-windows time')).toHaveAttribute('datetime',snapshot.latestStateCheckedAt);
 expect(await bootstrapCount()).toBe(1);
});
