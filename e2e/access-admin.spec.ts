import {test,expect} from '@playwright/test';

test.describe.configure({timeout:60_000});

async function loginPm(page:any){
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('access-admin')).toBeVisible();
}

async function logout(page:any){
 await page.evaluate(async()=>{
  const data=await (await fetch('/api/data')).json();
  await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},body:'{}'});
 });
 await page.reload();
}

async function restoreCompatibility(page:any){
 await page.goto('/');
 // Navigation completes before React resolves the session. Wait for either real state
 // before deciding whether sign-out is needed; otherwise cleanup can skip a live user.
 await expect(page.locator('.workspace-layout').or(page.getByRole('button',{name:/Pakkad · Demo PM/}))).toBeVisible();
 const active=await page.locator('.workspace-layout').isVisible();
 if(active)await logout(page);
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.locator('.workspace-layout')).toBeVisible();
 await page.evaluate(async()=>{
  let workspace=await fetch('/api/data').then(response=>response.json());
  const send=async(command:unknown)=>{const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':workspace.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command})});if(!response.ok)throw Error(await response.text());};
  const mali=workspace.data.members.find((member:{name:string})=>member.name==='Mali · Demo');
  const membership=workspace.data.access?.memberships.find((row:{memberId:string;teamId:string})=>row.memberId===mali?.id&&row.teamId==='MASTER_ORDER_ALLOCATION');
  if(mali&&membership&&(membership.role!=='TEAM_MEMBER'||!membership.active))await send({type:'SET_MEMBER_TEAM_ROLE',memberId:mali.id,teamId:'MASTER_ORDER_ALLOCATION',expectedVersion:membership.version,role:'TEAM_MEMBER',active:true});
  workspace=await fetch('/api/data').then(response=>response.json());
  if(workspace.data.access?.mode!=='COMPATIBILITY')await send({type:'SET_ACCESS_CUTOVER_MODE',version:workspace.data.access.version,mode:'COMPATIBILITY'});
 });
 const restored=await (await page.request.get('/api/data')).json();
 expect(restored.data.access.mode).toBe('COMPATIBILITY');
 const mali=restored.data.members.find((member:{name:string})=>member.name==='Mali · Demo');
 expect(restored.data.access.memberships.find((row:{memberId:string;teamId:string})=>row.memberId===mali?.id&&row.teamId==='MASTER_ORDER_ALLOCATION')).toMatchObject({role:'TEAM_MEMBER',active:true});
}

test.afterEach(async({page})=>{await restoreCompatibility(page);});

test('Workspace Admin enforces a clean cutover and Team PM is constrained to the assigned Team',async({page})=>{
 await loginPm(page);
 const access=page.getByTestId('access-admin');
 await expect(access.getByTestId('access-mode')).toContainText('COMPATIBILITY');
 await expect(access.getByTestId('access-preflight-status')).toContainText(/พร้อม|Ready/);
 await expect(access.getByTestId('project-scope-prj_q4').getByRole('checkbox')).toHaveCount(3);
 const mali=access.getByLabel('Access role Mali · Demo MASTER&ORDER ALLOCATION');
 const workspaceAdmin=access.getByLabel('Access role Pakkad · Demo PM MASTER&ORDER ALLOCATION');
 await expect(workspaceAdmin).toBeVisible();
 const membershipResponse=page.waitForResponse((response:any)=>response.url().endsWith('/api/commands')&&response.request().method()==='POST');
 await mali.selectOption('TEAM_PM');
 expect((await membershipResponse).status()).toBe(200);
 await expect(mali).toHaveValue('TEAM_PM');
 await access.getByRole('button',{name:/บังคับใช้สิทธิ์ตามทีม|Enforce scoped access/}).click();
 await expect(access.getByTestId('access-mode')).toContainText('ENFORCED');
 await expect(workspaceAdmin).toHaveCount(0);
 await logout(page);
 await page.getByRole('button',{name:/Mali · Demo/}).click();
 await expect(page.locator('.sidebar-identity')).toContainText('Team PM');
 const memberAccess=page.getByTestId('access-admin');
 await expect(memberAccess).toBeVisible();
 await expect(memberAccess.getByTestId('access-team-MASTER_ORDER_ALLOCATION')).toBeVisible();
 await expect(memberAccess.getByTestId('access-team-DATA_REPORT')).toHaveCount(0);
 await expect(memberAccess.getByTestId('access-team-DEMAND_SUPPLY')).toHaveCount(0);
 await expect(memberAccess.getByTestId('access-project-scopes')).toHaveCount(0);
 const workstreams=page.getByRole('region',{name:'กลุ่มงาน',exact:true});
 await expect(workstreams.getByRole('heading',{name:'MASTER&ORDER ALLOCATION',exact:true})).toBeVisible();
 await expect(workstreams.getByRole('heading',{name:'DATA&REPORT',exact:true})).toHaveCount(0);
 await expect(workstreams.getByRole('heading',{name:'DEMAND&SUPPLY',exact:true})).toHaveCount(0);
 await workstreams.getByRole('button',{name:'สร้างกลุ่มงาน',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'สร้างกลุ่มงานใหม่',exact:true});
 const team=dialog.getByLabel('ทีม *');
 await expect(team.locator('option')).toHaveCount(1);
 await expect(team).toHaveValue('MASTER_ORDER_ALLOCATION');
 const scopedWorkstream=`Scoped ${Date.now()}`;
 await dialog.getByLabel('ชื่อกลุ่มงาน *').fill(scopedWorkstream);
 await dialog.getByRole('button',{name:'บันทึกกลุ่มงาน'}).click();
 await expect(dialog).not.toBeVisible();
 await expect(workstreams.getByRole('heading',{name:scopedWorkstream,exact:true})).toBeVisible();
 const status=await page.evaluate(async()=>{
  const data=await (await fetch('/api/data')).json();
  return (await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command:{type:'SET_MEMBER_TEAM_ROLE',memberId:'demo_narin',teamId:'DATA_REPORT',expectedVersion:1,role:'TEAM_PM',active:true}})})).status;
 });
 expect(status).toBe(403);
});

test('Access administration remains contained on a 320px viewport',async({page})=>{
 await page.setViewportSize({width:320,height:800});
 await loginPm(page);
 await expect(page.getByTestId('access-admin')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
