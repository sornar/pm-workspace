import {test,expect,type Page} from '@playwright/test';
import {buildOutcomesHook} from '../tests/support/build-outcomes-hook';
import type {Harness} from '../tests/support/outcomes-hook-harness';

const body=(ids:number[],nextCursor:string|null=null)=>({items:ids.map(kpiId=>({kpiId})),total:ids.length+(nextCursor?1:0),nextCursor});
const calls=(page:Page)=>page.evaluate(()=>window.__outcomes.calls());
const state=(page:Page)=>page.evaluate(()=>window.__outcomes.state());
const set=(page:Page,patch:Parameters<Harness['set']>[0])=>page.evaluate(p=>window.__outcomes.set(p),patch);
const settle=(page:Page,index:number,outcome:Parameters<Harness['settle']>[1])=>page.evaluate(({index,outcome})=>window.__outcomes.settle(index,outcome),{index,outcome});
const capture=(page:Page,name:string,action:Parameters<Harness['capture']>[1])=>page.evaluate(({name,action})=>window.__outcomes.capture(name,action),{name,action});
const invoke=(page:Page,name:string,times=1)=>page.evaluate(({name,times})=>window.__outcomes.invoke(name,times),{name,times});
const fire=(page:Page,action:Parameters<Harness['fire']>[0],times=1)=>page.evaluate(({action,times})=>window.__outcomes.fire(action,times),{action,times});
const cursor=(url:string)=>new URL(url,'http://harness.invalid').searchParams.get('cursor');

test.beforeEach(async({page},testInfo)=>{
 const bundle=testInfo.outputPath('outcomes-hook.js');
 await buildOutcomesHook(bundle);
 await page.goto('about:blank');
 await page.addScriptTag({path:bundle});
 await page.evaluate(()=>window.__outcomes.start());
});
test.afterEach(async({page})=>{
 if(!page.isClosed())await page.evaluate(async()=>{if(window.__outcomes)await window.__outcomes.dispose();});
});

test('aborted success and rejection cannot publish after A to B to A',async({page})=>{
 await set(page,{query:'search=B'});
 await set(page,{query:'search=A'});
 expect((await calls(page)).map(c=>c.aborted)).toEqual([true,true,false]);
 await settle(page,2,{body:body([3])});
 await settle(page,0,{body:body([1])});
 expect(await state(page)).toMatchObject({ids:[3],error:'',loading:false});
 await settle(page,1,{error:'obsolete B failure'});
 expect(await state(page)).toMatchObject({ids:[3],error:'',loading:false});
 expect(await calls(page)).toHaveLength(3);
});

test('old reload is scope-bound, but can refresh a matching A again',async({page})=>{
 await capture(page,'old','reload');
 await set(page,{query:'search=B'});
 await invoke(page,'old');
 expect(await calls(page)).toHaveLength(2);
 expect((await calls(page))[1].aborted).toBe(false);
 await set(page,{query:'search=A'});
 await invoke(page,'old');
 const seen=await calls(page);
 expect(seen).toHaveLength(4);
 expect(seen[2].aborted).toBe(true);
 expect(new URL(seen[3].url,'http://harness.invalid').searchParams.get('search')).toBe('A');
 await settle(page,3,{body:body([4])});
 await settle(page,0,{body:body([1])});
 await settle(page,1,{error:'old B'});
 await settle(page,2,{body:body([3])});
 expect(await state(page)).toMatchObject({ids:[4],error:'',loading:false});
});

test('actor and refresh identity changes reject an old reload',async({page})=>{
 await capture(page,'old','reload');
 await set(page,{identityKey:'actor-2'});
 await invoke(page,'old');
 expect(await calls(page)).toHaveLength(2);
 expect((await calls(page))[1].aborted).toBe(false);
 await set(page,{identityKey:'actor-1',refreshKey:'refresh-2'});
 await invoke(page,'old');
 expect(await calls(page)).toHaveLength(3);
 expect((await calls(page))[2].aborted).toBe(false);
 await settle(page,2,{body:body([3])});
 await settle(page,0,{error:'old actor'});
 await settle(page,1,{body:body([2])});
 expect(await state(page)).toMatchObject({ids:[3],error:''});
});

test('Activity hide and reveal aborts old work and starts a fresh activation',async({page})=>{
 await set(page,{hidden:true});
 expect((await calls(page))[0].aborted).toBe(true);
 await set(page,{hidden:false});
 expect(await calls(page)).toHaveLength(2);
 expect((await calls(page))[1].aborted).toBe(false);
 await settle(page,1,{body:body([2])});
 await settle(page,0,{body:body([1])});
 expect(await state(page)).toMatchObject({ids:[2],error:'',loading:false});
});

test('captured callbacks do nothing while disabled and after unmount',async({page})=>{
 await capture(page,'reload','reload');
 await capture(page,'more','loadMore');
 await set(page,{enabled:false});
 expect((await calls(page))[0].aborted).toBe(true);
 await invoke(page,'reload');await invoke(page,'more');
 expect(await calls(page)).toHaveLength(1);
 await page.evaluate(()=>window.__outcomes.unmount());
 await invoke(page,'reload');await invoke(page,'more');
 expect(await calls(page)).toHaveLength(1);
 await settle(page,0,{body:body([1])});
 expect(await state(page)).toBeNull();
});

test('first and page retries deduplicate, preserve rows and retain the cursor',async({page})=>{
 await settle(page,0,{error:'first outage'});
 expect(await state(page)).toMatchObject({ids:[],error:'first outage',errorPage:'first',loading:false});
 await fire(page,'retryFirst',2);
 expect(await calls(page)).toHaveLength(2);
 await settle(page,1,{body:body([1],'kpi:1')});
 expect(await state(page)).toMatchObject({ids:[1],hasMore:true,firstPageConfirmed:true});
 await fire(page,'loadMore',2);
 expect(await calls(page)).toHaveLength(3);
 expect(cursor((await calls(page))[2].url)).toBe('kpi:1');
 await settle(page,2,{error:'page outage'});
 expect(await state(page)).toMatchObject({ids:[1],error:'page outage',errorPage:'more',hasMore:true,loading:false});
 await fire(page,'retryMore',2);
 expect(await calls(page)).toHaveLength(4);
 expect(cursor((await calls(page))[3].url)).toBe('kpi:1');
 expect(await state(page)).toMatchObject({ids:[1],loading:true});
 await settle(page,3,{body:body([2])});
 expect(await state(page)).toMatchObject({ids:[1,2],error:'',hasMore:false,loading:false});
});

test('intentional reload aborts a pending page and requests the first page',async({page})=>{
 await settle(page,0,{body:body([1],'kpi:1')});
 await fire(page,'loadMore');
 expect(cursor((await calls(page))[1].url)).toBe('kpi:1');
 await fire(page,'reload');
 const seen=await calls(page);
 expect(seen).toHaveLength(3);
 expect(seen[1].aborted).toBe(true);
 expect(cursor(seen[2].url)).toBeNull();
 await settle(page,2,{body:body([3])});
 await settle(page,1,{body:body([2])});
 expect(await state(page)).toMatchObject({ids:[3],error:'',loading:false});
});

test('synchronous reload calls share one request and later reload still works',async({page})=>{
 await settle(page,0,{body:body([1])});
 await fire(page,'reload',2);
 expect(await calls(page)).toHaveLength(2);
 await settle(page,1,{body:body([2])});
 expect(await state(page)).toMatchObject({ids:[2],loading:false});
 await fire(page,'reload');
 expect(await calls(page)).toHaveLength(3);
 await settle(page,2,{body:body([3])});
 expect(await state(page)).toMatchObject({ids:[3],loading:false});
});
