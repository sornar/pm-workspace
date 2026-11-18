import {test,expect,type Page} from '@playwright/test';
import {buildLinkedOutcomes} from '../tests/support/build-linked-outcomes';
import type {LinkedHarness} from '../tests/support/linked-outcomes-harness';

const body=(id:number,name:string,nextCursor:string|null=null)=>({items:[{kpiId:id,kpi:{name},links:[]}],total:nextCursor?2:1,nextCursor});
const calls=(page:Page)=>page.evaluate(()=>window.__linkedOutcomes.calls());
const settle=(page:Page,index:number,value:Parameters<LinkedHarness['settle']>[1])=>page.evaluate(({index,value})=>window.__linkedOutcomes.settle(index,value),{index,value});

test.beforeEach(async({page},testInfo)=>{
 const bundle=testInfo.outputPath('linked-outcomes.js');
 await buildLinkedOutcomes(bundle);
 await page.route('**/*',route=>route.abort());
 await page.goto('about:blank');
 await page.addScriptTag({path:bundle});
 await page.evaluate(()=>window.__linkedOutcomes.start());
});
test.afterEach(async({page})=>{
 if(!page.isClosed())await page.evaluate(async()=>{if(window.__linkedOutcomes)await window.__linkedOutcomes.dispose();});
});

for(const scenario of [
 {name:'identity',patch:{scopeIdentity:'actor-2'}},
 {name:'access epoch',patch:{accessEpoch:2}},
 {name:'identity and access epoch',patch:{scopeIdentity:'actor-2',accessEpoch:2}}
]){
 test(`${scenario.name} invalidates linked rows with a constant token`,async({page})=>{
  expect(await calls(page)).toHaveLength(1);
  await settle(page,0,body(1,'Old row','cursor-1'));
  await expect(page.getByText('Old row',{exact:true})).toBeVisible();
  await page.evaluate(()=>window.__linkedOutcomes.loadMore());
  expect(await calls(page)).toHaveLength(2);

  const commitRows=await page.evaluate(patch=>window.__linkedOutcomes.change(patch),scenario.patch);
  expect(commitRows).toEqual([]);
  await expect(page.getByText('Old row',{exact:true})).toHaveCount(0);
  const afterChange=await calls(page);
  expect(afterChange).toHaveLength(3);
  expect(afterChange[1].aborted).toBe(true);
  expect(afterChange[2].aborted).toBe(false);
  expect(afterChange[2].url).toBe(afterChange[0].url);

  await settle(page,2,body(3,'New row'));
  await expect(page.getByText('New row',{exact:true})).toBeVisible();
  await settle(page,1,body(2,'Late old row'));
  await expect(page.getByText('New row',{exact:true})).toBeVisible();
  await expect(page.getByText('Old row',{exact:true})).toHaveCount(0);
  await expect(page.getByText('Late old row',{exact:true})).toHaveCount(0);
  expect(await calls(page)).toHaveLength(3);
 });
}
