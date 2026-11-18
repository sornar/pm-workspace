import {test,expect,type Page} from '@playwright/test';

async function login(page:Page){
 await page.goto('/');
 await page.getByRole('button',{name:/Pakkad · Demo PM/}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
 await page.getByRole('button',{name:'English',exact:true}).click();
}

test('notification center shows unread state, marks read through commands, and opens the authoritative deep link',async({page})=>{
 let read=false;
 await page.route('**/api/notifications?**',route=>route.fulfill({status:200,json:{
  items:[{id:'note_task1',recipientId:'pm',ruleId:'rule1',occurrenceId:'occ1',subjectKey:'task:demo_task_03',title:'Task follow-up',summary:'Ordering task needs attention',href:'/tasks?task=demo_task_03',severity:'REMINDER',createdAt:'2026-09-19T03:00:00.000Z',readAt:read?'2026-09-19T03:05:00.000Z':null,version:read?2:1}],
  nextCursor:null,
  unreadCount:read?0:1
 }}));
 await page.route('**/api/commands',async route=>{
  const envelope=route.request().postDataJSON();
  if(envelope.command?.type!=='MARK_NOTIFICATION_READ'){await route.continue();return;}
  expect(envelope.command).toEqual({type:'MARK_NOTIFICATION_READ',id:'note_task1',version:1});
  read=true;
  await route.fulfill({status:200,json:{result:{id:'note_task1',version:2}}});
 });
 await login(page);
 const trigger=page.getByRole('button',{name:'Notifications'});
 await expect(page.locator('.notification-badge')).toHaveText('1');
 await trigger.click();
 const dialog=page.getByRole('dialog',{name:'Notifications'});
 await expect(dialog).toBeVisible();
 await expect(dialog.getByText('Latest reported unread count: 1.',{exact:true})).toBeVisible();
 await expect(dialog.getByText('Task follow-up')).toBeVisible();
 await dialog.getByRole('button',{name:'Mark read'}).click();
 await expect(page.locator('.notification-badge')).toHaveCount(0);
 await expect(dialog.getByText('Latest reported unread count: 0.',{exact:true})).toBeVisible();
 await dialog.getByRole('link',{name:/Task follow-up/}).click();
 await expect(page).toHaveURL(/\/tasks\?task=demo_task_03/);
 await expect(page.getByRole('dialog',{name:/Task details/})).toBeVisible();
});

test('notification dialog closes with Escape and restores focus to its trigger',async({page})=>{
 await page.route('**/api/notifications?**',route=>route.fulfill({status:200,json:{items:[],nextCursor:null,unreadCount:0}}));
 await login(page);
 const trigger=page.getByRole('button',{name:'Notifications'});
 await trigger.click();
 await expect(page.getByRole('dialog',{name:'Notifications'})).toBeVisible();
 await page.keyboard.press('Escape');
 await expect(page.getByRole('dialog',{name:'Notifications'})).toHaveCount(0);
 await expect(trigger).toBeFocused();
});
