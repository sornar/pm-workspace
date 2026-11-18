import {test,expect} from '@playwright/test';

async function loginAdmin(page:any){
 await page.goto('/settings');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('provisioning-settings')).toBeVisible();
}

test('Workspace Admin configures SCIM without returning source secrets and confirms authoritative source switch',async({page})=>{
 await loginAdmin(page);
 const panel=page.getByTestId('provisioning-settings');
 await expect(panel.getByTestId('provisioning-mode')).toContainText('MANUAL');
 const before=await page.evaluate(async()=>await (await fetch('/api/provisioning')).json());
 expect(before.scimTokenHashes).toBeUndefined();
 expect(before.scimTokenConfigured).toBe(false);

 await panel.getByRole('combobox',{name:'Source',exact:true}).selectOption('SCIM');
 await panel.getByLabel('External Group ID').fill('scim-team-a');
 await panel.getByLabel('Display name').fill('SCIM Team A');
 await panel.getByLabel('Role').selectOption('TEAM_PM');
 await panel.getByRole('combobox',{name:'Team',exact:true}).selectOption('MASTER_ORDER_ALLOCATION');
 await panel.getByRole('button',{name:'Add mapping'}).click();
 await expect(panel.getByText('SCIM Team A',{exact:true})).toBeVisible();

 await panel.getByRole('button',{name:/Create token|Rotate token/}).click();
 const oneTime=panel.getByTestId('issued-scim-token');
 await expect(oneTime).toBeVisible();
 const token=await oneTime.locator('code').innerText();
 expect(token).toMatch(/^scim_[0-9a-f]{64}$/);
 const safe=await page.evaluate(async()=>await (await fetch('/api/provisioning')).json());
 expect(JSON.stringify(safe)).not.toContain(token);
 expect(safe.scimTokenHashes).toBeUndefined();
 expect(safe.scimTokenConfigured).toBe(true);

 await panel.getByLabel('Authoritative provisioning source').selectOption('SCIM');
 await expect(panel.getByTestId('provisioning-preflight')).toContainText('Ready');
 page.once('dialog',async dialog=>{expect(dialog.type()).toBe('confirm');expect(dialog.message()).toContain('MANUAL');expect(dialog.message()).toContain('SCIM');await dialog.accept();});
 await panel.getByRole('button',{name:'Switch source'}).click();
 await expect(panel.getByTestId('provisioning-mode')).toContainText('SCIM');
 await page.reload();
 await expect(page.getByTestId('issued-scim-token')).toHaveCount(0);
 await expect(page.getByTestId('provisioning-mode')).toContainText('SCIM');
});

test('Team member cannot read enterprise provisioning and provisioning settings remain contained at 320px',async({page})=>{
 await page.setViewportSize({width:320,height:800});
 await loginAdmin(page);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.evaluate(async()=>{const data=await (await fetch('/api/data')).json();await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':data.session.csrf},body:'{}'});});
 await page.reload();
 const login=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/demo'&&response.request().method()==='POST'&&response.status()===200);
 await page.getByRole('button',{name:/Narin · Demo/}).click();
 await login;
 await expect(page.getByTestId('provisioning-settings')).toHaveCount(0);
 const status=await page.evaluate(async()=>({status:(await fetch('/api/provisioning')).status}));
 expect(status.status).toBe(403);
 await page.goto('/settings');
 await expect(page.getByTestId('provisioning-settings')).toHaveCount(0);
});
