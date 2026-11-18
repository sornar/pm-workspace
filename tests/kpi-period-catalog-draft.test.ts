import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogDefinition,inspectCreateSelections,isCatalogPage,parseCreateDraftRows,unresolvedCreateSelections} from '../src/components/workspace/kpi-period-catalog-draft.ts';
import type {KpiPeriodCatalogPage} from '../src/domain/kpi-period-edit-view.ts';

const source={id:1,teamId:'TEAM_A',title:'Synthetic',unit:'items',definitionVersion:1,target:'10'};
const page=(offset=0,items=[source]):KpiPeriodCatalogPage=>({items,total:40,limit:20,offset,members:[{id:'alice',name:'Synthetic Alice'}],checkedAt:'2026-01-01T00:00:00Z',sourceState:'ready'});
const row={sourceId:1,pageOffset:0,definition:catalogDefinition(source),aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'10',weight:'10000',editorId:'alice',inputKey:'monthly',sourceContract:'synthetic'};

test('only structurally valid, unique creation drafts and scoped catalog pages are accepted',()=>{
 assert.deepEqual(parseCreateDraftRows(JSON.stringify([row])),[row]);
 for(const invalid of ['not-json',JSON.stringify([{...row,extra:true}]),JSON.stringify([row,row]),JSON.stringify([{...row,pageOffset:1}]),JSON.stringify([{...row,sourceId:-1}])])assert.equal(parseCreateDraftRows(invalid),null);
 assert.equal(isCatalogPage(page(),'TEAM_A',0),true);
 for(const invalid of [{...page(),offset:20},{...page(),sourceState:'stale'},{...page(),items:[{...source,teamId:'TEAM_B'}]},{...page(),items:[source,source]},{...page(),members:[{id:'alice',name:'a'},{id:'alice',name:'b'}]}])assert.equal(isCatalogPage(invalid,'TEAM_A',0),false);
});

test('selected definitions and editors must be observed again on every relevant page',()=>{
 const second={...source,id:2,title:'Other'},otherRow={...row,sourceId:2,pageOffset:20,definition:catalogDefinition(second)};
 assert.equal(inspectCreateSelections([row,otherRow],new Map([[0,page()]])),'checking');
 assert.equal(unresolvedCreateSelections([row,otherRow],new Map([[0,page()]])),null);
 assert.equal(inspectCreateSelections([row,otherRow],new Map([[0,page()],[20,page(20,[second])]])),'ready');
 assert.deepEqual(unresolvedCreateSelections([row,otherRow],new Map([[0,page()],[20,page(20,[second])]])),[]);
 assert.equal(inspectCreateSelections([row,otherRow],new Map([[0,page()],[20,page(20,[])]])),'conflict');
 assert.deepEqual(unresolvedCreateSelections([row,otherRow],new Map([[0,page()],[20,page(20,[])]])),[2]);
 assert.equal(inspectCreateSelections([row],new Map([[0,page(0,[{...source,definitionVersion:2}])]])),'conflict');
 assert.deepEqual(unresolvedCreateSelections([row],new Map([[0,page(0,[{...source,definitionVersion:2}])]])),[1]);
 assert.equal(inspectCreateSelections([row],new Map([[0,{...page(),members:[]}]])),'conflict');
 assert.deepEqual(unresolvedCreateSelections([row],new Map([[0,{...page(),members:[]}]])),[1]);
 assert.equal(inspectCreateSelections([row],new Map([[0,page()],[20,page(20,[{...source,title:'Changed'}])]])),'conflict');
});
