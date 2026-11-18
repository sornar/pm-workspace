import {test,expect,type Page} from '@playwright/test';

async function scopeFixture(page:Page){
 const baseURL=test.info().project.use.baseURL;if(typeof baseURL!=='string')throw Error('A loopback test base URL is required');
 const base=new URL(baseURL);if(base.protocol!=='http:'||!['localhost','127.0.0.1'].includes(base.hostname))throw Error('The fixture only permits a loopback origin');
 let result:'visible'|'removed'|'error'='visible';
 const commands:string[]=[];
 let next:{reached:()=>void;wait:Promise<void>}|null=null;
 await page.route('**/*',route=>new URL(route.request().url()).origin===base.origin?route.fallback():route.abort());
 await page.route('**/api/data',async route=>{
  if(new URL(route.request().url()).origin!==base.origin||route.request().method()!=='GET'){await route.abort();return;}
  const response=await route.fetch({maxRedirects:0});if(!response.ok())throw Error(`Demo data request failed: ${response.status()}`);const body=await response.json();
  const current=next;next=null;if(current){current.reached();await current.wait;}
  if(result==='error'){await route.fulfill({status:503,json:{error:{code:'SYNTHETIC_UNAVAILABLE',message:'Synthetic scope refresh failed'}}});return;}
  if(body.data){
   if(result==='removed'){body.data.planning={templates:[],plans:[]};body.data.projects=[];}
   else{
    const actor=body.session.actor.id,stream=body.data.workstreams[0];if(!stream)throw Error('Synthetic demo fixture requires a workstream');
    body.data.planning={templates:[],plans:[{kind:'plan',id:'scope-test-plan',status:'DRAFT',title:'Synthetic scoped plan',version:1,startDate:'2026-11-15',dueDate:'2026-11-16',ownerId:actor,roleMembers:{},tasks:[],allocations:[],templateId:'',templateRevision:0,calendarVersion:1,projectId:'',overloadReason:'',createdBy:actor,createdAt:'2026-11-15T00:00:00Z',updatedAt:'2026-11-15T00:00:00Z',decisionNote:'',teamId:stream.teamId,workstream:stream.id}]};
   }
  }
  await route.fulfill({response,json:body});
 });
 await page.route('**/api/commands',async route=>{if(new URL(route.request().url()).origin!==base.origin||route.request().method()!=='POST'){await route.abort();return;}commands.push(route.request().postDataJSON()?.command?.type??'unknown');await route.fulfill({status:400,json:{error:{code:'SYNTHETIC_BLOCK',message:'Synthetic test blocks writes',outcome:'not_committed'}}});});
 return {commands,setResult:(value:'visible'|'removed'|'error')=>{result=value;},hold:(after:'visible'|'removed'|'error')=>{let reached!:()=>void,release!:()=>void;const request=new Promise<void>(resolve=>{reached=resolve;}),wait=new Promise<void>(resolve=>{release=resolve;});next={reached,wait};return {request,release:()=>{result=after;release();}};}};
}

async function login(page:Page,section:'plans'|'templates'|'projects'){
 await page.goto(section==='projects'?'/projects':`/projects?section=${section}`);await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await page.getByRole('button',{name:'English',exact:true}).click();
 await expect(page.getByTestId('route-data-state')).toHaveCount(0);await expect(page.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled();
}

test('planning data and actions are hidden until refreshed scope is known',async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'plans');
 const plan=page.getByRole('heading',{name:'Synthetic scoped plan',exact:true});await expect(plan).toBeVisible();
 const gate=fixture.hold('removed');await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 try{
  await expect(page.getByTestId('route-data-state')).toBeVisible();
  await expect(plan).not.toBeVisible();await expect(page.getByRole('button',{name:'New blank plan',exact:true})).not.toBeVisible();
  await expect(page.getByRole('button',{name:'Project templates',exact:true})).toBeDisabled();
 }finally{gate.release();}
 await expect(page.getByRole('heading',{name:'No project plans in your view yet',exact:true})).toBeVisible();await expect(plan).not.toBeVisible();
});

for(const settle of ['hidden','visible'] as const)test(`a queued planning command is not sent after scope refresh starts while ${settle}`,async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'templates');
 const key=await page.evaluate(async()=>{const {session}=await(await fetch('/api/bootstrap')).json();return 'pm-request:v1:'+encodeURIComponent(session.workspaceId??session.mode)+':'+encodeURIComponent(session.actor.id);});
 await page.evaluate(key=>{const state=window as unknown as {testLockReady:boolean;releaseTestLock:()=>void};state.testLockReady=false;void navigator.locks.request(key,()=>new Promise<void>(resolve=>{state.releaseTestLock=resolve;state.testLockReady=true;}));},key);
 await expect.poll(()=>page.evaluate(()=>(window as unknown as {testLockReady:boolean}).testLockReady)).toBe(true);
 await page.getByRole('button',{name:'Propose defaults',exact:true}).click();
 const gate=fixture.hold('visible');await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 let released=false;
 const barrier=page.evaluate(key=>navigator.locks.request(key,()=>true),key);
 try{
  if(settle==='visible'){gate.release();released=true;await expect(page.getByRole('button',{name:'Propose defaults',exact:true})).toBeVisible();}
  await page.evaluate(()=>(window as unknown as {releaseTestLock:()=>void}).releaseTestLock());await barrier;expect(fixture.commands).toEqual([]);
  expect(await page.evaluate(key=>({primary:localStorage.getItem(key),sidecar:localStorage.getItem('pm-journal-sidecar:v2:'+encodeURIComponent(key))}),key)).toEqual({primary:null,sidecar:null});
 }finally{if(!released)gate.release();}
});

test('a failed scope refresh does not reveal the previous planning snapshot',async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'plans');const plan=page.getByRole('heading',{name:'Synthetic scoped plan',exact:true});await expect(plan).toBeVisible();
 const gate=fixture.hold('error');await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;gate.release();
 await expect(page.getByTestId('route-data-state')).toContainText('Synthetic scope refresh failed');await expect(plan).not.toBeVisible();
 await expect(page.getByRole('button',{name:'New blank plan',exact:true})).not.toBeVisible();
});

test('Projects wait for an aggregate after navigation from the narrow Task context',async({page})=>{
 const fixture=await scopeFixture(page);await page.goto('/tasks');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 const context=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-context');await page.getByRole('button',{name:'English',exact:true}).click();await context;
 await expect(page.getByTestId('route-data-state')).toHaveCount(0);const gate=fixture.hold('removed');
 await page.getByTestId('desktop-sidebar').hover();await page.getByRole('link',{name:'Projects',exact:true}).click();await gate.request;
 try{await expect(page.getByTestId('route-data-state')).toBeVisible();await expect(page.locator('.project-card').first()).not.toBeVisible();await expect(page.getByRole('button',{name:'Project FTE plans',exact:true})).toBeDisabled();}finally{gate.release();}
 await expect(page.locator('.project-card')).toHaveCount(0);
});

test('project cards are hidden until refreshed scope is known',async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'projects');await expect(page.locator('.project-card').first()).toBeVisible();
 const gate=fixture.hold('removed');await page.getByRole('button',{name:'Refresh',exact:true}).click();await gate.request;
 try{
  await expect(page.getByTestId('route-data-state')).toBeVisible();await expect(page.locator('.project-card').first()).not.toBeVisible();
 }finally{gate.release();}
 await expect(page.locator('.project-card')).toHaveCount(0);
});

test('linked project outcomes stay hidden after the refreshed scope removes the project',async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'projects');
 await page.locator('.project-card').first().getByRole('button',{name:'Linked outcomes',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Project outcomes'});await expect(dialog).toBeVisible();
 const gate=fixture.hold('removed');await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await gate.request;
 try{await expect(page.getByTestId('route-data-state')).toBeVisible();await expect(dialog).not.toBeVisible();}finally{gate.release();}
 await expect(page.locator('.project-card')).toHaveCount(0);await expect(dialog).not.toBeVisible();
 fixture.setResult('visible');await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.locator('.project-card').first()).toBeVisible();await expect(dialog).not.toBeVisible();
});

test('an unsaved project editor is hidden during scope refresh and restored for the same visible project',async({page})=>{
 const fixture=await scopeFixture(page);await login(page,'projects');
 await page.locator('.project-card').first().getByRole('button',{name:/Edit project/}).click();
 const dialog=page.getByRole('dialog',{name:/Edit project/});const input=dialog.getByLabel('Project title *',{exact:true});await input.fill('Unsaved synthetic project edit');
 const gate=fixture.hold('visible');await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await gate.request;
 try{await expect(page.getByTestId('route-data-state')).toBeVisible();await expect(dialog).not.toBeVisible();}finally{gate.release();}
 await expect(input).toHaveValue('Unsaved synthetic project edit');
});

test('an unsaved planning editor is hidden while scope refreshes and restored for the same visible plan',async({page})=>{
 await page.addInitScript(()=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===window.sessionStorage&&key.startsWith('pm-planning-draft:'))throw Error('Synthetic storage denial');return set.call(this,key,value);};});
 const fixture=await scopeFixture(page);await login(page,'plans');await page.getByRole('button',{name:'Edit plan',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Project FTE plan'});await dialog.getByLabel('Project name *',{exact:true}).fill('Unsaved scoped edit');
 await expect(dialog.getByText('This browser could not store the draft in this tab. Save your work before leaving.',{exact:true})).toBeVisible();
 const gate=fixture.hold('visible');await page.locator('.page-actions button').filter({hasText:'Refresh'}).evaluate(element=>(element as HTMLButtonElement).click());await gate.request;
 try{
  await expect(page.getByTestId('route-data-state')).toBeVisible();await expect(dialog).not.toBeVisible();
  await expect.poll(()=>page.evaluate(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;})).toBe(true);
 }finally{gate.release();}
 await expect(dialog.getByLabel('Project name *',{exact:true})).toHaveValue('Unsaved scoped edit');
});
