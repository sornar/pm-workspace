import {test,expect,type Page} from '@playwright/test';

async function prepare(page:Page){
 await page.goto('/');await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();await page.goto('/tasks');
 await page.getByRole('button',{name:'Import',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'Import data'});
 await dialog.locator('input[type=file]').setInputFiles({name:'batch.csv',mimeType:'text/csv',buffer:Buffer.from('title,workstream,workType,estimatedHours\nRefresh one,MASTER_DATA,BAU,8\nRefresh two,MASTER_DATA,BAU,8\nRefresh three,MASTER_DATA,BAU,8')});
 await expect(dialog).toContainText('Ready: 3');return dialog;
}

test('three confirmed import writes use one final narrow workspace refresh',async({page})=>{
 const dialog=await prepare(page);let contextReads=0,legacyReads=0,writes=0;
 page.on('request',req=>{const pathname=new URL(req.url()).pathname;if(pathname==='/api/task-context')contextReads++;if(pathname==='/api/data')legacyReads++;if(pathname==='/api/commands')writes++;});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();
 await expect(dialog).toContainText('Saved: 3');await expect(dialog.getByRole('button',{name:'Clear batch / choose new file'})).toBeEnabled();
 expect(writes).toBe(3);expect(contextReads).toBe(1);expect(legacyReads).toBe(0);
});

for(const failure of ['conflict','uncertain'] as const)test(`import ${failure} stops remaining rows and refreshes once`,async({page})=>{
 const dialog=await prepare(page);let contextReads=0,legacyReads=0,writes=0;
 page.on('request',req=>{const pathname=new URL(req.url()).pathname;if(pathname==='/api/task-context')contextReads++;if(pathname==='/api/data')legacyReads++;});
 await page.route('**/api/commands',async route=>{writes++;if(failure==='conflict')await route.fulfill({status:409,json:{error:{code:'CONFLICT',message:'Test version conflict',outcome:'not_committed'}}});else{await route.fetch();await route.abort('failed');}});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();
 await expect(dialog).toContainText(failure==='conflict'?'Errors: 1':'Checking: 1');
 await expect(dialog.getByRole('button',{name:'Import valid rows / retry'})).toBeEnabled();
 expect(writes).toBe(1);expect(contextReads).toBe(1);expect(legacyReads).toBe(0);
});

test('stopping an import confirms current row and refreshes once',async({page})=>{
 const dialog=await prepare(page);let contextReads=0,legacyReads=0,writes=0;let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 page.on('request',req=>{const pathname=new URL(req.url()).pathname;if(pathname==='/api/task-context')contextReads++;if(pathname==='/api/data')legacyReads++;});
 await page.route('**/api/commands',async route=>{writes++;await gate;await route.continue();});
 await dialog.getByRole('button',{name:'Import valid rows / retry'}).click();
 await expect(dialog.getByRole('button',{name:'Stop after current row'})).toBeVisible();
 await dialog.getByRole('button',{name:'Stop after current row'}).click();release();
 await expect(dialog).toContainText('Saved: 1');await expect(dialog.getByRole('button',{name:'Import valid rows / retry'})).toBeEnabled();
 expect(writes).toBe(1);expect(contextReads).toBe(1);expect(legacyReads).toBe(0);
});
