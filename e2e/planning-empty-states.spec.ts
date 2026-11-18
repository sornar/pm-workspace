import {test,expect,type Page} from '@playwright/test';

type FixtureMode='empty'|'rows'|'missing'|'partial'|'archived'|'published'|'submitted'|'submitted-plan';
async function planningFixture(page:Page,initial:FixtureMode){
 let mode=initial,denied=0,hideProjects=false,version=1;
 const baseURL=test.info().project.use.baseURL;
 if(typeof baseURL!=='string')throw Error('A loopback test base URL is required');
 const base=new URL(baseURL);
 if(base.protocol!=='http:'||!['localhost','127.0.0.1'].includes(base.hostname))throw Error('The fixture only permits a loopback origin');
 await page.route('**/*',route=>new URL(route.request().url()).origin===base.origin?route.fallback():route.abort());
 await page.route('**/api/data',async route=>{
  if(new URL(route.request().url()).origin!==base.origin||route.request().method()!=='GET'){denied++;await route.abort();return;}
  const response=await route.fetch({maxRedirects:0});if(!response.ok())throw Error(`Demo data request failed: ${response.status()}`);const body=await response.json();
  if(body.data){
   if(hideProjects)body.data.projects=[];
   if(mode==='missing')delete body.data.planning;
   else if(mode==='partial')body.data.planning={plans:[]};
   else {
    const actor=body.session.actor.id,stream=body.data.workstreams[0];
    if(!stream)throw Error('Synthetic demo fixture requires a workstream');
    const common={version,createdBy:actor,createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z',decisionNote:'',teamId:stream.teamId,workstream:stream.id};
    const template={...common,kind:'template',id:'synthetic-template',familyId:'synthetic-template',revision:1,status:mode==='archived'?'ARCHIVED':mode==='published'?'PUBLISHED':mode==='submitted'?'SUBMITTED':'DRAFT',title:mode==='archived'?'Synthetic archived template':mode==='published'?'Synthetic published template':'Synthetic draft template',description:'',roles:[],tasks:[]};
    const plan={...common,kind:'plan',id:'synthetic-plan',status:mode==='submitted-plan'?'SUBMITTED':'DRAFT',title:'Synthetic draft plan',startDate:'2026-11-15',dueDate:'2026-11-16',ownerId:actor,roleMembers:{},tasks:[],allocations:[],templateId:'',templateRevision:0,calendarVersion:1,projectId:'',overloadReason:''};
    body.data.planning={templates:mode==='empty'?[]:[template],plans:mode==='rows'||mode==='submitted-plan'?[plan]:[]};
   }
  }
  await route.fulfill({response,json:body});
 });
 return {setMode:(value:FixtureMode)=>{mode=value;},setVersion:(value:number)=>{version=value;},hideProjects:()=>{hideProjects=true;},denied:()=>denied};
}

async function openPlanning(page:Page,section:'plans'|'templates',language:'th'|'en'='en',width=1280){
 await page.setViewportSize({width,height:844});await page.goto(`/projects?section=${section}`);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:language==='th'?'ภาษาไทย':'English',exact:true}).click();
 await expect(page.getByRole('button',{name:language==='th'?(section==='plans'?'แผน FTE โปรเจกต์':'แม่แบบโปรเจกต์'):(section==='plans'?'Project FTE plans':'Project templates'),exact:true})).toHaveAttribute('aria-pressed','true');
}

test('confirmed empty plans preserve all three start paths',async({page})=>{
 await planningFixture(page,'published');await openPlanning(page,'plans');
 await expect(page.getByRole('heading',{name:'No project plans in your view yet',exact:true})).toBeVisible();
 await page.getByRole('link',{name:/Published templates/}).click();
 await expect(page.getByRole('heading',{name:'Synthetic published template',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Use template',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'Create project FTE plan'});await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveValue('Synthetic published template');
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.goto('/projects?section=plans');await page.getByRole('link',{name:'Choose existing project',exact:true}).click();
 const project=page.locator('.project-card').first();await expect(project).toBeVisible();const title=await project.locator('h2').innerText();
 await project.getByRole('button',{name:'FTE plan',exact:true}).click();dialog=page.getByRole('dialog',{name:'Create project FTE plan'});
 await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveValue(title);await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await page.goto('/projects?section=plans');
 await page.getByRole('button',{name:'Create first plan',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Create project FTE plan'})).toBeVisible();
});

test('archived-only templates are distinguished and the archive is reachable',async({page})=>{
 await planningFixture(page,'archived');await openPlanning(page,'templates');
 await expect(page.getByRole('heading',{name:'No unarchived templates in your view',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'View archived templates',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Status',exact:true})).toHaveValue('ARCHIVED');
 await expect(page.getByRole('heading',{name:'Synthetic archived template',exact:true})).toBeVisible();
});

test('fixture refuses cross-origin or non-GET data requests',async({browser})=>{
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('A loopback test base URL is required');
 // Isolate the fixture's network guard from the production CSP, which can block a request before routing.
 const context=await browser.newContext({baseURL,bypassCSP:true});
 try{
  const page=await context.newPage(),fixture=await planningFixture(page,'empty');await openPlanning(page,'plans');const before=fixture.denied();
  const results=await page.evaluate(()=>Promise.all([fetch('https://example.invalid/api/data').then(()=>true,()=>false),fetch('/api/data',{method:'POST'}).then(()=>true,()=>false)]));
  expect(results).toEqual([false,false]);expect(fixture.denied()-before).toBe(2);
 }finally{await context.close();}
});

test('background planning unavailability moves displaced keyboard focus to the status heading',async({page})=>{
 const fixture=await planningFixture(page,'rows');await openPlanning(page,'plans');
 const status=page.getByRole('combobox',{name:'Status',exact:true});await status.focus();await expect(status).toBeFocused();
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 const heading=page.getByRole('heading',{name:'Planning information unavailable',exact:true});await expect(heading).toBeVisible();await expect(heading).toBeFocused();
});

test('background planning unavailability does not move focus from outside planning',async({page})=>{
 const fixture=await planningFixture(page,'rows');await openPlanning(page,'plans');
 const language=page.getByRole('button',{name:'English',exact:true});await language.focus();await expect(language).toBeFocused();
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();await expect(language).toBeFocused();
});

for(const language of ['th','en'] as const){
 test(`filtered plans explain the empty result and restore keyboard focus in ${language}`,async({page})=>{
  await planningFixture(page,'rows');await openPlanning(page,'plans',language,320);
  await expect(page.getByRole('heading',{name:'Synthetic draft plan',exact:true})).toBeVisible();
  await page.evaluate(()=>{const url=new URL(window.location.href);url.searchParams.set('probe','kept');url.hash='context';window.history.replaceState(null,'',url.pathname+url.search+url.hash);});
  const status=page.getByRole('combobox',{name:language==='th'?'สถานะ':'Status',exact:true});
  const stream=page.getByRole('combobox',{name:language==='th'?'กลุ่มงาน':'Workstream',exact:true});
  await status.selectOption('APPROVED');const value=await stream.locator('option').nth(1).getAttribute('value');expect(value).toBeTruthy();await stream.selectOption(value!);
  await expect(page.getByRole('heading',{name:language==='th'?'ไม่พบแผนที่ตรงกับตัวกรอง':'No plans match your filters',exact:true})).toBeVisible();
  const clear=page.getByRole('button',{name:language==='th'?'ล้างตัวกรอง':'Clear filters',exact:true});await clear.focus();await page.keyboard.press('Enter');
  await expect(status).toHaveValue('');await expect(stream).toHaveValue('');await expect(status).toBeFocused();
  expect(new URL(page.url()).searchParams.get('probe')).toBe('kept');expect(new URL(page.url()).hash).toBe('#context');
  await expect(page.getByRole('heading',{name:'Synthetic draft plan',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
}

test('filtered templates can be cleared to reveal available drafts',async({page})=>{
 await planningFixture(page,'rows');await openPlanning(page,'templates');
 await page.getByRole('combobox',{name:'Status',exact:true}).selectOption('PUBLISHED');
 await expect(page.getByRole('heading',{name:'No templates match your filters',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Clear filters',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Synthetic draft template',exact:true})).toBeVisible();
 await expect(page.getByRole('combobox',{name:'Status',exact:true})).toBeFocused();
});

test('an open plan form retains its input if planning data becomes unavailable',async({page})=>{
 const fixture=await planningFixture(page,'empty');await openPlanning(page,'plans');
 await page.getByRole('button',{name:'New blank plan',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan'});
 await dialog.getByLabel('Project name *',{exact:true}).fill('Unsaved synthetic project');
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.locator('.planning-workspace [role="status"]')).toContainText('Planning information unavailable');
 await expect(dialog).not.toBeVisible();fixture.setMode('empty');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveValue('Unsaved synthetic project');
 await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
 await expect(page.getByRole('heading',{name:'No project plans in your view yet',exact:true})).toBeVisible();
});

for(const section of ['plans','templates'] as const)for(const storage of ['available','blocked'] as const){
 test(`an unsaved ${section} edit survives an unavailable refresh with draft storage ${storage}`,async({page})=>{
  if(storage==='blocked')await page.addInitScript(()=>{
   const set=Storage.prototype.setItem;
   Storage.prototype.setItem=function(key,value){if(this===window.sessionStorage&&key.startsWith('pm-planning-draft:'))throw Error('Synthetic storage denial');return set.call(this,key,value);};
  });
  const fixture=await planningFixture(page,'rows');await openPlanning(page,section);
  const title=section==='plans'?'Synthetic draft plan':'Synthetic draft template';
  const card=page.locator('.planning-card').filter({hasText:title});
  const edit=section==='plans'?'Edit plan':'View / edit';await card.getByRole('button',{name:edit,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:section==='plans'?'Project FTE plan':'Template details'});
  const input=dialog.getByLabel(section==='plans'?'Project name *':'Template name *',{exact:true});
  await input.fill('Unsaved synthetic edit');
  if(storage==='blocked')await expect(dialog.getByText('This browser could not store the draft in this tab. Save your work before leaving.',{exact:true})).toBeVisible();
  else await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('pm-planning-draft:')&&sessionStorage.getItem(key)?.includes('Unsaved synthetic edit')))).toBe(true);
  fixture.setMode('missing');const unavailableRead=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
  await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await unavailableRead;
  await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();
  await expect(page.getByText('An open form is paused. Keep this page open until planning data returns.',{exact:true})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;})).toBe(true);
  fixture.setMode('rows');await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(card).toBeAttached();
  if(!await dialog.isVisible())await card.getByRole('button',{name:edit,exact:true}).click();
  await expect(dialog.getByLabel(section==='plans'?'Project name *':'Template name *',{exact:true})).toHaveValue('Unsaved synthetic edit');
 });
}

test('an editor is not revealed when refreshed planning no longer includes its plan',async({page})=>{
 const fixture=await planningFixture(page,'rows');await openPlanning(page,'plans');
 await page.getByRole('button',{name:'Edit plan',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Project FTE plan'});await dialog.getByLabel('Project name *',{exact:true}).fill('Unsaved synthetic edit');
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
 fixture.setMode('empty');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'No project plans in your view yet',exact:true})).toBeVisible();
 await expect(dialog).not.toBeVisible();await expect(page.getByText('Unsaved synthetic edit',{exact:true})).toHaveCount(0);
 fixture.setMode('rows');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Synthetic draft plan',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
});

test('a paused template-based plan does not reopen if its template is no longer published',async({page})=>{
 const fixture=await planningFixture(page,'published');await openPlanning(page,'templates');
 await page.getByRole('button',{name:'Use template',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan'});await dialog.getByLabel('Project name *',{exact:true}).fill('Unsaved template plan');
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();
 fixture.setMode('rows');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Synthetic draft template',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
 fixture.setMode('published');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Synthetic published template',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
});

test('a paused project-based plan hides its fields and blocks creation if the project is no longer visible',async({page})=>{
 const fixture=await planningFixture(page,'empty');await openPlanning(page,'plans');
 await page.getByRole('link',{name:'Choose existing project',exact:true}).click();
 await page.locator('.project-card').first().getByRole('button',{name:'FTE plan',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create project FTE plan'});await dialog.getByLabel('Project name *',{exact:true}).fill('Unsaved existing project plan');
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();
 fixture.setMode('empty');fixture.hideProjects();await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'No project plans in your view yet',exact:true})).toBeVisible();
 await expect(dialog.getByRole('status')).toHaveText('Project information is unavailable. Wait for access and current data to return.');
 await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveCount(0);
 await expect(dialog.getByRole('button',{name:'Create draft',exact:true})).toBeDisabled();
});

test('a paused decision does not reopen if the document is no longer visible',async({page})=>{
 const fixture=await planningFixture(page,'submitted');await openPlanning(page,'templates');
 await page.getByRole('button',{name:'Publish',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Publish template'});
 await dialog.getByLabel('Reason',{exact:true}).fill('Synthetic review');
 fixture.setMode('missing');const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
 await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
 await expect(page.getByRole('heading',{name:'Planning information unavailable',exact:true})).toBeVisible();
 fixture.setMode('empty');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'No templates in your view yet',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
 fixture.setMode('submitted');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Synthetic draft template',exact:true})).toBeVisible();await expect(dialog).not.toBeVisible();
});

for(const scenario of [
 {section:'templates',mode:'submitted',button:'Publish',dialog:'Publish template',type:'DECIDE_PROJECT_TEMPLATE',id:'synthetic-template',approved:true},
 {section:'plans',mode:'submitted-plan',button:'Return',dialog:'Return for revision',type:'DECIDE_PROJECT_PLAN',id:'synthetic-plan',approved:false}
] as const)for(const change of [true,false]){
 test(`decision revision ${change?'changed':'unchanged'} for ${scenario.section} preserves the appropriate review`,async({page})=>{
  const fixture=await planningFixture(page,scenario.mode),baseURL=test.info().project.use.baseURL;
  if(typeof baseURL!=='string')throw Error('A loopback test base URL is required');
  const origin=new URL(baseURL).origin,commands:unknown[]=[];
  await page.route('**/api/commands',async route=>{
   if(new URL(route.request().url()).origin!==origin||route.request().method()!=='POST'){await route.abort();return;}
   commands.push(route.request().postDataJSON()?.command);await route.fulfill({status:400,json:{error:{code:'SYNTHETIC_BLOCK',message:'Synthetic test blocks writes',outcome:'not_committed'}}});
  });
  await openPlanning(page,scenario.section);await page.getByRole('button',{name:scenario.button,exact:true}).click();
  let dialog=page.getByRole('dialog',{name:scenario.dialog,exact:true});let reason=dialog.getByRole('textbox',{name:'Reason',exact:true});await reason.fill('Synthetic review reason');
  const key=await page.evaluate(async()=>{const {session}=await(await fetch('/api/bootstrap')).json();return 'pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);});
  if(change)fixture.setVersion(2);
  const read=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data');
  await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await read;
  await expect(reason).toHaveValue('Synthetic review reason');
  if(change){
   await expect(dialog.getByRole('alert')).toContainText('This item changed during review.');
   await expect(dialog.getByRole('button',{name:'Confirm decision',exact:true})).toBeDisabled();
   await dialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
   await page.evaluate(lock=>navigator.locks.request(lock,()=>true),key);expect(commands).toEqual([]);
   await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('button',{name:scenario.button,exact:true}).click();
   dialog=page.getByRole('dialog',{name:scenario.dialog,exact:true});reason=dialog.getByRole('textbox',{name:'Reason',exact:true});await expect(reason).toHaveValue('');await reason.fill('Fresh review');
  }
  await dialog.getByRole('button',{name:'Confirm decision',exact:true}).click();
  await expect.poll(()=>commands.length).toBe(1);
  expect(commands[0]).toEqual({type:scenario.type,id:scenario.id,version:change?2:1,approved:scenario.approved,reason:change?'Fresh review':'Synthetic review reason'});
 });
}

for(const [section,mode,language,width] of [['plans','missing','en',1280],['templates','partial','en',1280],['plans','partial','th',320]] as const){
 test(`${section} do not present missing planning data as an empty list in ${language}`,async({page},testInfo)=>{
  const fixture=await planningFixture(page,mode);await openPlanning(page,section,language,width);
  await expect(page.getByRole('heading',{name:language==='th'?'ข้อมูลแผนยังไม่พร้อมใช้งาน':'Planning information unavailable',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:language==='th'?'สร้างแผนเปล่า':section==='plans'?'New blank plan':'New template',exact:true})).toHaveCount(0);
  await expect(page.getByRole('link',{name:language==='th'?/แม่แบบพร้อมใช้/:/Published templates/})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(language==='th')await page.locator('.planning-workspace').screenshot({path:testInfo.outputPath('planning-unavailable-th.png')});
  fixture.setMode('empty');await page.getByRole('button',{name:language==='th'?'รีเฟรช':'Refresh',exact:true}).click();
  await expect(page.getByRole('heading',{name:language==='th'?'ยังไม่มีแผนโปรเจกต์ในมุมมองนี้':section==='plans'?'No project plans in your view yet':'No templates in your view yet',exact:true})).toBeVisible();
 });
}
