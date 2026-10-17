import {test,expect,type Page} from '@playwright/test';

async function login(page:Page,member='Pakkad · Demo PM'){
 await page.goto('/');
 await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('PM administers disabled-by-default automation rules and endpoints without exposing secrets',async({page})=>{
 let rules:any[]=[{id:'rule_one',teamId:null,name:'Due reminder',enabled:false,condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:'2026-09-19T03:00:00.000Z',updatedAt:'2026-09-19T03:00:00.000Z',deletedAt:null}];
 let endpoints:any[]=[{id:'endpoint_one',name:'Ops webhook',url:'https://hooks.example.com/pm',active:true,version:1,createdBy:'pm',createdAt:'2026-09-19T03:00:00.000Z',updatedAt:'2026-09-19T03:00:00.000Z',deletedAt:null,deliveryStatus:'READY'}];
 await page.route('**/api/automation/rules',route=>route.fulfill({status:200,json:{items:rules}}));
 await page.route('**/api/automation/endpoints',route=>route.fulfill({status:200,json:{items:endpoints}}));
 await page.route('**/api/commands',async route=>{
  const envelope=route.request().postDataJSON(),command=envelope.command;
  if(!String(command?.type).includes('AUTOMATION')&&!String(command?.type).includes('INTEGRATION')){await route.continue();return;}
  if(command.type==='CREATE_AUTOMATION_RULE')rules=[...rules,{id:'rule_two',teamId:command.teamId??null,name:command.name,enabled:false,condition:command.condition,effects:command.effects,version:1,createdBy:'pm',createdAt:'2026-09-19T03:00:00.000Z',updatedAt:'2026-09-19T03:00:00.000Z',deletedAt:null}];
  if(command.type==='UPDATE_AUTOMATION_RULE')rules=rules.map(rule=>rule.id===command.id?{...rule,...command.patch,version:rule.version+1}:rule);
  if(command.type==='DELETE_AUTOMATION_RULE')rules=rules.filter(rule=>rule.id!==command.id);
  if(command.type==='CREATE_INTEGRATION_ENDPOINT'){
   expect(route.request().headers()['x-integration-secret']).toBe('new-secret-value');
   endpoints=[...endpoints,{id:'endpoint_two',name:command.name,url:command.url,active:true,version:1,createdBy:'pm',createdAt:'2026-09-19T03:00:00.000Z',updatedAt:'2026-09-19T03:00:00.000Z',deletedAt:null,deliveryStatus:'READY'}];
  }
  await route.fulfill({status:200,json:{result:{id:command.id??(command.type==='CREATE_AUTOMATION_RULE'?'rule_two':'endpoint_two'),version:1}}});
 });
 await login(page);await page.goto('/settings?section=automation');
 const panel=page.getByRole('region',{name:'Workflow automation'});
 await expect(panel.getByText(/does not approve or change business records/i)).toBeVisible();
 await expect(panel.getByText('Due reminder')).toBeVisible();
 await expect(panel.getByText(/Task due in 1 day/)).toBeVisible();
 await panel.getByRole('button',{name:'Enable Due reminder'}).click();
 await expect(panel.getByRole('button',{name:'Disable Due reminder'})).toBeVisible();
 await panel.getByRole('button',{name:'New rule'}).click();
 const ruleDialog=page.getByRole('dialog',{name:'Create automation rule'});await ruleDialog.getByLabel('Rule name').fill('Overdue escalation');await ruleDialog.getByRole('button',{name:'Save rule'}).click();
 await expect(panel.getByText('Overdue escalation')).toBeVisible();
 await expect(panel.getByText('Ops webhook')).toBeVisible();
 await expect(panel).not.toContainText('encryptedSecret');
 await panel.getByRole('button',{name:'New endpoint'}).click();
 const endpointDialog=page.getByRole('dialog',{name:'Create webhook endpoint'});await endpointDialog.getByLabel('Endpoint name').fill('Finance webhook');await endpointDialog.getByLabel('HTTPS URL').fill('https://hooks.example.com/finance');await endpointDialog.getByLabel('Shared secret').fill('new-secret-value');await endpointDialog.getByRole('button',{name:'Save endpoint'}).click();
 await expect(panel.getByText('Finance webhook')).toBeVisible();
});

test('Team PM administers only assigned-Team rules without gaining workspace endpoint administration',async({page})=>{
 const teamId='MASTER_ORDER_ALLOCATION',rule={id:'team-rule',teamId,name:'Team reminder',enabled:false,condition:{type:'TASK_DUE_IN',days:1},effects:[{type:'IN_APP',audience:'OWNER'}],version:1,createdBy:'pm',createdAt:'2026-09-19T03:00:00.000Z',updatedAt:'2026-09-19T03:00:00.000Z',deletedAt:null};
 let endpointReads=0;
 await page.route('**/api/bootstrap',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(body.session?.actor?.name?.includes('Mali'))body.actorScope={memberId:body.session.actor.id,workspaceRole:'USER',teamRoles:[{teamId,role:'TEAM_PM'}],visibleTeamIds:[teamId],capabilities:['team.manage','project.manage','task.manage','task.review','fte.review','governance.decide','planning.manage','automation.manage','portfolio.read']};await route.fulfill({response,json:body});});
 await page.route('**/api/data',async route=>{const response=await route.fetch();if(response.status()!==200){await route.fulfill({response});return;}const body=await response.json();if(body.session?.actor?.name?.includes('Mali'))body.data.access={...(body.data.access??{}),mode:'ENFORCED',version:1,workspaceAdmin:false,manageableTeamIds:[teamId],memberships:body.data.access?.memberships??[],projectTeams:body.data.access?.projectTeams??[]};await route.fulfill({response,json:body});});
 await page.route('**/api/automation/rules',route=>route.fulfill({status:200,json:{items:[rule]}}));
 await page.route('**/api/automation/endpoints',route=>{endpointReads++;return route.fulfill({status:403,json:{error:{code:'FORBIDDEN',message:'Workspace Admin only'}}});});
 await login(page,'Mali · Demo');await page.goto('/settings?section=automation');
 const panel=page.getByRole('region',{name:'Workflow automation'});await expect(panel).toBeVisible();await expect(panel.getByText('Team reminder')).toBeVisible();
 await expect(panel.getByRole('button',{name:'New endpoint'})).toHaveCount(0);expect(endpointReads).toBe(0);
 await panel.getByRole('button',{name:'New rule'}).click();const dialog=page.getByRole('dialog',{name:'Create automation rule'});await expect(dialog.getByLabel('Rule scope')).toHaveValue(teamId);await expect(dialog.getByLabel('Rule scope').getByRole('option',{name:/Workspace/i})).toHaveCount(0);
});

test('member cannot see automation administration and mobile settings remain width-safe',async({page})=>{
 await page.setViewportSize({width:320,height:800});await login(page,'Mali · Demo');await page.goto('/settings?section=automation');
 await expect(page.getByRole('region',{name:'Workflow automation'})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
