import {test,expect,type Page} from './local-team-fixture';

type AccessRow={memberId:string;teamId:string;role:'TEAM_MEMBER'|'TEAM_PM';active:boolean;version:number;source?:string};
type PreparedScope={members:Array<{memberId:string;teamId:string;original?:AccessRow}>;projects:Array<{id:string;teamId:string}>};
async function workspace(page:Page){
 return page.evaluate(async()=>{const response=await fetch('/api/data');if(!response.ok)throw Error('Could not load demo workspace');return response.json();});
}
async function send(page:Page,command:Record<string,unknown>){
 return page.evaluate(async value=>{
  const data=await (await fetch('/api/data')).json();
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command:value})});
  return {status:response.status,data:await response.json()};
 },command);
}
async function setTeam(page:Page,active:boolean,role:'TEAM_MEMBER'|'TEAM_PM'){
 const current=await workspace(page),row:AccessRow|undefined=current.data.access.memberships.find((item:AccessRow)=>item.memberId==='demo_mali'&&item.teamId==='DATA_REPORT');
 const response=await send(page,{type:'SET_MEMBER_TEAM_ROLE',memberId:'demo_mali',teamId:'DATA_REPORT',role,active,expectedVersion:row?.version??null});
 expect(response.status,JSON.stringify(response.data)).toBe(200);
}
async function setMode(page:Page,mode:'COMPATIBILITY'|'ENFORCED'){
 const current=await workspace(page);
 if(current.data.access.mode===mode)return;
 const response=await send(page,{type:'SET_ACCESS_CUTOVER_MODE',version:current.data.access.version,mode});
 expect(response.status,JSON.stringify(response.data)).toBe(200);
}
async function prepareScope(page:Page,prepared:PreparedScope){
 const current=await workspace(page),access=current.data.access,report=access.preflight;
 expect(report.lastAdminSafe).toBe(true);
 // An invalid existing Project Task cannot be restored by SET_PROJECT_TEAMS: leave it untouched.
 expect(report.invalidProjectTasks,'the shared demo must not contain invalid Project Tasks').toEqual([]);
 const teams:Array<{id:string;active:boolean}>=current.data.teams;
 for(const memberId of report.unresolvedMembers as string[]){
  const fresh=await workspace(page),rows:AccessRow[]=fresh.data.access.memberships;
  const team=teams.find(item=>item.active&&!rows.some(row=>row.memberId===memberId&&row.teamId===item.id&&row.source&&row.source!=='MANUAL'));
  expect(team,'an active, locally manageable demo Team is required').toBeDefined();
  const original=rows.find(row=>row.memberId===memberId&&row.teamId===team!.id);
  const response=await send(page,{type:'SET_MEMBER_TEAM_ROLE',memberId,teamId:team!.id,role:original?.role??'TEAM_MEMBER',active:true,expectedVersion:original?.version??null});
  expect(response.status,JSON.stringify(response.data)).toBe(200);prepared.members.push({memberId,teamId:team!.id,original});
 }
 for(const id of report.unscopedProjects as string[]){
  const team=teams.find(item=>item.active);expect(team,'an active demo Team is required').toBeDefined();
  const response=await send(page,{type:'SET_PROJECT_TEAMS',projectId:id,expectedTeamIds:[],teamIds:[team!.id]});
  expect(response.status,JSON.stringify(response.data)).toBe(200);prepared.projects.push({id,teamId:team!.id});
 }
}
async function restoreScope(page:Page,prepared:PreparedScope){
 const errors:unknown[]=[];
 for(const project of prepared.projects.reverse()){
  try{const response=await send(page,{type:'SET_PROJECT_TEAMS',projectId:project.id,expectedTeamIds:[project.teamId],teamIds:[]});
   expect(response.status,JSON.stringify(response.data)).toBe(200);}catch(error){errors.push(error);}
 }
 for(const item of prepared.members.reverse()){
  try{const current=await workspace(page),row:AccessRow=current.data.access.memberships.find((entry:AccessRow)=>entry.memberId===item.memberId&&entry.teamId===item.teamId);
   const response=await send(page,{type:'SET_MEMBER_TEAM_ROLE',memberId:item.memberId,teamId:item.teamId,role:item.original?.role??'TEAM_MEMBER',active:item.original?.active??false,expectedVersion:row.version});
   expect(response.status,JSON.stringify(response.data)).toBe(200);}catch(error){errors.push(error);}
 }
 if(errors.length)throw new AggregateError(errors,'Failed to restore synthetic demo scope');
}

// Only the file-backed local demo is used; shared logical scopes and cutover mode are restored.
test('a hidden task remains hidden and its note is recovered after an authorized refresh',async({page,browser})=>{
 test.setTimeout(90_000);
 const baseURL=test.info().project.use.baseURL;if(!baseURL)throw Error('A loopback demo baseURL is required');
 const origin=new URL(baseURL);if(origin.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)||origin.username||origin.password)throw Error('A loopback demo baseURL is required');
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto('/');
 const demoOrigin=new URL(page.url()).origin;const context=await browser.newContext({baseURL:demoOrigin});await context.route('**/*',route=>new URL(route.request().url()).origin===demoOrigin?route.continue():route.abort());
 const admin=await context.newPage();
 await admin.addInitScript(()=>localStorage.setItem('pm-language','en'));
 let original:AccessRow|undefined,originalMode:'COMPATIBILITY'|'ENFORCED'|undefined,failed=false,mainError:unknown;
 const prepared:PreparedScope={members:[],projects:[]},errors:unknown[]=[];
 let releaseRead:()=>void=()=>{};
 try{
  await admin.goto('/settings');
  await admin.getByRole('button',{name:/Pakkad · Demo PM/}).click();
  await expect(admin.getByTestId('desktop-sidebar')).toBeAttached();
  const initial=await workspace(admin);
  expect(initial.session.mode,'mutations require an explicit demo session').toBe('demo');
  originalMode=initial.data.access.mode;
  original=initial.data.access.memberships.find((row:AccessRow)=>row.memberId==='demo_mali'&&row.teamId==='DATA_REPORT');
  expect(original,'the demo membership must exist before this test').toBeDefined();
  if(!original?.active)await setTeam(admin,true,original?.role??'TEAM_MEMBER');
  if(originalMode!=='ENFORCED')await prepareScope(admin,prepared);
  const stream=await send(admin,{type:'CREATE_WORKSTREAM',teamId:'DATA_REPORT',name:'Scope test '+Date.now(),description:'Synthetic browser test'});
  expect(stream.status,JSON.stringify(stream.data)).toBe(200);
  const created=await send(admin,{type:'CREATE_TASK',fields:{title:'Scoped draft '+Date.now(),workstream:stream.data.result.id,ownerId:'demo_mali',workType:'BAU',estimatedHours:1,requiresReview:false}});
  expect(created.status,JSON.stringify(created.data)).toBe(200);
  const taskId:string=created.data.result.id;
  await setMode(admin,'ENFORCED');

  await page.getByRole('button',{name:/Mali · Demo/}).click();
  await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
  await page.goto('/tasks?task='+encodeURIComponent(taskId));
  const drawer=page.getByRole('dialog',{name:'Task details',exact:true});
  await expect(drawer).toBeVisible();
  const note='Retained synthetic note '+Date.now();
  const input=drawer.locator('.note-form textarea');
  await input.fill(note);
  let holdRead=true,readStarted:()=>void=()=>{};
  const readWaiting=new Promise<void>(resolve=>{readStarted=resolve;});
  const readGate=new Promise<void>(resolve=>{releaseRead=resolve;});
  await page.route('**/api/task-detail?*',async route=>{if(holdRead){readStarted();await readGate;}await route.continue();});
  await setTeam(admin,false,original?.role??'TEAM_MEMBER');

  const denied=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');
  await drawer.locator('.note-form button').click();
  expect((await denied).status()).toBe(403);
  await readWaiting;
  // The scoped read is intentionally still in flight here.
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText(note,{exact:true})).toHaveCount(0);
  holdRead=false;releaseRead();
  await expect(page.getByTestId('entity-unavailable')).toBeVisible();
  await expect(drawer).toHaveCount(0);
  const actual=await send(page,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'demo_mali',workDate:new Date(Date.now()+7*60*60*1000).toISOString().slice(0,10),workType:'BAU',taskId,entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Synthetic'});
  expect(actual.status).toBe(403);

  await setTeam(admin,true,original?.role??'TEAM_MEMBER');
  await expect(drawer).toHaveCount(0);
  const detail=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/task-detail'&&response.status()===200);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await detail;
  await expect(drawer).toBeVisible();
  await expect(input).toHaveValue(note);
  const accepted=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands'&&response.request().method()==='POST');
  await drawer.locator('.note-form button').click();
  expect((await accepted).status()).toBe(200);
  await expect(drawer.locator('.note-item').getByText(note,{exact:true})).toBeVisible();
  await expect(input).toHaveValue('');
 }catch(error){failed=true;mainError=error;}finally{
  releaseRead();
  try{if(original){const current=await workspace(admin);const row:AccessRow|undefined=current.data.access.memberships.find((item:AccessRow)=>item.memberId==='demo_mali'&&item.teamId==='DATA_REPORT');if(row&&(row.active!==original.active||row.role!==original.role))await setTeam(admin,original.active,original.role);}}catch(error){errors.push(error);}
  try{if(originalMode)await setMode(admin,originalMode);}catch(error){errors.push(error);}
  try{await restoreScope(admin,prepared);}catch(error){errors.push(error);}
  try{await context.close();}catch(error){errors.push(error);}
 }
 if(failed&&errors.length)throw new AggregateError([mainError,...errors],'Browser test and synthetic cleanup failed');
 if(failed)throw mainError;
 if(errors.length)throw new AggregateError(errors,'Failed to clean up the synthetic browser test');
});
