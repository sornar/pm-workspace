import test from 'node:test';
import assert from 'node:assert/strict';

test('untouched title and owner follow a refreshed authorized project',async()=>{
 const target='../src/components/workspace/replan-source-state.ts';
 const api=await import(target).catch((error:NodeJS.ErrnoException)=>{
  if(error.code==='ERR_MODULE_NOT_FOUND'&&error.message.includes('replan-source-state.ts'))return null;
  throw error;
 });
 assert.ok(api,'Replan reconciliation module must exist');
 const original=api.createReplanFields({title:'Old title',ownerId:'alice',version:1});
 const refreshed=api.refreshReplanFields(original,{title:'New title',ownerId:'bob',version:2});
 assert.equal(api.fieldValue(refreshed.title),'New title');
 assert.equal(api.fieldValue(refreshed.owner),'bob');
 assert.equal(refreshed.reviewedProjectVersion,2);
 assert.equal(api.hasAnyConflict(refreshed),false);
 assert.equal(api.fieldValue(original.title),'Old title');
});

test('typing and reverting remains an explicit edit after the source changes',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 assert.equal(typeof api.editField,'function','user edits must be tracked');
 let state=api.createReplanFields({title:'Old title',ownerId:'alice',version:1});
 state=api.editField(state,'title','Draft title');
 state=api.editField(state,'title','Old title');
 state=api.refreshReplanFields(state,{title:'New title',ownerId:'bob',version:2});
 assert.equal(api.fieldValue(state.title),'Old title');
 assert.equal(api.fieldValue(state.owner),'bob');
 assert.equal(api.hasConflict(state.title),true);
 assert.equal(state.reviewedProjectVersion,1);
});

test('each conflict needs a decision before the new version becomes reviewed',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 assert.equal(typeof api.editField,'function','user edits must be tracked');
 let state=api.createReplanFields({title:'Old',ownerId:'alice',version:1});
 state=api.editField(state,'title','Mine');
 state=api.editField(state,'owner','carol');
 state=api.refreshReplanFields(state,{title:'Theirs',ownerId:'bob',version:2});
 assert.equal(api.hasConflict(state.title),true);
 assert.equal(api.hasConflict(state.owner),true);
 assert.equal(state.reviewedProjectVersion,1);
 state=api.keepMine(state,'title');
 assert.equal(api.hasConflict(state.title),false);
 assert.equal(api.hasConflict(state.owner),true);
 assert.equal(state.reviewedProjectVersion,1);
 state=api.followLatestSource(state,'owner');
 assert.equal(api.hasAnyConflict(state),false);
 assert.equal(api.fieldValue(state.title),'Mine');
 assert.equal(api.fieldValue(state.owner),'bob');
 assert.equal(state.reviewedProjectVersion,2);
});

test('a later source change revokes a previous keep decision and convergence resolves it',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 assert.equal(typeof api.editField,'function','user edits must be tracked');
 let state=api.editField(api.createReplanFields({title:'Old',ownerId:'alice',version:1}),'title','Mine');
 state=api.refreshReplanFields(state,{title:'Theirs',ownerId:'alice',version:2});
 state=api.keepMine(state,'title');
 state=api.refreshReplanFields(state,{title:'Theirs',ownerId:'alice',version:3});
 assert.equal(api.hasConflict(state.title),false);
 assert.equal(state.reviewedProjectVersion,3);
 state=api.refreshReplanFields(state,{title:'Another',ownerId:'alice',version:4});
 assert.equal(api.hasConflict(state.title),true);
 assert.equal(state.reviewedProjectVersion,3);
 state=api.refreshReplanFields(state,{title:'Mine',ownerId:'alice',version:5});
 assert.equal(api.hasConflict(state.title),false);
 assert.equal(state.reviewedProjectVersion,5);
 state=api.refreshReplanFields(state,{title:'Theirs',ownerId:'alice',version:6});
 assert.equal(api.hasConflict(state.title),true);
 assert.equal(state.reviewedProjectVersion,5);
});

test('using the latest source resumes following on only that field',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 assert.equal(typeof api.editField,'function','user edits must be tracked');
 let state=api.editField(api.createReplanFields({title:'Old',ownerId:'alice',version:1}),'title','Mine');
 state=api.refreshReplanFields(state,{title:'Theirs',ownerId:'alice',version:2});
 state=api.followLatestSource(state,'title');
 state=api.refreshReplanFields(state,{title:'Latest',ownerId:'alice',version:3});
 assert.equal(api.fieldValue(state.title),'Latest');
 assert.equal(api.hasAnyConflict(state),false);
 assert.equal(state.reviewedProjectVersion,3);
});

test('invalid source versions are rejected without imposing a 100,000 limit',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 const snapshot={title:'Plan',ownerId:'alice',version:1};
 for(const version of [0,-1,1.5,Number.NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
  assert.throws(()=>api.createReplanFields({...snapshot,version}),RangeError);
  assert.throws(()=>api.refreshReplanFields(api.createReplanFields(snapshot),{...snapshot,version}),RangeError);
 }
 assert.equal(api.createReplanFields({...snapshot,version:100001}).reviewedProjectVersion,100001);
});

test('an older project response cannot regress the visible source or reviewed version',async()=>{
 const api=await import('../src/components/workspace/replan-source-state.ts');
 const current=api.createReplanFields({title:'Newer',ownerId:'bob',version:3});
 const delayed=api.refreshReplanFields(current,{title:'Older',ownerId:'alice',version:2});
 assert.equal(api.fieldValue(delayed.title),'Newer');
 assert.equal(api.fieldValue(delayed.owner),'bob');
 assert.equal(delayed.reviewedProjectVersion,3);
});
