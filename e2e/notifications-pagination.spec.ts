import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect,type Page} from '@playwright/test';
import {buildTopbarScope} from '../tests/support/build-topbar-scope';
import type {} from '../tests/support/topbar-scope-harness';

// The component harness supplies synthetic responses and blocks real network.
const notification=(id:string,title:string)=>({id,recipientId:'synthetic-a',ruleId:'synthetic-rule',occurrenceId:'synthetic-occurrence',subjectKey:'task:synthetic',title,summary:'Synthetic notification',href:'/tasks?task=synthetic',severity:'REMINDER',createdAt:'2026-09-19T03:00:00.000Z',readAt:null,version:1});
const firstPage=()=>({items:[notification('note_one','Newest notification')],nextCursor:'note_one',unreadCount:2});
const lastPage=()=>({items:[notification('note_two','Older notification')],nextCursor:null,unreadCount:2});
async function request(page:Page,after=0){
 await expect.poll(async()=>page.evaluate(last=>window.__topbarScope.requests().filter(row=>row.url.startsWith('/api/notifications?')&&row.id>last).length,after)).toBeGreaterThan(0);
 return page.evaluate(last=>window.__topbarScope.requests().find(row=>row.url.startsWith('/api/notifications?')&&row.id>last)!,after);
}
async function reply(page:Page,id:number,body:unknown,status=200){await page.evaluate(([key,payload,code])=>window.__topbarScope.reply(key,payload,code),[id,body,status] as [number,unknown,number]);}
let bundle:string;
test.beforeAll(async({browserName},info)=>{if(browserName!=='chromium')throw Error('Chromium required');mkdirSync(info.project.outputDir,{recursive:true});bundle=path.join(info.project.outputDir,`notification-pagination-${info.workerIndex}.js`);await buildTopbarScope(bundle);});
test.beforeEach(async({page})=>{await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__topbarScope?.dispose());});

async function open(page:Page){
 await page.evaluate(()=>window.__topbarScope.start('notifications'));await page.getByRole('button',{name:'English',exact:true}).click();
 const initial=await request(page);await reply(page,initial.id,firstPage());
 await page.getByRole('button',{name:'Notifications',exact:true}).click();
 const refresh=await request(page,initial.id);await reply(page,refresh.id,firstPage());
 await expect(page.getByText('Newest notification')).toBeVisible();return refresh.id;
}

test('loads one older page, deduplicates IDs and keeps focus in the dialog',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'}),button=panel.getByRole('button',{name:'Load older',exact:true});
 await button.focus();await button.press('Enter');const next=await request(page,first);
 expect(new URL(next.url,'http://synthetic.invalid').searchParams.get('cursor')).toBe('note_one');
 await expect(page.getByText('Newest notification')).toBeVisible();await expect(page.locator('.notification-badge')).toHaveText('2');
 await reply(page,next.id,{items:[notification('note_one','Duplicate notification'),notification('note_two','Older notification')],nextCursor:null,unreadCount:1});
 await expect(page.getByText('Older notification',{exact:true})).toBeVisible();await expect(page.getByText('Newest notification',{exact:true})).toBeVisible();await expect(panel.locator('.notification-item')).toHaveCount(2);await expect(page.locator('.notification-badge')).toHaveText('1');
 await expect.poll(()=>page.evaluate(()=>Boolean(document.querySelector('.notification-panel')?.contains(document.activeElement)))).toBe(true);
});

test('a duplicate read row does not remove the focused mark-read control',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();
 const older=await request(page,first),mark=panel.locator('.notification-item').filter({hasText:'Newest notification'}).getByRole('button',{name:'Mark read'});await mark.focus();
 await reply(page,older.id,{items:[{...notification('note_one','Duplicate notification'),readAt:'2026-09-19T04:00:00.000Z'},notification('note_two','Older notification')],nextCursor:null,unreadCount:1});
 await expect(mark).toBeFocused();await expect(page.getByText('Newest notification',{exact:true})).toBeVisible();
});

test('an empty cursor offers refresh instead of an inert paging button',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('notifications'));await page.getByRole('button',{name:'English',exact:true}).click();const initial=await request(page);
 const invalid={items:[notification('note_one','Newest notification')],nextCursor:'',unreadCount:1};await reply(page,initial.id,invalid);
 await page.getByRole('button',{name:'Notifications',exact:true}).click();const refresh=await request(page,initial.id);await reply(page,refresh.id,invalid);
 const panel=page.getByRole('dialog',{name:'Notifications'});await expect(panel.getByRole('alert')).toContainText('may be incomplete');
 await expect(panel.getByRole('button',{name:'Load older',exact:true})).toHaveCount(0);await panel.getByRole('button',{name:'Refresh notifications',exact:true}).click();
 const next=await request(page,refresh.id);expect(new URL(next.url,'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);await reply(page,next.id,firstPage());
});

test('refreshing an unconfirmed mark checks status without repeating the command',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await page.evaluate(()=>window.__topbarScope.mutationMode('null'));
 await panel.getByRole('button',{name:'Mark read',exact:true}).click();await expect(panel.getByRole('alert')).toContainText('could not be confirmed');
 await panel.getByRole('button',{name:'Refresh status',exact:true}).click();const refresh=await request(page,first);
 expect(new URL(refresh.url,'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);
 await reply(page,refresh.id,{items:[{...notification('note_one','Newest notification'),readAt:'2026-09-19T04:00:00.000Z',version:2}],nextCursor:null,unreadCount:0});
 await expect(panel.getByText('Not confirmed')).toBeVisible();await expect(panel.getByRole('button',{name:'Mark read'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('a failed older-page request keeps rows and can retry the same cursor',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();
 const older=await request(page,first);await reply(page,older.id,{error:{code:'UNAVAILABLE',message:'Synthetic older-page failure'}},503);
 await expect(page.getByText('Newest notification')).toBeVisible();await expect(panel.getByRole('alert')).toContainText('Unable to load older notifications');
 await panel.getByRole('button',{name:'Retry',exact:true}).click();const retry=await request(page,older.id);
 expect(new URL(retry.url,'http://synthetic.invalid').searchParams.get('cursor')).toBe('note_one');await reply(page,retry.id,lastPage());
 await expect(page.getByText('Older notification',{exact:true})).toBeVisible();await expect(page.getByText('Synthetic older-page failure')).toHaveCount(0);
});

test('rapid load-older activations send just one request',async({page})=>{
 const first=await open(page);
 await page.evaluate(()=>{const button=[...document.querySelectorAll<HTMLButtonElement>('.notification-panel button')].find(item=>item.textContent?.includes('Load older'));if(!button)throw Error('Missing load older button');button.click();button.click();});
 const older=await request(page,first);expect((await page.evaluate(()=>window.__topbarScope.requests())).filter(item=>item.id>first)).toHaveLength(1);
 await reply(page,older.id,lastPage());await expect(page.getByText('Older notification',{exact:true})).toBeVisible();
});

test('a repeated server cursor stops paging and offers a fresh list',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();
 const older=await request(page,first);await reply(page,older.id,{items:[notification('note_two','Older notification')],nextCursor:'note_one',unreadCount:2});
 await expect(panel.getByRole('alert')).toContainText('may be incomplete');await expect(panel.getByRole('button',{name:'Load older',exact:true})).toHaveCount(0);
 await panel.getByRole('button',{name:'Refresh notifications',exact:true}).click();const refresh=await request(page,older.id);
 expect(new URL(refresh.url,'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);await reply(page,refresh.id,firstPage());
});

test('a two-cursor cycle stops rather than repeating a page',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();
 const second=await request(page,first);await reply(page,second.id,{items:[notification('note_two','Older notification')],nextCursor:'note_two',unreadCount:2});
 await panel.getByRole('button',{name:'Load older',exact:true}).click();const third=await request(page,second.id);
 await reply(page,third.id,{items:[notification('note_three','Oldest notification')],nextCursor:'note_one',unreadCount:2});
 await expect(panel.getByRole('alert')).toContainText('may be incomplete');await expect(panel.getByRole('button',{name:'Load older',exact:true})).toHaveCount(0);
});

test('reopening while an older page is pending invalidates its response',async({page})=>{
 const first=await open(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});await page.getByRole('button',{name:'Load older',exact:true}).click();
 const older=await request(page,first);await trigger.click();await trigger.click();const refresh=await request(page,older.id);
 await reply(page,refresh.id,{items:[notification('fresh','Fresh notification')],nextCursor:null,unreadCount:1});await reply(page,older.id,lastPage());
 await expect(page.getByText('Fresh notification')).toBeVisible();await expect(page.getByText('Older notification',{exact:true})).toHaveCount(0);
});

test('an expired cursor offers an explicit refresh of the first page',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();
 const older=await request(page,first);await reply(page,older.id,{error:{code:'VALIDATION',message:'Invalid notification cursor.'}},400);
 await expect(page.getByText('Newest notification')).toBeVisible();await panel.getByRole('button',{name:'Refresh notifications',exact:true}).click();
 const refresh=await request(page,older.id);expect(new URL(refresh.url,'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);
 await reply(page,refresh.id,{items:[notification('new_current','Refreshed notification')],nextCursor:null,unreadCount:1});
 await expect(page.getByText('Refreshed notification')).toBeVisible();await expect(page.getByText('Newest notification')).toHaveCount(0);
});

for(const status of [200,503] as const)test(`an older-page response ${status} from a stale scope is ignored`,async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();const older=await request(page,first);
 await page.evaluate(()=>window.__topbarScope.pending());await expect(page.getByText('Newest notification')).toHaveCount(0);
 await page.evaluate(()=>window.__topbarScope.ready());const fresh=await request(page,older.id);await reply(page,fresh.id,{items:[notification('fresh','Fresh notification')],nextCursor:null,unreadCount:1});
 await reply(page,older.id,status===200?lastPage():{error:{message:'Synthetic stale paging error'}},status);
 await expect(page.getByText('Fresh notification')).toBeVisible();await expect(page.getByText('Older notification',{exact:true})).toHaveCount(0);await expect(page.getByText('Synthetic stale paging error')).toHaveCount(0);
});

test('a load-older control captured before synchronous invalidation cannot dispatch',async({page})=>{
 const first=await open(page);await page.evaluate(async()=>{const button=[...document.querySelectorAll<HTMLButtonElement>('.notification-panel button')].find(item=>item.textContent?.includes('Load older'));if(!button)throw Error('Missing load older button');await window.__topbarScope.pending(false);button.click();});
 expect((await page.evaluate(()=>window.__topbarScope.requests())).filter(item=>item.id>first)).toHaveLength(0);
});

test('marking an older notification restores fresh rows without repeating the command',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();const older=await request(page,first);await reply(page,older.id,lastPage());
 await panel.locator('.notification-item').filter({hasText:'Older notification'}).getByRole('button',{name:'Mark read'}).click();
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);const refresh=await request(page,older.id);expect(new URL(refresh.url,'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);
 await reply(page,refresh.id,{items:[notification('note_one','Newest notification'),{...notification('note_two','Older notification'),readAt:'2026-09-19T04:00:00.000Z',version:2}],nextCursor:null,unreadCount:1});
 await expect(panel.getByText('Older notification',{exact:true})).toBeVisible();await expect(panel.locator('.notification-item').filter({hasText:'Older notification'}).getByRole('button',{name:'Mark read'})).toHaveCount(0);await expect(page.locator('.notification-badge')).toHaveText('1');
 await expect.poll(()=>page.evaluate(()=>Boolean(document.querySelector('.notification-panel')?.contains(document.activeElement)))).toBe(true);
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('qualifies the latest reported count when pages have different read states',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();const older=await request(page,first);
 await reply(page,older.id,{items:[{...notification('note_one','Duplicate notification'),readAt:'2026-09-19T04:00:00.000Z'},notification('note_two','Older notification')],nextCursor:null,unreadCount:0});
 await expect(panel.getByText('Latest reported unread count: 0.')).toBeVisible();await expect(panel.getByText('Loaded notifications may come from different requests and can change.')).toBeVisible();
 await expect(panel.locator('.notification-item').filter({hasText:'Newest notification'}).getByRole('button',{name:'Mark read'})).toBeVisible();
});

test('restores deep history using fresh cursors and offers retry after a partial failure',async({page})=>{
 const items=Array.from({length:120},(_,i)=>notification(`n${i}`,`Notification ${i}`));
 await page.evaluate(()=>window.__topbarScope.start('notifications'));await page.getByRole('button',{name:'English',exact:true}).click();let r=await request(page);
 await reply(page,r.id,{items:items.slice(0,20),nextCursor:'n19',unreadCount:120});await page.getByRole('button',{name:'Notifications',exact:true}).click();r=await request(page,r.id);await reply(page,r.id,{items:items.slice(0,20),nextCursor:'n19',unreadCount:120});
 const panel=page.getByRole('dialog',{name:'Notifications'});
 for(let i=20;i<120;i+=20){await panel.getByRole('button',{name:'Load older',exact:true}).click();r=await request(page,r.id);await reply(page,r.id,{items:items.slice(i,i+20),nextCursor:i+20<120?`n${i+19}`:null,unreadCount:120});}
 await expect(panel.locator('.notification-item')).toHaveCount(120);
 await panel.locator('.notification-item').filter({hasText:'Notification 119'}).getByRole('button',{name:'Mark read'}).click();r=await request(page,r.id);
 expect(new URL(r.url,'http://synthetic.invalid').searchParams.get('limit')).toBe('100');
 const fresh=items.map(item=>({...item,title:`Fresh ${item.title}`}));await reply(page,r.id,{items:fresh.slice(0,100),nextCursor:'n99',unreadCount:119});
 r=await request(page,r.id);expect(new URL(r.url,'http://synthetic.invalid').searchParams.get('cursor')).toBe('n99');expect(new URL(r.url,'http://synthetic.invalid').searchParams.get('limit')).toBe('20');await reply(page,r.id,{error:{message:'Synthetic failure'}},503);
 await expect(panel.locator('.notification-item')).toHaveCount(100);await expect(panel.getByText('Fresh Notification 0',{exact:true})).toBeVisible();await expect(panel.getByText('Notification 119',{exact:true})).toHaveCount(0);
 await panel.getByRole('button',{name:'Retry',exact:true}).click();r=await request(page,r.id);expect(new URL(r.url,'http://synthetic.invalid').searchParams.get('cursor')).toBe('n99');
 await reply(page,r.id,{items:fresh.slice(100),nextCursor:null,unreadCount:119});await expect(panel.locator('.notification-item')).toHaveCount(120);await expect(panel.getByText('Fresh Notification 119',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('an invalidated restoration cannot replace the newly authorized list',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();const r=await request(page,first);await reply(page,r.id,lastPage());
 await panel.locator('.notification-item').filter({hasText:'Older notification'}).getByRole('button',{name:'Mark read'}).click();const stale=await request(page,r.id);
 await page.evaluate(()=>window.__topbarScope.pending());await expect(panel.getByText('Older notification',{exact:true})).toHaveCount(0);
 await page.evaluate(()=>window.__topbarScope.ready());const fresh=await request(page,stale.id);await reply(page,stale.id,{items:[notification('stale','Stale notification')],nextCursor:null,unreadCount:1});
 await reply(page,fresh.id,{items:[notification('fresh','Fresh authorized notification')],nextCursor:null,unreadCount:1});
 await expect(panel.getByText('Fresh authorized notification')).toBeVisible();await expect(panel.getByText('Stale notification')).toHaveCount(0);
});

test('restoration does not take focus after the user moves outside the dialog',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await panel.getByRole('button',{name:'Load older',exact:true}).click();const older=await request(page,first);await reply(page,older.id,lastPage());
 await panel.locator('.notification-item').filter({hasText:'Older notification'}).getByRole('button',{name:'Mark read'}).click();const refresh=await request(page,older.id);
 await page.getByRole('button',{name:'Outside',exact:true}).focus();await reply(page,refresh.id,{items:[notification('fresh','Fresh notification')],nextCursor:null,unreadCount:1});
 await expect(page.getByRole('button',{name:'Outside',exact:true})).toBeFocused();
});

test('a late old-scope mark failure keeps a generic notice without marking the new-scope row',async({page})=>{
 const first=await open(page),panel=page.getByRole('dialog',{name:'Notifications'});await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));
 await panel.getByRole('button',{name:'Mark read',exact:true}).click();await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.ready());
 const fresh=await request(page,first);await reply(page,fresh.id,firstPage());await page.evaluate(()=>window.__topbarScope.settleMutation(false));
 await expect(panel.getByRole('alert')).toContainText('could not be confirmed');await expect(panel.getByText('Not confirmed',{exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('a null result in the current scope still identifies the unconfirmed row',async({page})=>{
 await open(page);const panel=page.getByRole('dialog',{name:'Notifications'});await page.evaluate(()=>window.__topbarScope.mutationMode('null'));
 await panel.getByRole('button',{name:'Mark read',exact:true}).click();await expect(panel.getByText('Not confirmed',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});
