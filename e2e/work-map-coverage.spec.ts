import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

declare global {interface Window {__mapFrames:string[]}}
type Scenario='partial'|'unmapped'|'empty'|'missing-page'|'more'|'error'|'hold'|'many';
const task=(id:string,workstream:string)=>({id,title:'Synthetic '+id,description:'',workstream,projectId:'prj_q4',ownerId:'demo_pm',priority:'NORMAL',plannedStartDate:'',dueDate:'2026-11-20',status:'IN_PROGRESS',requiresReview:false,workType:'PROJECT',estimatedHours:1,version:1,createdBy:'demo_pm',createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z'});

async function setup(page:Page,language:'en'|'th',initial:Scenario){
 const base=new URL(test.info().project.use.baseURL as string),denied:string[]=[];let scenario=initial,arrived!:()=>void,release!:()=>void;
 const heldRequest=new Promise<void>(resolve=>{arrived=resolve;}),hold=new Promise<void>(resolve=>{release=resolve;});
 if(base.protocol!=='http:'||!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Synthetic loopback required');
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.addInitScript(language=>{localStorage.setItem('pm-language',language);window.__mapFrames=[];const observer=new MutationObserver(records=>{for(const record of records)for(const node of [...record.addedNodes,...record.removedNodes])if(node.textContent)window.__mapFrames.push(node.textContent);});document.addEventListener('DOMContentLoaded',()=>observer.observe(document.body,{subtree:true,childList:true,characterData:true}));const fetchOriginal=window.fetch.bind(window);window.fetch=(input,init)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);if(url.pathname!=='/api/tasks')return fetchOriginal(input,init);const options={...init};delete options.signal;return fetchOriginal(input,options);};},language);
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>{const request=route.request(),url=new URL(request.url());if(url.origin===base.origin&&(request.method()==='GET'||request.method()==='POST'&&request.url().includes('/api/auth/demo')))return route.fallback();denied.push(request.method()+' '+url.pathname);return route.abort();});
 await page.route('**/api/tasks?*',async route=>{
  const request=route.request(),url=new URL(request.url());if(url.origin!==base.origin||request.method()!=='GET')throw Error('Unexpected synthetic task read');
  const current=scenario;if(current==='error')return route.fulfill({status:503,json:{error:{code:'SYNTHETIC',message:'Synthetic source unavailable'}}});
  if(current==='hold'){arrived();await hold;}
  const items=current==='empty'||current==='missing-page'?[]:current==='hold'?[task('stale-held','MASTER_DATA')]:current==='many'?Array.from({length:13},(_,index)=>({...task('worker-'+index,'MASTER_DATA'),ownerId:'synthetic-worker-'+index})):current==='unmapped'?[task('omitted-one','SYNTHETIC_MISSING'),task('omitted-two','SYNTHETIC_MISSING'),task('omitted-three','SYNTHETIC_MISSING')]:[task('visible-one','MASTER_DATA'),task('visible-two','MASTER_DATA'),task('omitted-one','SYNTHETIC_MISSING')];
  for(const item of items)item.status=url.searchParams.get('status')||'IN_PROGRESS';
  const total=current==='missing-page'?7:current==='more'?8:items.length;return route.fulfill({json:{items,total,nextCursor:null}});
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:language==='th'?'สำนักงาน 3D':'3D workspace',exact:true}).click();
 return {map:page.locator('.workmap'),setScenario:(next:Scenario)=>{scenario=next;},heldRequest,release,denied};
}

for(const language of ['en','th'] as const){
 const th=language==='th';
 test(`${language}: partial map coverage is counted without exposing omitted task details`,async({page})=>{
  await page.setViewportSize({width:390,height:844});const f=await setup(page,language,'partial'),map=f.map;
  await expect(map.getByRole('status').filter({hasText:th?'โหลดแล้ว 3 / 3':'Loaded 3 / 3'})).toContainText(th?'จัดเข้าผัง 2':'Mapped 2');
  await expect(map).toContainText(th?'งานบางรายการที่โหลดมาไม่แสดงในผัง':'Some loaded tasks are not shown in the map.');
  await expect(map.locator('.workmap-task')).toHaveCount(2);await expect(map).not.toContainText('Synthetic omitted-one');
  const href=await map.getByRole('link',{name:th?'เปิดรายการทั้งหมด':'Open full list'}).getAttribute('href'),url=new URL(href!,'http://127.0.0.1');
  expect(url.pathname).toBe('/tasks');expect(url.searchParams.get('queue')).toBe('open');expect(url.searchParams.get('status')).toBe('IN_PROGRESS');expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(f.denied).toEqual([]);
 });
 test(`${language}: unmapped work has a distinct empty state`,async({page})=>{
  const f=await setup(page,language,'unmapped');await expect(f.map).toContainText(th?'จัดเข้าผัง 0':'Mapped 0');
  await expect(f.map).toContainText(th?'ไม่มีงานที่โหลดมาแสดงในผังนี้ได้':'No loaded tasks can be shown in this map.');
  await expect(f.map).not.toContainText(th?'ไม่มีงานตรงกับตัวกรองนี้':'No work matches these filters');expect(f.denied).toEqual([]);
 });
 test(`${language}: an empty page with a nonzero total is not a no-match result`,async({page})=>{
  const f=await setup(page,language,'missing-page');await expect(f.map).toContainText(th?'โหลดแล้ว 0 / 7':'Loaded 0 / 7');
  await expect(f.map).toContainText(th?'หน้านี้ไม่มีงานที่ส่งกลับมา':'No tasks were returned on this page.');
  await expect(f.map.getByRole('link',{name:th?'เปิดรายการทั้งหมด':'Open full list'})).toBeVisible();expect(f.denied).toEqual([]);
 });
 test(`${language}: a true empty result and source failure remain distinguishable`,async({page})=>{
  const f=await setup(page,language,'empty');await expect(f.map).toContainText(th?'ไม่มีงานตรงกับตัวกรองนี้':'No work matches these filters');
  f.setScenario('error');await f.map.getByRole('combobox',{name:th?'สถานะในผัง':'Map status'}).selectOption('BLOCKED');
  await expect(f.map.getByRole('alert')).toBeVisible();await expect(f.map.getByRole('link',{name:th?'เปิดรายการทั้งหมด':'Open full list'})).toBeVisible();
  f.setScenario('partial');await f.map.getByRole('button',{name:th?'ลองอีกครั้ง':'Retry'}).click();await expect(f.map).toContainText(th?'จัดเข้าผัง 2':'Mapped 2');expect(f.denied).toEqual([]);
 });
}

test('the 100-row map boundary is disclosed without asserting an exact remainder',async({page})=>{
 const f=await setup(page,'en','more');await expect(f.map).toContainText('Loaded 3 / 8');await expect(f.map).toContainText('The map shows up to 100 tasks at a time.');
 await expect(f.map.getByRole('link',{name:'Open full list'})).toBeVisible();expect(f.denied).toEqual([]);
});

test('a pending first read never announces an empty map',async({page})=>{
 const f=await setup(page,'en','hold');await f.heldRequest;
 try{await expect(f.map.getByRole('status')).toContainText('Loading accessible work');expect((await page.evaluate(()=>window.__mapFrames)).some(frame=>frame.includes('No work matches these filters'))).toBe(false);}
 finally{f.release();}
 expect(f.denied).toEqual([]);
});

test('a late old query cannot replace the current filtered map',async({page})=>{
 const f=await setup(page,'en','hold');await f.heldRequest;f.setScenario('partial');
 try{await f.map.getByRole('combobox',{name:'Map status'}).selectOption('BLOCKED');await expect(f.map).toContainText('Mapped 2');
  f.release();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(f.map).not.toContainText('Synthetic stale-held');await expect(f.map).toContainText('Synthetic visible-one');
 }finally{f.release();}expect(f.denied).toEqual([]);
});

test('the full task list receives the selected map filters',async({page})=>{
 const f=await setup(page,'en','partial');await f.map.getByRole('combobox',{name:'Map project'}).selectOption('prj_q4');
 const link=f.map.getByRole('link',{name:'Open full list'});await expect(link).toHaveAttribute('href',/project=prj_q4/);await link.focus();await page.keyboard.press('Enter');
 await expect(page).toHaveURL(/\/tasks\?/);expect(new URL(page.url()).searchParams.get('status')).toBe('IN_PROGRESS');expect(new URL(page.url()).searchParams.get('project')).toBe('prj_q4');
 await expect(page.getByLabel('Filter status')).toHaveValue('IN_PROGRESS');expect(f.denied).toEqual([]);
});

test('the 3D worker cap keeps all mapped workers accessible in 2D',async({page})=>{
 await page.setViewportSize({width:1440,height:960});const f=await setup(page,'en','many');await expect(f.map).toContainText('Mapped 13');
 await f.map.getByRole('button',{name:'3D',exact:true}).click();await expect(f.map.locator('.workplace-stage canvas')).toBeVisible();await expect(f.map).toContainText('The scene shows the first 12 members from mapped work.');
 await expect(f.map.locator('.workplace-member')).toHaveCount(13);await f.map.locator('.workplace-member').last().click();await expect(f.map.locator('.workplace-inspector')).toContainText('Synthetic worker-12');
 const axe=await new AxeBuilder({page}).include('.workmap').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();expect(axe.violations.map(row=>({id:row.id,impact:row.impact}))).toEqual([]);
 await f.map.getByRole('button',{name:'2D list',exact:true}).click();await expect(f.map.locator('.workmap-task')).toHaveCount(13);expect(f.denied).toEqual([]);
});
