import test from 'node:test';
import assert from 'node:assert/strict';
import {isWorkspaceHref} from '../src/lib/workspace-href.ts';

test('workspace result destinations accept internal paths and reject external or ambiguous URLs',()=>{
 for(const value of ['/','/tasks?task=synthetic','/projects?tab=plans#current','/outcomes?kpi=12'])assert.equal(isWorkspaceHref(value),true);
 for(const value of [null,undefined,'','tasks','https://example.invalid','//example.invalid','/\\example.invalid','/a\\b','/a\nexample','/a b','javascript:alert(1)']){
  assert.equal(isWorkspaceHref(value),false);
 }
});
