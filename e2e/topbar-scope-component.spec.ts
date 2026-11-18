import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect,type Page} from '@playwright/test';
import {buildTopbarScope} from '../tests/support/build-topbar-scope';
import type {} from '../tests/support/topbar-scope-harness';

const searchResult=(title:string)=>({items:[{id:'synthetic-task',kind:'task',title,subtitle:'Synthetic',href:'/tasks?task=synthetic'}]});
const note=(title:string)=>({items:[{id:'synthetic-note',recipientId:'synthetic-a',ruleId:'synthetic-rule',occurrenceId:'synthetic-occurrence',
 subjectKey:'task:synthetic',title,summary:'Synthetic notification',href:'/tasks?task=synthetic',severity:'REMINDER',
 createdAt:'2026-09-19T03:00:00.000Z',readAt:null,version:1}],nextCursor:null,unreadCount:1});
async function requestId(page:Page,contains:string,after=0){
 await expect.poll(async()=>page.evaluate(([part,last])=>window.__topbarScope.requests().filter(row=>row.url.includes(part)&&row.id>last).length,[contains,after] as [string,number])).toBeGreaterThan(0);
 return page.evaluate(([part,last])=>window.__topbarScope.requests().find(row=>row.url.includes(part)&&row.id>last)!.id,[contains,after] as [string,number]);
}
async function reply(page:Page,id:number,body:unknown,status=200){await page.evaluate(([request,payload,code])=>window.__topbarScope.reply(request,payload,code),[id,body,status] as [number,unknown,number]);}
let bundle:string;
test.beforeAll(async({browserName},info)=>{if(browserName!=='chromium')throw Error('Chromium required');
 mkdirSync(info.project.outputDir,{recursive:true});bundle=path.join(info.project.outputDir,`topbar-${info.workerIndex}.js`);await buildTopbarScope(bundle);});
test.beforeEach(async({page})=>{await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__topbarScope?.dispose());});

async function startSearch(page:Page){
 await page.evaluate(()=>window.__topbarScope.start('search'));await page.getByRole('button',{name:'English',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 const input=page.getByRole('combobox',{name:'Search workspace'});await input.fill('synthetic');
 const first=await requestId(page,'/api/search?');await reply(page,first,searchResult('Synthetic previous result'));
 await expect(page.getByRole('option',{name:/Synthetic previous result/})).toBeVisible();return {input,first};
}
async function startNotifications(page:Page){
 await page.evaluate(()=>window.__topbarScope.start('notifications'));await page.getByRole('button',{name:'English',exact:true}).click();
 const first=await requestId(page,'/api/notifications?');await reply(page,first,note('Synthetic previous notification'));
 await page.getByRole('button',{name:'Notifications',exact:true}).click();
 const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic previous notification'));
 await expect(page.getByText('Synthetic previous notification')).toBeVisible();return next;
}

test('search conceals old results during scope refresh and restores the same-owner query',async({page})=>{
 const {input,first}=await startSearch(page);await page.evaluate(()=>window.__topbarScope.pending());
 await expect(page.getByRole('option',{name:/Synthetic previous result/})).toHaveCount(0);
 await expect(input).toHaveValue('');await expect(input).toHaveAttribute('readonly','');await expect(input).toBeFocused();await expect(page.getByRole('status').filter({hasText:/checking/i})).toBeVisible();
 await page.evaluate(()=>window.__topbarScope.ready());const next=await requestId(page,'/api/search?',first);
 await expect(input).toHaveValue('synthetic');
 await reply(page,next,searchResult('Synthetic fresh result'));await expect(page.getByRole('option',{name:/Synthetic fresh result/})).toBeVisible();
});

test('a search option captured before a refresh cannot navigate after synchronous invalidation',async({page})=>{
 await startSearch(page);await page.evaluate(async()=>{const option=document.querySelector<HTMLButtonElement>('[role="option"]');if(!option)throw Error('Missing option');await window.__topbarScope.pending(false);option.click();});
 expect(await page.evaluate(()=>window.__topbarScope.navigations)).toEqual([]);
});

test('notifications conceal old rows and unread badge during scope refresh',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.pending());
 await expect(page.getByText('Synthetic previous notification')).toHaveCount(0);await expect(page.locator('.notification-badge')).toHaveCount(0);
 await expect(page.getByRole('status').filter({hasText:/checking/i})).toBeVisible();await page.evaluate(()=>window.__topbarScope.ready());
 const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic fresh notification'));
 await expect(page.getByText('Synthetic fresh notification')).toBeVisible();
});

test('a mark-read button captured before refresh cannot dispatch after synchronous invalidation',async({page})=>{
 await startNotifications(page);await page.evaluate(async()=>{const button=[...document.querySelectorAll<HTMLButtonElement>('button')].find(value=>value.textContent?.includes('Mark read'));if(!button)throw Error('Missing button');await window.__topbarScope.pending(false);button.click();});
 expect(await page.evaluate(()=>window.__topbarScope.commands)).toEqual([]);
});

for(const status of [200,503] as const)test(`late search response ${status} cannot replace a newer generation`,async({page})=>{
 const {input,first}=await startSearch(page);await input.fill('revised');const old=await requestId(page,'/api/search?',first);
 await page.evaluate(()=>window.__topbarScope.replace());const fresh=await requestId(page,'/api/search?',old);
 await reply(page,fresh,searchResult('Synthetic fresh result'));await expect(page.getByRole('option',{name:/Synthetic fresh result/})).toBeVisible();
 await reply(page,old,status===200?searchResult('Synthetic late result'):{error:{message:'Synthetic stale search error'}},status);
 await expect(page.getByRole('option',{name:/Synthetic fresh result/})).toBeVisible();await expect(page.getByText('Synthetic stale search error')).toHaveCount(0);
});

for(const status of [200,503] as const)test(`late notification response ${status} cannot replace a newer generation`,async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});
 await trigger.click();await trigger.click();const old=await requestId(page,'/api/notifications?',first);
 await page.evaluate(()=>window.__topbarScope.replace());const fresh=await requestId(page,'/api/notifications?',old);
 await reply(page,fresh,note('Synthetic fresh notification'));await expect(page.getByText('Synthetic fresh notification')).toBeVisible();
 await reply(page,old,status===200?note('Synthetic late notification'):{error:{message:'Synthetic stale notification error'}},status);
 await expect(page.getByText('Synthetic fresh notification')).toBeVisible();await expect(page.getByText('Synthetic stale notification error')).toHaveCount(0);
});

for(const change of ['newEpoch','changeOwner'] as const)test(`search input and old responses are isolated after ${change}`,async({page})=>{
 const {input,first}=await startSearch(page);await input.fill('private synthetic input');const old=await requestId(page,'/api/search?',first);
 await page.evaluate(kind=>kind==='newEpoch'?window.__topbarScope.newEpoch():window.__topbarScope.changeOwner('synthetic-b'),change);
 await expect(page.getByRole('combobox',{name:'Search workspace'})).toHaveValue('');
 await reply(page,old,searchResult('Synthetic old account result'));
 await expect(page.getByText('Synthetic old account result')).toHaveCount(0);
});

test('failed scope validation offers retry without exposing the retained search',async({page})=>{
 const {first}=await startSearch(page);await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.fail());
 const input=page.getByRole('combobox',{name:'Search workspace'});await expect(input).toHaveValue('');await expect(input).toHaveAttribute('readonly','');
 await expect(page.getByText('Unable to verify your access.')).toBeVisible();await page.getByRole('button',{name:'Retry',exact:true}).click();
 expect(await page.evaluate(()=>window.__topbarScope.retries())).toBe(1);await page.evaluate(()=>window.__topbarScope.ready());
 await expect(input).toHaveValue('synthetic');const next=await requestId(page,'/api/search?',first);await reply(page,next,searchResult('Synthetic retried result'));
 await expect(page.getByText('Synthetic retried result')).toBeVisible();
});

test('a stale notification link cannot navigate after synchronous invalidation',async({page})=>{
 await startNotifications(page);const allowed=await page.evaluate(async()=>{const link=document.querySelector<HTMLAnchorElement>('.notification-copy a');if(!link)throw Error('Missing link');
  await window.__topbarScope.pending(false);return link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));});
 expect(allowed).toBe(false);
});

test('mark-read failures remain visible and another write requires a user click',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('reject'));
 await page.getByRole('button',{name:'Mark read',exact:true}).click();await expect(page.getByRole('alert')).toContainText('Synthetic mark failure');
 await expect(page.getByText('Synthetic previous notification')).toBeVisible();expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
 await page.evaluate(()=>window.__topbarScope.mutationMode('resolve'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(2);const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic reloaded notification'));
});

for(const success of [true,false])test(`held mark-read ${success?'success':'failure'} after scope change cannot reload or show an error`,async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));
 await page.getByRole('button',{name:'Mark read',exact:true}).click();await page.evaluate(()=>window.__topbarScope.pending());
 await page.evaluate(value=>window.__topbarScope.settleMutation(value),success);expect(await page.evaluate(()=>window.__topbarScope.requests())).toEqual([]);
 await page.evaluate(()=>window.__topbarScope.ready());const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic fresh notification'));
 await expect(page.getByText('Synthetic fresh notification')).toBeVisible();await expect(page.getByText('Synthetic held failure')).toHaveCount(0);
});

test('rapid duplicate mark-read clicks dispatch only once',async({page})=>{
 await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));
 await page.evaluate(()=>{const button=[...document.querySelectorAll<HTMLButtonElement>('button')].find(value=>value.textContent?.includes('Mark read'));if(!button)throw Error('Missing button');button.click();button.click();});
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);await page.evaluate(()=>window.__topbarScope.settleMutation(true));
});

test('fresh notification responses do not steal focus from another control',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.pending());const outside=page.getByRole('button',{name:'Outside'});await outside.focus();
 await page.evaluate(()=>window.__topbarScope.ready());const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic fresh notification'));
 await expect(outside).toBeFocused();
});

test('a current search option navigates normally',async({page})=>{
 await startSearch(page);await page.getByRole('option',{name:/Synthetic previous result/}).click();
 expect(await page.evaluate(()=>window.__topbarScope.navigations)).toEqual(['/tasks?task=synthetic']);
});

test('a search error belongs to its query, not the next query',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('search'));await page.getByRole('button',{name:'English',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 const input=page.getByRole('combobox',{name:'Search workspace'});await input.fill('old query');const old=await requestId(page,'/api/search?');
 await reply(page,old,{error:{message:'Synthetic old query failure'}},503);await expect(page.getByRole('alert')).toContainText('Synthetic old query failure');
 await input.fill('new query');await expect(page.getByText('Synthetic old query failure')).toHaveCount(0);const next=await requestId(page,'/api/search?',old);
 await reply(page,next,searchResult('Synthetic new query result'));await expect(page.getByText('Synthetic new query result')).toBeVisible();
});

test('notification focus moves to the checking status only when a focused row disappears',async({page})=>{
 await startNotifications(page);await page.getByRole('button',{name:'Mark read',exact:true}).focus();await page.evaluate(()=>window.__topbarScope.pending());
 await expect(page.getByRole('status').filter({hasText:/checking/i})).toBeFocused();
});

test('Escape outside the notification panel does not steal focus',async({page})=>{
 await startNotifications(page);const outside=page.getByRole('button',{name:'Outside'});await outside.focus();await page.keyboard.press('Escape');
 await expect(outside).toBeFocused();
});

test('unread count is described on the trigger and hidden while reloading',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});
 await expect(trigger).toHaveAccessibleDescription('Latest reported unread count: 1');await trigger.click();await trigger.click();
 const next=await requestId(page,'/api/notifications?',first);await expect(page.locator('.notification-badge')).toHaveCount(0);
 await reply(page,next,{error:{message:'Synthetic notification read failure'}},503);await expect(page.locator('.notification-badge')).toHaveCount(0);
});

test('unsafe search and notification destinations never create navigation controls',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('search'));await page.getByRole('button',{name:'English',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await page.getByRole('combobox',{name:'Search workspace'}).fill('synthetic');const request=await requestId(page,'/api/search?');
 await reply(page,request,{items:[{id:'unsafe',kind:'task',title:'Synthetic unsafe search',subtitle:'',href:'//example.invalid/path'}]});
 await expect(page.getByRole('option',{name:/Synthetic unsafe search/})).toHaveCount(0);
});

test('unsafe notification destinations are rendered without a link',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('notifications'));await page.getByRole('button',{name:'English',exact:true}).click();
 const first=await requestId(page,'/api/notifications?'),unsafe=note('Synthetic unsafe notification');unsafe.items[0].href='/\\example.invalid/path';
 await reply(page,first,unsafe);await page.getByRole('button',{name:'Notifications',exact:true}).click();const next=await requestId(page,'/api/notifications?',first);await reply(page,next,unsafe);
 await expect(page.getByText('Synthetic unsafe notification')).toBeVisible();await expect(page.getByRole('link',{name:/Synthetic unsafe notification/})).toHaveCount(0);
});

test('different pending mark-read commands remain individually disabled',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});
 await trigger.click();await trigger.click();const next=await requestId(page,'/api/notifications?',first),two=note('Synthetic first notification');
 two.items.push({...two.items[0],id:'synthetic-note-2',title:'Synthetic second notification'});two.unreadCount=2;await reply(page,next,two);
 await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));const marks=page.getByRole('button',{name:'Mark read',exact:true});
 await marks.nth(0).click();await marks.nth(1).click();await expect(marks.nth(0)).toBeDisabled();await expect(marks.nth(1)).toBeDisabled();
 expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(2);
 await page.evaluate(()=>window.__topbarScope.settleMutation(true));await page.evaluate(()=>window.__topbarScope.settleMutation(true));
});

test('an empty search error message still gives an actionable error',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('search'));await page.getByRole('button',{name:'English',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 await page.getByRole('combobox',{name:'Search workspace'}).fill('synthetic');const request=await requestId(page,'/api/search?');
 await reply(page,request,{error:{message:''}},503);await expect(page.getByRole('alert')).toContainText('Search failed');
});

test('an empty notification read error hides the badge and gives a retry',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});await trigger.click();await trigger.click();
 const request=await requestId(page,'/api/notifications?',first);await reply(page,request,{error:{message:''}},503);
 await expect(page.getByRole('alert')).toContainText('Notifications unavailable');await expect(page.locator('.notification-badge')).toHaveCount(0);
});

test('an empty mark-read error is visible and does not trigger another write',async({page})=>{
 await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('empty'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Unable to mark notification read');expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('search scope retry keeps keyboard focus in the dialog',async({page})=>{
 await startSearch(page);await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.fail());
 const retry=page.getByRole('button',{name:'Retry',exact:true}),input=page.getByRole('combobox',{name:'Search workspace'});await retry.focus();await retry.click();
 await expect(input).toBeFocused();
});

test('search failure retry keeps keyboard focus in the dialog',async({page})=>{
 await page.evaluate(()=>window.__topbarScope.start('search'));await page.getByRole('button',{name:'English',exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
 const input=page.getByRole('combobox',{name:'Search workspace'});await input.fill('synthetic');const request=await requestId(page,'/api/search?');
 await reply(page,request,{error:{message:'Synthetic search failure'}},503);const retry=page.getByRole('button',{name:'Retry',exact:true});await retry.focus();await retry.click();await expect(input).toBeFocused();
});

test('notification scope retry keeps keyboard focus in the panel',async({page})=>{
 await startNotifications(page);await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.fail());
 const retry=page.getByRole('button',{name:'Retry',exact:true}),status=page.getByRole('status').filter({hasText:'Unable to verify your access.'});
 await retry.focus();await retry.click();await expect(status).toBeFocused();
});

test('a rejected held mark after scope change gives the same owner a generic notice',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));
 await page.getByRole('button',{name:'Mark read',exact:true}).click();await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.settleMutation(false));
 await page.evaluate(()=>window.__topbarScope.ready());const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic fresh notification'));
 await expect(page.getByRole('alert')).toContainText('could not be confirmed');await expect(page.getByText('Synthetic held failure')).toHaveCount(0);
});

test('a failure on one notification is retained when another mark succeeds',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});await trigger.click();await trigger.click();
 const next=await requestId(page,'/api/notifications?',first),two=note('Synthetic first notification');two.items.push({...two.items[0],id:'synthetic-note-2',title:'Synthetic second notification'});two.unreadCount=2;await reply(page,next,two);
 const marks=page.getByRole('button',{name:'Mark read',exact:true});await page.evaluate(()=>window.__topbarScope.mutationMode('reject'));await marks.nth(0).click();
 await expect(page.getByRole('alert')).toContainText('Synthetic mark failure');await page.evaluate(()=>window.__topbarScope.mutationMode('resolve'));await marks.nth(1).click();
 const reload=await requestId(page,'/api/notifications?',next);await reply(page,reload,two);await expect(page.getByRole('alert')).toContainText('Synthetic mark failure');
});

test('a late failed mark does not show a notice to a different owner',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 await page.evaluate(()=>window.__topbarScope.changeOwner('synthetic-b'));await page.evaluate(()=>window.__topbarScope.settleMutation(false));
 const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic new owner notification'));
 await page.getByRole('button',{name:'Notifications',exact:true}).click();const opened=await requestId(page,'/api/notifications?',next);await reply(page,opened,note('Synthetic new owner notification'));
 await expect(page.getByText('Synthetic new owner notification')).toBeVisible();await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a null mark result cannot erase an earlier unconfirmed failure',async({page})=>{
 await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('reject'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Synthetic mark failure');await page.evaluate(()=>window.__topbarScope.mutationMode('null'));
 await page.getByRole('button',{name:'Mark read',exact:true}).click();await expect(page.getByRole('alert')).toContainText('could not be confirmed');
});

test('a confirmed old-scope mark rereads the current same-owner notifications',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('hold'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.ready());const current=await requestId(page,'/api/notifications?',first);
 await reply(page,current,note('Synthetic before late success'));await page.evaluate(()=>window.__topbarScope.settleMutation(true));
 const reread=await requestId(page,'/api/notifications?',current);await reply(page,reread,note('Synthetic after late success'));
 await expect(page.getByText('Synthetic after late success')).toBeVisible();expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(1);
});

test('a previous generation does not expose its detailed mark error',async({page})=>{
 const first=await startNotifications(page);await page.evaluate(()=>window.__topbarScope.mutationMode('reject'));await page.getByRole('button',{name:'Mark read',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Synthetic mark failure');await page.evaluate(()=>window.__topbarScope.pending());await page.evaluate(()=>window.__topbarScope.ready());
 const next=await requestId(page,'/api/notifications?',first);await reply(page,next,note('Synthetic visible notification'));
 await expect(page.getByRole('alert')).toContainText('could not be confirmed');await expect(page.getByText('Synthetic mark failure')).toHaveCount(0);
});

test('a notification read retry preserves keyboard focus',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});await trigger.click();await trigger.click();
 const request=await requestId(page,'/api/notifications?',first);await reply(page,request,{error:{message:'Synthetic read failure'}},503);
 const retry=page.getByRole('button',{name:'Retry',exact:true});await retry.focus();await retry.click();
 await expect(page.getByRole('status').filter({hasText:'Loading'})).toBeFocused();
});

test('unconfirmed visible notifications are identified and a notice can be dismissed without another command',async({page})=>{
 const first=await startNotifications(page),trigger=page.getByRole('button',{name:'Notifications',exact:true});await trigger.click();await trigger.click();
 const next=await requestId(page,'/api/notifications?',first),two=note('Synthetic first notification');two.items.push({...two.items[0],id:'synthetic-note-2',title:'Synthetic second notification'});two.unreadCount=2;await reply(page,next,two);
 await page.evaluate(()=>window.__topbarScope.mutationMode('reject'));const marks=page.getByRole('button',{name:'Mark read',exact:true});await marks.nth(0).click();await marks.nth(1).click();
 await expect(page.getByText('Not confirmed',{exact:true})).toHaveCount(2);const before=await page.evaluate(()=>window.__topbarScope.commands.length);
 await page.getByRole('button',{name:'Dismiss notice'}).click();await expect(page.getByRole('alert')).toHaveCount(0);await expect(page.getByRole('button',{name:'Close notifications'})).toBeFocused();expect(await page.evaluate(()=>window.__topbarScope.commands.length)).toBe(before);
});

test('modified notification link activation returns focus to the trigger',async({page})=>{
 await startNotifications(page);const link=page.getByRole('link',{name:/Synthetic previous notification/});await link.focus();
 await page.evaluate(()=>{const link=document.querySelector<HTMLAnchorElement>('.notification-copy a');if(!link)throw Error('Missing synthetic link');
  document.addEventListener('click',event=>event.preventDefault(),{once:true});link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,ctrlKey:true}));});
 await expect(page.getByRole('button',{name:'Notifications',exact:true})).toBeFocused();
});
