import {test,expect,type Page} from '@playwright/test';
import {signInDemo} from './demo-sign-in';

async function login(page:Page){
 await page.goto('/tasks');
 await signInDemo(page,/Pakkad · Demo PM/);
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('task filters can be saved, cleared and restored',async({page})=>{
 await login(page);
 const taskQueries:string[]=[];page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/tasks')taskQueries.push(url.search);});
 await page.goto('/tasks?queue=overdue&view=table');
 await page.getByRole('button',{name:'Save current view'}).click();
 await page.getByLabel('View name').fill('Overdue table');
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await page.getByRole('button',{name:'Clear filters'}).click();
 await page.getByRole('button',{name:'Saved views'}).click();
 await page.getByRole('button',{name:'Overdue table',exact:true}).click();
 await expect(page).toHaveURL(/queue=overdue/);
 await expect.poll(()=>taskQueries.at(-1)??'').toContain('queue=overdue');
 expect(taskQueries.at(-1)).not.toContain('cursor=');
});

test('saved views can be renamed and deleted without changing business activity',async({page})=>{
 await login(page);
 await page.goto('/tasks?queue=overdue');
 await page.getByRole('button',{name:'Save current view'}).click();
 await page.getByLabel('View name').fill('Overdue old');
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await page.getByRole('button',{name:'Saved views'}).click();
 await page.getByRole('button',{name:'Rename Overdue old'}).click();
 await page.getByLabel('View name').fill('Overdue renamed');
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await page.getByRole('button',{name:'Saved views'}).click();
 await expect(page.getByRole('button',{name:'Overdue renamed',exact:true})).toBeVisible();
 page.once('dialog',dialog=>void dialog.accept());
 await page.getByRole('button',{name:'Delete Overdue renamed'}).click();
 await expect(page.getByRole('button',{name:'Overdue renamed',exact:true})).toHaveCount(0);
 const activity=await page.request.get('/api/activity?limit=50');
 expect(activity.ok()).toBeTruthy();
 const body=await activity.json();
 expect(body.actions).not.toContain('SAVE_VIEW');
 expect(body.actions).not.toContain('DELETE_VIEW');
});

test('FTE filters can be saved and restored',async({page})=>{
 await login(page);
 await page.goto('/fte?team=MASTER_ORDER_ALLOCATION&workType=PROJECT');
 await page.getByRole('button',{name:'Save current view'}).click();
 await page.getByLabel('View name').fill('Project FTE');
 await page.getByRole('button',{name:'Save view',exact:true}).click();
 await page.getByRole('button',{name:'Clear filters'}).click();
 await page.getByRole('button',{name:'Saved views'}).click();
 await page.getByRole('button',{name:'Project FTE',exact:true}).click();
 await expect(page).toHaveURL(/workType=PROJECT/);
});
