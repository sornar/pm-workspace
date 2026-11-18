import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {test,expect} from '@playwright/test';
import {buildTaskQueryIdentity} from '../tests/support/build-task-query-identity';
import type {} from '../tests/support/task-query-identity-harness';

let bundle:string;
test.beforeAll(async({browserName},workerInfo)=>{if(browserName!=='chromium')throw Error('Synthetic component test requires Chromium');mkdirSync(workerInfo.project.outputDir,{recursive:true});bundle=path.join(workerInfo.project.outputDir,`task-query-${workerInfo.workerIndex}.js`);await buildTaskQueryIdentity(bundle);});
test.beforeEach(async({page})=>{await page.route('**/*',route=>route.abort());await page.goto('about:blank');await page.addScriptTag({path:bundle});await page.evaluate(()=>window.__taskQueryIdentity.start());});
test.afterEach(async({page})=>{if(!page.isClosed())await page.evaluate(()=>window.__taskQueryIdentity?.dispose());});
const reply=(id:string,nextCursor:string|null=null)=>({items:[{id}],total:nextCursor?2:1,nextCursor});

for(const kind of ['query','refreshKey'] as const)test(`a changed ${kind} never commits old rows`,async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old'));const before=await page.evaluate(()=>window.__taskQueryIdentity.frames().length);
 await page.evaluate(kind=>window.__taskQueryIdentity.set(kind==='query'?{query:'search=beta'}:{refreshKey:'r2'}),kind);
 const frames=(await page.evaluate(()=>window.__taskQueryIdentity.frames())).slice(before);expect(frames.length).toBeGreaterThan(0);
 for(const frame of frames){expect(frame.items).toEqual([]);expect(frame.total).toBe(0);expect(frame.loading).toBe(true);expect(frame.error).toBe('');}
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('new'));await expect(page.getByTestId('result')).toContainText('new');
});

test('disabling and reenabling cannot show old rows while reloading',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old'));await page.evaluate(()=>window.__taskQueryIdentity.set({enabled:false}));
 const before=await page.evaluate(()=>window.__taskQueryIdentity.frames().length);await page.evaluate(()=>window.__taskQueryIdentity.set({enabled:true}));
 const frames=(await page.evaluate(()=>window.__taskQueryIdentity.frames())).slice(before);for(const frame of frames){expect(frame.items).toEqual([]);expect(frame.loading).toBe(true);}
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('new'));await expect(page.getByTestId('result')).toContainText('new');
});

test('a late old response cannot replace a newer query',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=beta'}));await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('new'));
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old'));await expect(page.getByTestId('result')).toContainText('new');await expect(page.getByTestId('result')).not.toContainText('old');
});

test('load more keeps current rows while appending the next page',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('first','next'));await page.evaluate(()=>window.__taskQueryIdentity.more());
 await expect(page.getByTestId('result')).toContainText('first');await expect(page.getByTestId('result')).toContainText('"loading":true');
 expect((await page.evaluate(()=>window.__taskQueryIdentity.requests()))[1]).toContain('cursor=next');
 await page.evaluate(()=>window.__taskQueryIdentity.reply(1,{items:[{id:'second'}],total:2,nextCursor:null}));await expect(page.getByTestId('result')).toContainText('"items":["first","second"]');
});

test('retry clears the current error and reports loading immediately',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.reply(0,{items:[],total:0,nextCursor:null},503));await expect(page.getByTestId('result')).toContainText('Synthetic failure');
 const before=await page.evaluate(()=>window.__taskQueryIdentity.frames().length);await page.evaluate(()=>window.__taskQueryIdentity.retry());
 for(const frame of (await page.evaluate(()=>window.__taskQueryIdentity.frames())).slice(before)){expect(frame.loading).toBe(true);expect(frame.error).toBe('');}
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('new'));await expect(page.getByTestId('result')).toContainText('new');
});

test('returning to a previous query does not revive its earlier page',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old-alpha'));await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=beta'}));
 const before=await page.evaluate(()=>window.__taskQueryIdentity.frames().length);await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=alpha'}));
 for(const frame of (await page.evaluate(()=>window.__taskQueryIdentity.frames())).slice(before)){expect(frame.items).toEqual([]);expect(frame.loading).toBe(true);}
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('late-beta'));await expect(page.getByTestId('result')).not.toContainText('late-beta');
 await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('fresh-alpha'));await expect(page.getByTestId('result')).toContainText('fresh-alpha');
});

test('two synchronous load-more actions request one next page',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('first','next'));await page.evaluate(()=>window.__taskQueryIdentity.moreTwice());
 expect(await page.evaluate(()=>window.__taskQueryIdentity.requests())).toHaveLength(2);await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('second'));
 await expect(page.getByTestId('result')).toContainText('second');
});

test('Strict Mode ignores the abandoned effect and accepts the active request',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.strict());expect(await page.evaluate(()=>window.__taskQueryIdentity.requests())).toHaveLength(3);
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('abandoned'));await expect(page.getByTestId('result')).not.toContainText('abandoned');
 await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('current'));await expect(page.getByTestId('result')).toContainText('current');
});

test('a pending response after unmount cannot commit a new frame',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.detach());const before=await page.evaluate(()=>window.__taskQueryIdentity.frames().length);
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('late'));expect(await page.evaluate(()=>window.__taskQueryIdentity.frames().length)).toBe(before);
});

test('a late old failure cannot overwrite a newer success',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=beta'}));await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('current'));
 await page.evaluate(()=>window.__taskQueryIdentity.reject(0));await expect(page.getByTestId('result')).toContainText('current');await expect(page.getByTestId('result')).not.toContainText('Synthetic transport failure');
});

test('an append failure retains current rows and retry starts a fresh first page',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('first','next'));await page.evaluate(()=>window.__taskQueryIdentity.more());
 await page.evaluate(()=>window.__taskQueryIdentity.reject(1));await expect(page.getByTestId('result')).toContainText('first');await expect(page.getByTestId('result')).toContainText('Synthetic transport failure');
 await page.evaluate(()=>window.__taskQueryIdentity.retry());await expect(page.getByTestId('result')).toContainText('"items":[]');await expect(page.getByTestId('result')).toContainText('"loading":true');
 expect((await page.evaluate(()=>window.__taskQueryIdentity.requests()))[2]).not.toContain('cursor=');await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('fresh'));await expect(page.getByTestId('result')).toContainText('fresh');
});

test('page failures are classified even if the successful first page has no rows',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.reply(0,{items:[],total:2,nextCursor:'next/+'}));await page.evaluate(()=>window.__taskQueryIdentity.more());await page.evaluate(()=>window.__taskQueryIdentity.reject(1));
 await expect(page.getByTestId('result')).toContainText('"hasLoadedPage":true');await expect(page.getByTestId('result')).toContainText('"errorStage":"next"');
 await page.evaluate(()=>window.__taskQueryIdentity.moreTwice());const requests=await page.evaluate(()=>window.__taskQueryIdentity.requests());expect(requests).toHaveLength(3);expect(new URL(requests[2],'http://synthetic.invalid').searchParams.get('cursor')).toBe('next/+');
 await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('second'));await expect(page.getByTestId('result')).toContainText('second');
});

test('a first-page failure keeps the result count unknown until a successful read',async({page})=>{
 await page.evaluate(()=>window.__taskQueryIdentity.reject(0));await expect(page.getByTestId('result')).toContainText('"hasLoadedPage":false');await expect(page.getByTestId('result')).toContainText('"errorStage":"first"');
 await page.evaluate(()=>window.__taskQueryIdentity.retry());await page.evaluate(()=>window.__taskQueryIdentity.reply(1,{items:[],total:0,nextCursor:null}));await expect(page.getByTestId('result')).toContainText('"hasLoadedPage":true');
});

test('a stale load-more action cannot dispatch immediately after restart',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('first','next'));await page.evaluate(()=>window.__taskQueryIdentity.resetThenMore());
 const requests=await page.evaluate(()=>window.__taskQueryIdentity.requests());expect(requests).toHaveLength(2);expect(new URL(requests[1],'http://synthetic.invalid').searchParams.has('cursor')).toBe(false);
 await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('fresh'));await expect(page.getByTestId('result')).toContainText('fresh');
});

test('a retry response cannot append after the user changes filters',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old','next'));await page.evaluate(()=>window.__taskQueryIdentity.more());await page.evaluate(()=>window.__taskQueryIdentity.reject(1));
 await page.evaluate(()=>window.__taskQueryIdentity.more());await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=beta'}));await page.evaluate(value=>window.__taskQueryIdentity.reply(3,value),reply('new'));
 await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('late'));await expect(page.getByTestId('result')).toContainText('new');await expect(page.getByTestId('result')).not.toContainText('late');
});

test('a captured load-more action cannot revive an earlier query after returning to it',async({page})=>{
 await page.evaluate(value=>window.__taskQueryIdentity.reply(0,value),reply('old-alpha','old-next'));await page.evaluate(()=>window.__taskQueryIdentity.captureMore());
 await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=beta'}));await page.evaluate(value=>window.__taskQueryIdentity.reply(1,value),reply('beta'));
 await page.evaluate(()=>window.__taskQueryIdentity.set({query:'search=alpha'}));await page.evaluate(value=>window.__taskQueryIdentity.reply(2,value),reply('new-alpha','new-next'));
 await page.evaluate(()=>window.__taskQueryIdentity.runCapturedMore());expect(await page.evaluate(()=>window.__taskQueryIdentity.requests())).toHaveLength(3);
 await expect(page.getByTestId('result')).toContainText('new-alpha');
});
