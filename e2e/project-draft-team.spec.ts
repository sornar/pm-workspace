import {test,expect,type Page} from '@playwright/test';

test.setTimeout(90_000);
type AccessFixture={teamIds:string[];allowed:string[]|null;inactive:string[];mode?:'COMPATIBILITY'|'ENFORCED'};

async function enforcedDemo(page:Page,access:AccessFixture){
 await page.route('**/api/data',async route=>{
  const response=await route.fetch();
  if(response.status()!==200){await route.fulfill({response});return;}
  const body=await response.json();
  access.teamIds=body.data.teams.filter((team:{active:boolean})=>team.active).map((team:{id:string})=>team.id);
  body.data.teams=body.data.teams.map((team:{id:string;active:boolean})=>access.inactive.includes(team.id)?{...team,active:false}:team);
  const scopes=(body.data.projects as Array<{id:string}>).map(project=>({id:`fixture-${project.id}`,projectId:project.id,teamId:access.teamIds[0],version:1}));
  body.data.access={...(body.data.access??{}),mode:access.mode??'ENFORCED',version:1,workspaceAdmin:false,
   manageableTeamIds:access.allowed??access.teamIds,memberships:body.data.access?.memberships??[],projectTeams:scopes};
  await route.fulfill({response,json:body});
 });
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.sidebar-identity')).toContainText('Pakkad');
 await page.goto('/projects');await expect(page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true})).toBeVisible();
 expect(access.teamIds.length).toBeGreaterThanOrEqual(2);
}

async function draftIdentity(page:Page){
 return page.evaluate(async()=>{
  const response=await fetch('/api/bootstrap');if(!response.ok)throw Error('bootstrap unavailable');
  const {session}=await response.json();
  const scope=session.workspaceId??session.mode,actor=session.actor.id;
  return {key:`pm-owned-draft:v2:${encodeURIComponent(scope)}:${encodeURIComponent(actor)}:project:new`,actor};
 });
}

async function seedProject(page:Page,key:string,payload:unknown){
 await page.evaluate(({key,payload})=>{const [scope,actorId,kind,draftId]=key.slice('pm-owned-draft:v2:'.length).split(':').map(decodeURIComponent);sessionStorage.setItem(key,JSON.stringify({format:'smartkpi.owner-draft.v2',identity:{scope,actorId,kind,draftId},payload}));},{key,payload});
}

async function openProject(page:Page){
 await page.getByRole('button',{name:'สร้างโปรเจกต์',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'สร้างโปรเจกต์ใหม่'});
 await expect(dialog).toBeVisible();return dialog;
}

test('an existing Project draft stays hidden while its permission is revoked',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {data}=await (await page.request.get('/api/data')).json(),project=data.projects.find((item:{archived:boolean})=>!item.archived);expect(project).toBeTruthy();
 await page.getByRole('button',{name:`แก้ไขโปรเจกต์ ${project.title}`,exact:true}).click();const dialog=page.getByRole('dialog',{name:'แก้ไขโปรเจกต์'});
 await expect(dialog).toBeVisible({timeout:10000});
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill('Owner Project draft retained');
 const refresh=async()=>{await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/data'&&item.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await response;};
 access.allowed=[];await refresh();await expect(dialog).not.toBeVisible();await expect(page.getByText(/ฉบับร่างโปรเจกต์นี้ได้/)).toBeVisible();
 access.allowed=null;await refresh();await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Owner Project draft retained');
});

test('a late synthetic acknowledgment cannot clear a Project draft after permission is revoked',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {data,session}=await (await page.request.get('/api/data')).json(),project=data.projects.find((item:{archived:boolean})=>!item.archived);expect(project).toBeTruthy();
 const key=`pm-owned-draft:v2:${encodeURIComponent(session.workspaceId??session.mode)}:${encodeURIComponent(session.actor.id)}:project:${encodeURIComponent(project.id)}`;
 await page.getByRole('button',{name:`แก้ไขโปรเจกต์ ${project.title}`,exact:true}).click();const dialog=page.getByRole('dialog',{name:'แก้ไขโปรเจกต์'});await expect(dialog).toBeVisible({timeout:10000});
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill('Draft survives late synthetic acknowledgment');await expect.poll(()=>page.evaluate(k=>sessionStorage.getItem(k),key)).not.toBeNull();
 let release:()=>void=()=>{},received:()=>void=()=>{};const held=new Promise<void>(resolve=>{release=resolve;}),arrived=new Promise<void>(resolve=>{received=resolve;});
 await page.route('**/api/commands',async route=>{received();await held;await route.fulfill({status:200,json:{result:{id:project.id,version:project.version+1}}});});
 await dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();await arrived;
 access.allowed=[];await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;await expect(dialog).not.toBeVisible();
 const reply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/commands');release();await reply;await expect(page.getByText('บันทึกแล้ว',{exact:true})).toBeVisible();await page.waitForTimeout(1500);
 expect(await page.evaluate(k=>sessionStorage.getItem(k),key)).not.toBeNull();
});

test('a fresh Project keeps the existing default Team behavior',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const dialog=await openProject(page);
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toBeFocused();
 const description=dialog.locator('textarea');await description.fill('Keep this detail');await expect(description).toBeFocused();
 await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(access.teamIds[0]);
});

test('a valid non-default Project Team survives draft reload and is sent in the synthetic command',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key}=await draftIdentity(page),dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *');
 const initial=await team.inputValue(),selected=access.teamIds.find(id=>id!==initial)!;
 await team.selectOption(selected);const title='Synthetic team recovery '+Date.now();
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill(title);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.fields?.title,key)).toBe(title);
 expect(await page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(selected);
 page.once('dialog',prompt=>prompt.accept());await page.reload();
 const restored=await openProject(page);await expect(restored.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(restored.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
 let sentTeam='';await page.route('**/api/commands',async route=>{sentTeam=route.request().postDataJSON()?.command?.teamId??'';await route.abort();});
 await restored.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();
 await expect.poll(()=>sentTeam).toBe(selected);
});

test('a guarded Project draft without Team metadata requires an explicit Team selection',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page),title='Synthetic legacy project';
 await seedProject(page,key,{fields:{title,description:'Legacy draft',ownerId:actor,startDate:'',dueDate:''},version:0});
 const dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *');
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(team).toHaveValue('');
 await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeDisabled();
 await expect(dialog.getByRole('alert').filter({hasText:/เลือกทีม/})).toBeVisible();
 await expect(team).toHaveAccessibleDescription(/เลือกทีม/);
 let sentTeam='',attempts=0;await page.route('**/api/commands',async route=>{attempts++;sentTeam=route.request().postDataJSON()?.command?.teamId??'';await route.abort();});
 await dialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 await expect(dialog.getByText('กรุณาเลือกทีมของโปรเจกต์',{exact:true})).toBeVisible();expect(attempts).toBe(0);
 await team.selectOption(access.teamIds[1]);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(access.teamIds[1]);
 await dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();
 await expect.poll(()=>sentTeam).toBe(access.teamIds[1]);
});

for(const reason of ['inactive','not-manageable','removed','malformed'] as const){
 test(`a ${reason} saved Team requires reselection without losing Project fields`,async({page})=>{
  const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
  const {key,actor}=await draftIdentity(page),savedTeam=access.teamIds[1],title=`Synthetic ${reason} draft`;
  if(reason==='inactive')access.inactive=[savedTeam];
  if(reason==='not-manageable')access.allowed=access.teamIds.filter(id=>id!==savedTeam);
  const value:unknown=reason==='removed'?'synthetic-removed-team':reason==='malformed'?{id:savedTeam}:savedTeam;
  await seedProject(page,key,{fields:{title,description:'Keep this draft',ownerId:actor,startDate:'',dueDate:''},version:0,teamId:value});
  await page.reload();const dialog=await openProject(page);
  await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
  await expect(dialog.getByLabel('รายละเอียด')).toHaveValue('Keep this draft');
  await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue('');
  await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeDisabled();
  await expect(dialog.getByRole('alert').filter({hasText:/เลือกทีม/})).toBeVisible();
 });
}

test('a Team removed from the latest access data cannot be submitted from an open draft',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *'),initial=await team.inputValue();
 const selected=access.teamIds.find(id=>id!==initial)!;await team.selectOption(selected);
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill('Synthetic access refresh');
 let sentTeam='',attempts=0;await page.route('**/api/commands',async route=>{attempts++;sentTeam=route.request().postDataJSON()?.command?.teamId??'';await route.abort();});
 access.allowed=access.teamIds.filter(id=>id!==selected);
 await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('Synthetic access refresh');
 await expect(team).toHaveValue('');
 await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeDisabled();
 await expect(dialog.getByRole('alert').filter({hasText:/เลือกทีม/})).toBeVisible();
 await dialog.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 await expect(dialog.getByText('กรุณาเลือกทีมของโปรเจกต์',{exact:true})).toBeVisible();expect(attempts).toBe(0);
 await team.selectOption(access.allowed![0]);
 await dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true}).click();
 await expect.poll(()=>sentTeam).toBe(access.allowed![0]);
});

test('a guarded draft without Team metadata still requires a Team choice after an ENFORCED refresh',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[],mode:'COMPATIBILITY'};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page),title='Synthetic compatibility draft';
 await seedProject(page,key,{fields:{title,description:'Keep draft',ownerId:actor,startDate:'',dueDate:''},version:0});
 const dialog=await openProject(page);await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveCount(0);
 access.mode='ENFORCED';await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue('');
 await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeDisabled();
});

test('a revoked Team is not automatically reselected when access later returns',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *'),initial=await team.inputValue();
 const selected=access.teamIds.find(id=>id!==initial)!;await team.selectOption(selected);
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill('Synthetic access restored');
 const refresh=async()=>{
  await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});
  const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/data'&&item.status()===200);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await response;
 };
 access.allowed=access.teamIds.filter(id=>id!==selected);await refresh();await expect(team).toHaveValue('');
 access.allowed=null;await refresh();await expect(team).toHaveValue('');
 await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeDisabled();
 await team.selectOption(selected);await expect(dialog.getByRole('button',{name:'บันทึกโปรเจกต์',exact:true})).toBeEnabled();
});

test('a Team-only change is protected as a draft and restored after reload',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key}=await draftIdentity(page),dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *');
 const initial=await team.inputValue(),selected=access.teamIds.find(id=>id!==initial)!;
 await team.selectOption(selected);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(selected);
 await page.keyboard.press('Escape');await expect(dialog.getByText('ละทิ้งการแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')).toBeVisible();
 await dialog.getByRole('button',{name:'แก้ไขต่อ',exact:true}).click();
 const unloadTypes:string[]=[];page.on('dialog',async prompt=>{unloadTypes.push(prompt.type());await prompt.accept();});
 await page.reload();expect(unloadTypes).toEqual(['beforeunload']);
 const restored=await openProject(page);await expect(restored.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('');
 await expect(restored.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
 await restored.getByLabel('ทีมของโปรเจกต์ *').selectOption(initial);
 await expect.poll(()=>page.evaluate(k=>sessionStorage.getItem(k),key)).toBeNull();
 await page.keyboard.press('Escape');await expect(restored).not.toBeVisible();
});

test('a title-only edit also triggers beforeunload and restores its fields',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key}=await draftIdentity(page),dialog=await openProject(page),title='Synthetic title-only unload';
 await dialog.getByLabel('ชื่อโปรเจกต์ *').fill(title);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.fields?.title,key)).toBe(title);
 const unloadTypes:string[]=[];page.on('dialog',async prompt=>{unloadTypes.push(prompt.type());await prompt.accept();});
 await page.reload();expect(unloadTypes).toEqual(['beforeunload']);
 const restored=await openProject(page);await expect(restored.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
});

test('a Team-only draft remains unsaved when its Team becomes the new default',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key}=await draftIdentity(page),dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *');
 const initial=await team.inputValue(),selected=access.teamIds.find(id=>id!==initial)!;
 await team.selectOption(selected);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(selected);
 access.allowed=[selected];page.on('dialog',prompt=>prompt.accept());await page.reload();
 const restored=await openProject(page);await expect(restored.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
 await page.keyboard.press('Escape');await expect(restored.getByText('ละทิ้งการแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')).toBeVisible();
 await restored.getByRole('button',{name:'แก้ไขต่อ',exact:true}).click();
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(selected);
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamBaseId,key)).toBe(initial);
 access.allowed=null;await page.evaluate(()=>{const original=Date.now.bind(Date);Date.now=()=>original()+61_000;});
 const refreshed=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/data'&&response.status()===200);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 const restoredTeam=restored.getByLabel('ทีมของโปรเจกต์ *');
 await expect.poll(()=>restoredTeam.locator('option').evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value))).toContain(initial);
 await restoredTeam.selectOption(initial);await restoredTeam.selectOption(selected);
 await page.keyboard.press('Escape');await expect(restored.getByText('ละทิ้งการแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')).toBeVisible();
 await restored.getByRole('button',{name:'แก้ไขต่อ',exact:true}).click();await page.reload();
 const recovered=await openProject(page);await expect(recovered.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
});

test('an empty guarded draft keeps an explicit default Team selection unsaved',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page);
 await seedProject(page,key,{fields:{title:'',description:'',ownerId:actor,startDate:'',dueDate:''},version:0});
 const dialog=await openProject(page),team=dialog.getByLabel('ทีมของโปรเจกต์ *');
 await expect(team).toHaveValue('');await team.selectOption(access.teamIds[0]);
 await page.keyboard.press('Escape');await expect(dialog.getByText('ละทิ้งการแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')).toBeVisible();
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamId,key)).toBe(access.teamIds[0]);
});

test('a team-bearing draft without edit metadata is preserved conservatively',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page),selected=access.teamIds[0];
 await seedProject(page,key,{fields:{title:'',description:'',ownerId:actor,startDate:'',dueDate:''},version:0,teamId:selected});
 const dialog=await openProject(page);await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
 await page.keyboard.press('Escape');await expect(dialog.getByText('ละทิ้งการแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')).toBeVisible();
 await expect.poll(()=>page.evaluate(k=>JSON.parse(sessionStorage.getItem(k)??'null')?.payload?.teamHistoryUnknown,key)).toBe(true);
});

test('a stale new-Project draft restores its Team only after explicit draft acceptance',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page),selected=access.teamIds[1],title='Synthetic stale new project';
 await seedProject(page,key,{fields:{title,description:'Older draft',ownerId:actor,startDate:'',dueDate:''},version:1,teamId:selected});
 const dialog=await openProject(page);await expect(dialog.getByText(/มีฉบับร่างจากข้อมูลรุ่นก่อน/)).toBeVisible();
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue('');
 await dialog.getByRole('button',{name:'นำฉบับร่างมาแก้ไข',exact:true}).click();
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveValue(selected);
});

test('an older existing-Project draft still requires explicit use before editing',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const snapshot=await page.evaluate(async()=>{
  const {data,session}=await (await fetch('/api/data')).json();
  const project=data.projects.find((item:{archived:boolean})=>!item.archived);
  return {project,scope:session.workspaceId??session.mode,actor:session.actor.id};
 });
 expect(snapshot.project).toBeTruthy();
 const title='Synthetic older existing project';
 const p=snapshot.project,key=`pm-owned-draft:v2:${encodeURIComponent(snapshot.scope)}:${encodeURIComponent(snapshot.actor)}:project:${encodeURIComponent(p.id)}`;
 await seedProject(page,key,{fields:{title,description:'Older draft',ownerId:p.ownerId,startDate:p.startDate??'',dueDate:p.dueDate??''},version:p.version+1});
 await page.getByRole('button',{name:`แก้ไขโปรเจกต์ ${snapshot.project.title}`,exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'แก้ไขโปรเจกต์'});
 await expect(dialog.getByText(/มีฉบับร่างจากข้อมูลรุ่นก่อน/)).toBeVisible();
 await dialog.getByRole('button',{name:'นำฉบับร่างมาแก้ไข',exact:true}).click();
 await expect(dialog.getByLabel('ชื่อโปรเจกต์ *')).toHaveValue(title);
 await expect(dialog.getByLabel('ทีมของโปรเจกต์ *')).toHaveCount(0);
});

test('an English guarded draft without Team metadata explains the required choice accessibly',async({page})=>{
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 const {key,actor}=await draftIdentity(page);
 await seedProject(page,key,{fields:{title:'Synthetic legacy English',description:'',ownerId:actor,startDate:'',dueDate:''},version:0});
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.getByRole('button',{name:'Create project',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create a project'}),team=dialog.getByLabel('Project Team *');
 await expect(team).toHaveValue('');await expect(team).toHaveAccessibleDescription(/Choose an available Project Team/);
 await expect(dialog.getByRole('button',{name:'Save project',exact:true})).toBeDisabled();
});

test('English mobile keyboard Team selection survives Project draft recovery',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const access:AccessFixture={teamIds:[],allowed:null,inactive:[]};await enforcedDemo(page,access);
 await page.getByRole('button',{name:'English',exact:true}).click();
 await page.getByRole('button',{name:'Create project',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Create a project'}),team=dialog.getByLabel('Project Team *');
 const initial=await team.inputValue();await team.focus();await team.press('ArrowDown');
 await expect(team).not.toHaveValue(initial);const selected=await team.inputValue();
 await dialog.getByLabel('Project title *').fill('Synthetic mobile draft');
 const bounds=await dialog.boundingBox();expect(bounds).not.toBeNull();
 expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.x+bounds!.width).toBeLessThanOrEqual(390);
 page.once('dialog',prompt=>prompt.accept());await page.reload();
 await page.getByRole('button',{name:'Create project',exact:true}).click();
 await expect(page.getByRole('dialog',{name:'Create a project'}).getByLabel('Project Team *')).toHaveValue(selected);
});
