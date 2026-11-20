import {test,expect,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {parseCsv} from '../src/domain/data-transfer';
import {bangkokWeekStart} from '../src/domain/fte-calculations';
import {isOpen,isOverdue,isUpcoming} from '../src/domain/selectors';
import type {Command,CommandResult,SessionInfo,WorkspaceData} from '../src/domain/model';
import {prepareDemoScope,restoreDemoScope,type PreparedDemoScope} from './support/demo-access-scope';

type Workspace = {data:WorkspaceData;session:SessionInfo};
const assignedTeam='MASTER_ORDER_ALLOCATION',otherTeam='DATA_REPORT';
const literal='＝1+1';

test.describe.configure({timeout:90_000});
test.use({actionTimeout:15_000});
test.beforeEach(async({page,baseURL})=>{
 const origin=new URL(baseURL??'about:blank');
 if(origin.protocol!=='http:'||!['127.0.0.1','localhost'].includes(origin.hostname))throw Error('Loopback demo URL required');
 await page.routeWebSocket('**/*',socket=>socket.close());
 await page.route('**/*',route=>new URL(route.request().url()).origin===origin.origin?route.fallback():route.abort());
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
});

async function workspace(page:Page):Promise<Workspace>{
 const response=await page.request.get('/api/data');
 expect(response.status()).toBe(200);
 return response.json();
}
async function send(page:Page,csrf:string,command:Command){
 const response=await page.request.post('/api/commands',{
  headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':csrf},data:{requestId:randomUUID(),command},
 });
 expect(response.status(),command.type).toBe(200);
 return (await response.json() as {result:CommandResult}).result;
}
async function login(page:Page,path:string,actor:RegExp){
 await page.goto(path);
 await page.getByRole('button',{name:actor}).click();
 await expect(page.locator('.settings-stack')).toBeVisible();
}
async function logout(page:Page,csrf:string){
 const response=await page.request.post('/api/auth/logout',{
  headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':csrf},data:{},
 });
 expect(response.ok()).toBe(true);
}
async function exported(page:Page,kind:string){
 const format=page.locator('#format-'+kind);
 await format.selectOption('csv');
 const download=page.waitForEvent('download');
 await format.locator('..').getByRole('button',{name:'Export',exact:true}).click();
 const file=await download;
 expect(file.suggestedFilename()).toBe(kind+'.csv');
 const csv=await readFile((await file.path())!,'utf8');
 return {csv,rows:parseCsv(csv)};
}

test('CSV-03 Governance download applies the selected project and record type',async({page})=>{
 await login(page,'/governance',/Pakkad · Demo PM/);
 const projects=(await workspace(page)).data.projects.filter(project=>!project.archived);
 expect(projects.length).toBeGreaterThanOrEqual(2);
 const [selected,outside]=projects;

 async function seed(kind:'risk'|'decision',project:string,title:string){
  await page.getByRole('button',{name:kind==='risk'?'Add risk':'Propose decision',exact:true}).click();
  const form=page.getByRole('dialog');
  await form.getByRole('combobox',{name:'Project *',exact:true}).selectOption(project);
  await form.getByRole('textbox',{name:'Title *',exact:true}).fill(title);
  await form.getByRole('textbox',{name:'Description / alternatives considered *',exact:true}).fill('Synthetic review context');
  if(kind==='risk')await form.getByRole('textbox',{name:'Mitigation / next action *',exact:true}).fill('Synthetic follow-up');
  await form.getByRole('button',{name:'Save',exact:true}).click();
  await expect(form).not.toBeVisible();
  await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();
 }
 const excludedProject='CSV scope other project risk',excludedKind='CSV scope selected project decision';
 await seed('risk',selected.id,literal);
 await seed('risk',outside.id,excludedProject);
 await seed('decision',selected.id,excludedKind);
 await page.getByRole('combobox',{name:'Project',exact:true}).selectOption(selected.id);
 await page.getByRole('combobox',{name:'Type',exact:true}).selectOption('RISK');
 const {csv,rows}=await exported(page,'governance');
 expect(rows.length).toBeGreaterThan(0);
 expect(rows.every(row=>row.projectId===selected.id&&row.kind==='RISK')).toBe(true);
 expect(rows.some(row=>row.title==="'"+literal)).toBe(true);
 expect(csv).not.toContain(excludedProject);
 expect(csv).not.toContain(excludedKind);
 await expect(page.getByRole('heading',{name:literal,exact:true})).toBeVisible();
});

test('CSV-03 Settings downloads follow team management scope and keep directory credentials out',async({page})=>{
 await login(page,'/settings',/Pakkad · Demo PM/);
 const before=await workspace(page),scoped=literal+' assigned Workstream',outside='CSV scope other Team Workstream';
 const {csrf}=before.session;
 await send(page,csrf,{type:'CREATE_WORKSTREAM',teamId:assignedTeam,name:scoped});
 await send(page,csrf,{type:'CREATE_WORKSTREAM',teamId:otherTeam,name:outside});
 const access=(await workspace(page)).data.access;
 expect(access?.mode).toBe('COMPATIBILITY');
 const assignedMember=access?.memberships.find(row=>row.memberId==='demo_mali'&&row.teamId===assignedTeam);
 expect(assignedMember).toMatchObject({role:'TEAM_MEMBER',active:true});
 const prepared:PreparedDemoScope={members:[],projects:[]};
 try {
  await prepareDemoScope(page,prepared);
  await send(page,csrf,{type:'SET_MEMBER_TEAM_ROLE',memberId:'demo_mali',teamId:assignedTeam,
   expectedVersion:assignedMember!.version,role:'TEAM_PM',active:true});
  await send(page,csrf,{type:'SET_ACCESS_CUTOVER_MODE',version:(await workspace(page)).data.access!.version,mode:'ENFORCED'});
  await page.reload();
  await expect(page.getByTestId('access-mode')).toContainText('ENFORCED');
  const admin=await exported(page,'workstreams');
  expect(admin.rows.some(row=>row.teamId===otherTeam&&row.name===outside)).toBe(true);
  expect(admin.rows.some(row=>row.teamId===assignedTeam&&row.name==="'"+scoped)).toBe(true);
  await logout(page,(await workspace(page)).session.csrf);
  await page.setViewportSize({width:390,height:844});
  await login(page,'/settings',/Mali · Demo/);
  const teamPm=await workspace(page);
  expect(teamPm.data.access).toMatchObject({mode:'ENFORCED',workspaceAdmin:false,manageableTeamIds:[assignedTeam]});
  await expect(page.getByRole('heading',{name:scoped,exact:true})).toBeVisible();
  const workstreams=await exported(page,'workstreams');
  expect(workstreams.rows.length).toBeGreaterThan(0);
  expect(workstreams.rows.every(row=>row.teamId===assignedTeam)).toBe(true);
  expect(workstreams.rows.some(row=>row.name==="'"+scoped)).toBe(true);
  expect(workstreams.csv).not.toContain(outside);

  await logout(page,teamPm.session.csrf);
  await login(page,'/settings',/Narin · Demo/);
  const member=await workspace(page);
  expect(member.data.access).toMatchObject({mode:'ENFORCED',workspaceAdmin:false,manageableTeamIds:[]});
  expect((await exported(page,'workstreams')).rows).toEqual([]);
  const directory=await exported(page,'members');
  expect(directory.rows.some(row=>row.id===member.session.actor.id)).toBe(true);
  expect(Object.keys(directory.rows[0])).toEqual(['id','version','name','email','role','active']);
  const sessionSecrets=[member.session.csrf,...(await page.context().cookies()).map(cookie=>cookie.value)];
  expect(sessionSecrets.some(value=>value.length>=16&&directory.csv.includes(value))).toBe(false);
  expect(['demo:pm','demo:mali','demo:narin'].some(value=>directory.csv.includes(value))).toBe(false);
 } finally {
  const response=await page.request.get('/api/data');
  const current=response.ok()?await response.json() as Workspace:null;
  if(current?.session.actor.id!==before.session.actor.id){
   if(current)await logout(page,current.session.csrf);
   await page.setViewportSize({width:1440,height:960});
   await login(page,'/settings',/Pakkad · Demo PM/);
  }
  const admin=await workspace(page);
  if(admin.data.access?.mode==='ENFORCED'){
   await send(page,admin.session.csrf,{type:'SET_ACCESS_CUTOVER_MODE',version:admin.data.access.version,mode:'COMPATIBILITY'});
  }
  const latest=await workspace(page);
  const membership=latest.data.access?.memberships.find(row=>row.memberId==='demo_mali'&&row.teamId===assignedTeam);
  if(membership?.role==='TEAM_PM'){
   await send(page,latest.session.csrf,{type:'SET_MEMBER_TEAM_ROLE',memberId:membership.memberId,teamId:membership.teamId,
    expectedVersion:membership.version,role:'TEAM_MEMBER',active:true});
  }
  await restoreDemoScope(page,prepared);
 }
});

test('CSV-03 Projects download follows the archive filter and keeps project titles literal', async ({page}) => {
 const activeTitle = literal + ', "โครงการ"';
 const archivedTitle = 'CSV scope archived project';
 await login(page, '/settings', /Pakkad · Demo PM/);
 const {session} = await workspace(page);
 for (const title of [activeTitle, archivedTitle]) {
  await send(page, session.csrf, {type:'CREATE_PROJECT', teamId:assignedTeam, fields:{title, ownerId:session.actor.id}});
 }

 const created = (await workspace(page)).data.projects.find(project => project.title === archivedTitle);
 if (!created) throw Error('Archived project fixture was not created');
 await send(page, session.csrf, {type:'ARCHIVE_PROJECT', id:created.id, version:created.version, archived:true});
 const projects = (await workspace(page)).data.projects;
 expect(projects.find(project => project.id === created.id)?.archived).toBe(true);

 await page.goto('/projects');
 const archiveFilter = page.getByRole('checkbox', {name:'Show archived projects', exact:true});
 const activeHeading = page.getByRole('heading', {name:activeTitle, exact:true});
 const archivedHeading = page.getByRole('heading', {name:archivedTitle, exact:true});
 await expect(activeHeading).toBeVisible();
 await expect(archiveFilter).not.toBeChecked();
 await expect(archivedHeading).toHaveCount(0);

 const active = await exported(page, 'projects');
 expect(active.rows.map(row => row.id).sort()).toEqual(projects.filter(project => !project.archived).map(project => project.id).sort());
 expect(active.rows.some(row => row.title === "'" + activeTitle)).toBe(true);

 await archiveFilter.check();
 await expect(archivedHeading).toBeVisible();
 const all = await exported(page, 'projects');
 expect(all.rows.map(row => row.id).sort()).toEqual(projects.map(project => project.id).sort());
 expect(all.rows.find(row => row.id === created.id)).toMatchObject({title:archivedTitle, archived:'true'});
 expect(Object.keys(all.rows[0])).toEqual(['id','version','title','description','ownerId','startDate','dueDate','archived']);
 const sessionValues = [session.csrf, ...(await page.context().cookies()).map(cookie => cookie.value)];
 expect(sessionValues.some(value => value.length >= 16 && (active.csv.includes(value) || all.csv.includes(value)))).toBe(false);
 await expect(activeHeading).toBeVisible();
});

test('CSV-03 Activity, Tasks, Reviews and Overview downloads follow team scope', async ({page}) => {
 const search = 'CSV activity ' + randomUUID();
 const visibleTitle = `${literal}, "บันทึก" ${search}`;
 const otherTeamTitle = `${search} other team`;
 const nonmatchingTitle = 'Other activity ' + randomUUID();
 const taskSearch = 'CSV task ' + randomUUID();
 const visibleTaskTitle = `${literal}, "งาน" ${taskSearch}`;
 const peerTaskTitle = `${taskSearch} same team`;
 const excludedTaskTitle = `${taskSearch} other team`;
 await login(page, '/settings', /Pakkad · Demo PM/);
 const {data, session} = await workspace(page);
 expect(session.mode).toBe('demo');
 expect(data.access?.mode).toBe('COMPATIBILITY');
 const membership = data.access?.memberships.find(row => row.memberId === 'demo_mali' && row.teamId === assignedTeam);
 if (!membership || !membership.active) throw Error('Expected active demo membership in the excluded team');
 const prepared:PreparedDemoScope={members:[],projects:[]};

 async function downloadActivity(csrf: string) {
  await page.goto('/activity');
  const panel = page.locator('.activity-tracking');
  await panel.getByRole('combobox', {name:'Activity type', exact:true}).selectOption('CREATE_PROJECT');
  const refreshed = page.waitForResponse(response => {
   const url = new URL(response.url());
   return response.ok() && url.pathname === '/api/activity' && url.searchParams.get('q') === search
    && url.searchParams.get('action') === 'CREATE_PROJECT' && url.searchParams.get('limit') === '50';
  });
  await panel.getByRole('textbox', {name:'Search activity', exact:true}).fill(search);
  await refreshed;
  const visibleActivity = panel.getByText(visibleTitle, {exact:true});
  await expect(visibleActivity).toHaveCount(1);
  await expect(visibleActivity).toBeVisible();
  await expect(panel.getByText(nonmatchingTitle, {exact:true})).toHaveCount(0);
  const {csv, rows} = await exported(page, 'activity');
  expect(rows.length).toBeGreaterThan(0);
  expect(Object.keys(rows[0])).toEqual(['id','actorId','actorName','action','entityId','entityName','detail','createdAt']);
  expect(rows.every(row => row.action === 'CREATE_PROJECT')).toBe(true);
  expect(rows.some(row => row.entityName === "'" + visibleTitle)).toBe(true);
  const sessionValues = [csrf, ...(await page.context().cookies()).map(cookie => cookie.value)];
  expect(sessionValues.some(value => value.length >= 16 && csv.includes(value))).toBe(false);
  expect(csv).not.toContain('demo:mali');
  return {csv, rows};
 }

 async function downloadTasks(path: '/tasks' | '/mine', view: 'table' | 'board') {
  await page.goto(path + '?' + new URLSearchParams({view, search:taskSearch}));
  await expect(page.getByRole('textbox', {name:'Search tasks', exact:true})).toHaveValue(taskSearch);
  await expect(page.getByText(visibleTaskTitle, {exact:true}).filter({visible:true})).toBeVisible();
  const tools = page.locator('details.task-tools');
  if (await tools.getAttribute('open') === null) await tools.locator(':scope > summary').click();
  return exported(page, 'tasks');
 }

 async function checkTaskDownloads(scope: Workspace, expectedTasks: string[]) {
  const tasks = await downloadTasks('/tasks','table');
  expect(tasks.rows.map(row=>row.id).sort()).toEqual([...expectedTasks].sort());
  expect(tasks.rows.some(row=>row.title === "'" + visibleTaskTitle)).toBe(true);

  await page.goto('/reviews');
  const reviewTasks = scope.data.tasks.filter(task=>task.status === 'IN_REVIEW');
  const reviews = await exported(page, 'reviews');
  expect(reviews.rows.map(row=>row.id).sort()).toEqual(reviewTasks.map(task=>task.id).sort());
  expect(reviews.rows.every(row=>row.status === 'IN_REVIEW')).toBe(true);

  await page.goto('/');
  await expect(page.locator('.metrics-grid .metric-card')).toHaveCount(4);
  const overview = await exported(page, 'dashboard-summary');
  const now = new Date();
  expect(overview.rows).toEqual([
   {metric:'Open tasks',value:String(scope.data.tasks.filter(isOpen).length)},
   {metric:'Overdue tasks',value:String(scope.data.tasks.filter(task=>isOverdue(task,now)).length)},
   {metric:'Due soon',value:String(scope.data.tasks.filter(task=>isUpcoming(task,now)).length)},
   {metric:'Reviews',value:String(reviewTasks.length)},
  ]);
  const csv = tasks.csv + reviews.csv + overview.csv;
  const sessionValues = [scope.session.csrf, ...(await page.context().cookies()).map(cookie=>cookie.value)];
  expect(sessionValues.some(value=>value.length >= 16 && csv.includes(value))).toBe(false);
  for (const value of ['demo:pm','demo:mali','demo:narin']) expect(csv).not.toContain(value);
 }

 try {
  await prepareDemoScope(page,prepared);
  await send(page, session.csrf, {type:'SET_MEMBER_TEAM_ROLE', memberId:membership.memberId,
   teamId:membership.teamId, expectedVersion:membership.version, role:membership.role, active:false});
  const access = (await workspace(page)).data.access!;
  await send(page, session.csrf, {type:'SET_ACCESS_CUTOVER_MODE', version:access.version, mode:'ENFORCED'});
  for (const [teamId, title] of [[otherTeam, visibleTitle], [assignedTeam, otherTeamTitle], [otherTeam, nonmatchingTitle]]) {
   await send(page, session.csrf, {type:'CREATE_PROJECT', teamId, fields:{title, ownerId:session.actor.id}});
  }
  const projects = (await workspace(page)).data.projects;
  const visible = projects.find(project => project.title === visibleTitle);
  const outside = projects.find(project => project.title === otherTeamTitle);
  if (!visible || !outside) throw Error('Activity project fixtures were not created');
  await send(page, session.csrf, {type:'UPDATE_PROJECT', id:visible.id, version:visible.version, patch:{description:'CSV filter control'}});

  const {id:workstream} = await send(page, session.csrf, {type:'CREATE_WORKSTREAM', teamId:otherTeam, name:taskSearch});
  const {id:visibleTaskId} = await send(page, session.csrf, {type:'CREATE_TASK', fields:{title:visibleTaskTitle,
   workstream, ownerId:'demo_mali', workType:'BAU', estimatedHours:2}});
  const {id:peerTaskId} = await send(page, session.csrf, {type:'CREATE_TASK', fields:{title:peerTaskTitle,
   workstream, ownerId:'demo_narin', workType:'BAU', estimatedHours:2}});
  const {id:excludedTaskId} = await send(page, session.csrf, {type:'CREATE_TASK', fields:{title:excludedTaskTitle,
   workstream:'ORDERING', ownerId:'demo_narin', workType:'BAU', estimatedHours:1}});

  const admin = await downloadActivity(session.csrf);
  expect(admin.rows.map(row => row.entityId).sort()).toEqual([visible.id, outside.id].sort());
  const adminScope = await workspace(page);
  expect(adminScope.data.tasks.some(task=>task.id === 'demo_task_02' && task.status === 'IN_REVIEW')).toBe(true);
  await checkTaskDownloads(adminScope, [visibleTaskId, peerTaskId, excludedTaskId]);
  await logout(page, session.csrf);

  await page.setViewportSize({width:390,height:844});
  await login(page, '/settings', /Mali · Demo/);
  const member = await workspace(page);
  expect(member.data.access).toMatchObject({mode:'ENFORCED', workspaceAdmin:false});
  expect(member.data.projects.some(project => project.id === outside.id)).toBe(false);
  expect(member.data.tasks.some(task=>task.id === excludedTaskId || task.id === 'demo_task_02')).toBe(false);
  const restricted = await downloadActivity(member.session.csrf);
  expect(restricted.rows.map(row => row.entityId)).toEqual([visible.id]);
  expect(restricted.csv).not.toContain(otherTeamTitle);
  await checkTaskDownloads(member, [visibleTaskId, peerTaskId]);
  const mine = await downloadTasks('/mine','board');
  expect(mine.rows.map(row=>row.id)).toEqual([visibleTaskId]);
  expect(mine.rows[0].title).toBe("'" + visibleTaskTitle);
  const stored = (await workspace(page)).data;
  expect(stored.projects.find(project => project.id === visible.id)?.title).toBe(visibleTitle);
  expect(stored.tasks.find(task=>task.id === visibleTaskId)?.title).toBe(visibleTaskTitle);

  expect((await page.request.get('/api/kpi/audit?offset=0')).status()).toBe(403);
 } finally {
  const response = await page.request.get('/api/data');
  const current = response.ok() ? await response.json() as Workspace : null;
  if (current?.session.actor.id !== session.actor.id) {
   if (current) await logout(page, current.session.csrf);
   await login(page, '/settings', /Pakkad · Demo PM/);
  }
  const admin = await workspace(page);
  if (admin.data.access?.mode === 'ENFORCED') {
   await send(page, admin.session.csrf, {type:'SET_ACCESS_CUTOVER_MODE', version:admin.data.access.version, mode:'COMPATIBILITY'});
  }
  const team = (await workspace(page)).data.access?.memberships.find(row => row.id === membership.id);
  if (team && !team.active) {
   await send(page, admin.session.csrf, {type:'SET_MEMBER_TEAM_ROLE', memberId:team.memberId,
    teamId:team.teamId, expectedVersion:team.version, role:membership.role, active:true});
  }
  await restoreDemoScope(page,prepared);
 }
});

test('CSV-03 FTE downloads apply week, work type and member scope', async ({page}) => {
 const week = bangkokWeekStart(new Date());
 const previous = new Date(`${week}T00:00:00Z`);
 previous.setUTCDate(previous.getUTCDate() - 7);
 const previousWeek = previous.toISOString().slice(0,10);
 const seed = randomUUID();
 const ownNote = `${literal}, "บันทึก" FTE ${seed}`;
 const peerNote = `FTE peer ${seed}`;
 const priorNote = `FTE previous week ${seed}`;
 const projectNote = `FTE different work type ${seed}`;
 await login(page, '/settings', /Pakkad · Demo PM/);
 const {session} = await workspace(page);
 expect(session.mode).toBe('demo');
 const actualQuery = '/api/fte/actual-detail?' + new URLSearchParams({weekStart:week, workType:'ADHOC'});
 const prior = await page.request.get(actualQuery);
 expect(prior.ok()).toBe(true);
 const previousActual = (await prior.json() as Array<{member:string;creditedHours:number}>).filter(row=>row.member==='Mali · Demo');
 const expectedHours = previousActual.reduce((hours,row)=>hours+row.creditedHours,2.25);
 const created: CommandResult[] = [];

 async function openReports(member?: string) {
  const filters = new URLSearchParams({week, workType:'ADHOC'});
  if (member) filters.set('member', member);
  await page.goto('/fte?' + filters);
  await expect(page.getByLabel('Week', {exact:true})).toHaveValue(week);
  await expect(page.getByRole('combobox', {name:'Work Type', exact:true})).toHaveValue('ADHOC');
  if (member) await expect(page.getByRole('combobox', {name:'Member', exact:true})).toHaveValue(member);
  await page.getByText('Export reports', {exact:true}).click();
 }

 try {
  const entries = [
   {memberId:'demo_mali', workDate:week, workType:'ADHOC', taskId:'', actualHours:2.25, note:ownNote},
   {memberId:'demo_narin', workDate:week, workType:'ADHOC', taskId:'', actualHours:3.5, note:peerNote},
   {memberId:'demo_mali', workDate:previousWeek, workType:'ADHOC', taskId:'', actualHours:1.5, note:priorNote},
   {memberId:'demo_mali', workDate:week, workType:'PROJECT', taskId:'demo_task_01', actualHours:1.5, note:projectNote},
  ] as const;
  for (const entry of entries) {
   created.push(await send(page, session.csrf, {type:'SAVE_FTE_ACTUAL', expectedVersion:null,
    entryMode:'DURATION', startTime:'', endTime:'', ...entry}));
  }

  await openReports();
  const admin = await exported(page, 'fte-actual-detail');
  expect(admin.rows).toEqual(expect.arrayContaining([
   expect.objectContaining({Date:week, Member:'Mali · Demo', 'Work Type':'ADHOC', 'Credited Hours':'2.25', Note:"'" + ownNote}),
   expect.objectContaining({Date:week, Member:'Narin · Demo', 'Work Type':'ADHOC', 'Credited Hours':'3.5', Note:peerNote}),
  ]));
  expect(admin.csv).not.toContain(priorNote);
  expect(admin.csv).not.toContain(projectNote);

  await openReports('demo_mali');
  const weekly = await exported(page, 'fte-weekly-member-summary');
  expect(weekly.rows).toEqual([expect.objectContaining({Week:week, Member:'Mali · Demo',
   'Project Actual':'0'})]);
  expect(Number(weekly.rows[0]['ADHOC Actual'])).toBeCloseTo(expectedHours);
  expect(Number(weekly.rows[0]['Total Actual'])).toBeCloseTo(expectedHours);
  await logout(page, session.csrf);

  await page.setViewportSize({width:390,height:844});
  await login(page, '/settings', /Mali · Demo/);
  const member = await workspace(page);
  await openReports();
  const restricted = await exported(page, 'fte-actual-detail');
  expect(restricted.rows).toHaveLength(previousActual.length+1);
  expect(restricted.rows.every(row=>row.Member===member.session.actor.name)).toBe(true);
  expect(restricted.rows).toContainEqual(expect.objectContaining({Date:week, Member:member.session.actor.name,
   'Credited Hours':'2.25', Note:"'" + ownNote}));
  const sessionValues = [member.session.csrf, ...(await page.context().cookies()).map(cookie => cookie.value)];
  expect(sessionValues.some(value => value.length >= 16 && restricted.csv.includes(value))).toBe(false);
  for (const value of [peerNote, priorNote, projectNote, 'demo:mali']) expect(restricted.csv).not.toContain(value);
  const source = await page.request.get(actualQuery);
  expect(source.ok()).toBe(true);
  expect(await source.json()).toContainEqual(expect.objectContaining({note:ownNote}));
 } finally {
  const response = await page.request.get('/api/data');
  const current = response.ok() ? await response.json() as Workspace : null;
  if (current?.session.actor.id !== session.actor.id) {
   if (current) await logout(page, current.session.csrf);
   await login(page, '/settings', /Pakkad · Demo PM/);
  }
  const admin = await workspace(page);
  for (const {id,version} of created) {
   await send(page, admin.session.csrf, {type:'DELETE_FTE_ACTUAL', id, version});
  }
 }
});
