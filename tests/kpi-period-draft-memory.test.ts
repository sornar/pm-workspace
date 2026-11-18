import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPeriodDraftMemory,periodWorkflowKey} from '../src/components/workspace/kpi-period-draft-memory.ts';

const alice={workspaceId:'workspace-a',actorId:'alice'},bob={workspaceId:'workspace-a',actorId:'bob'};
const yes=()=>true;
const use=(memory:ReturnType<typeof createPeriodDraftMemory>,owner=alice,period='october',form='measurement',binding='original',valid=yes)=>{
 const lease=memory.acquire(owner,period,form,binding,valid);assert.ok(lease);return lease;
};

test('kept drafts survive a remount and remain independent across forms and periods',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);
 const first=use(memory),second=use(memory,alice,'october','reason'),other=use(memory,alice,'november');
 const input={source:'fictional',attested:true};assert.equal(memory.capture(first,input),1);input.source='changed outside';
 memory.capture(second,{reason:'needs review'});memory.capture(other,{source:'other period'});
 memory.release(first);const reopened=use(memory);
 assert.deepEqual(memory.read(reopened)?.fields,{source:'fictional',attested:true});
 assert.equal(memory.count(alice,'october'),2);assert.equal(memory.count(alice),3);assert.equal(memory.count(bob),0);
 const returned=memory.read(reopened)!;returned.fields.source='changed copy';assert.equal(memory.read(reopened)?.fields.source,'fictional');
});

test('a gap or changed context blocks access until the original context is verified again',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);let verified=true;
 const old=use(memory,alice,'october','measurement','v1',()=>verified);memory.capture(old,{source:'retained'});
 verified=false;assert.equal(memory.read(old),null);assert.equal(memory.capture(old,{source:'stale'}),null);memory.release(old);
 assert.equal(memory.conflicts(alice,'october','v2',yes),true);assert.equal(memory.acquire(alice,'october','measurement','v2',yes),null);
 assert.equal(memory.conflicts(alice,'october','v1',()=>false),true);
 verified=true;const restored=use(memory,alice,'october','measurement','v1',()=>verified);
 assert.deepEqual(memory.read(restored)?.fields,{source:'retained'});assert.equal(memory.conflicts(alice,'october','v1',yes),false);
});

test('owner change purges drafts and invalidates old callbacks even if the owner later returns',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);const old=use(memory);memory.capture(old,{secret:'alice draft'});
 memory.setOwner(bob);assert.equal(memory.read(old),null);assert.equal(memory.capture(old,{secret:'stale'}),null);assert.equal(memory.count(bob),0);
 const current=use(memory,bob);memory.capture(current,{source:'bob draft'});assert.equal(memory.count(bob),1);
 memory.setOwner(alice);assert.equal(memory.read(old),null);assert.equal(memory.count(alice),0);
 assert.equal(memory.read(use(memory)),null);
});

test('one live writer owns a form and stale release or discard cannot change the next writer',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);const old=use(memory);memory.capture(old,{value:'one'});
 assert.equal(memory.acquire(alice,'october','measurement','original',yes),null);
 memory.release(old);const current=use(memory);memory.release(old);assert.equal(memory.capture(old,{value:'stale'}),null);
 assert.equal(memory.capture(current,{value:'two'}),2);assert.equal(memory.discard(old),false);assert.equal(memory.read(current)?.fields.value,'two');
 assert.equal(memory.discard(current),true);assert.equal(memory.capture(current,{value:'resurrected'}),null);assert.equal(memory.count(alice),0);
});

test('an old completion cannot discard newer input and period discard does not touch a separate journal',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);const lease=use(memory),journal=new Map([['request','unchanged original']]);
 const submitted=memory.capture(lease,{value:'before send'});assert.ok(submitted);memory.capture(lease,{value:'typed while pending'});
 assert.equal(memory.isRevision(lease,submitted),false);assert.equal(memory.discard(lease,submitted),false);assert.equal(memory.read(lease)?.fields.value,'typed while pending');
 assert.equal(memory.discardPeriod(alice,'october',()=>false),false);assert.equal(memory.count(alice),1);
 assert.equal(memory.discardPeriod(alice,'october',yes),true);assert.equal(memory.capture(lease,{value:'stale'}),null);assert.equal(journal.get('request'),'unchanged original');
});

test('workflow drafts have distinct identities and explicit discard-all revokes only the current owner',()=>{
 const memory=createPeriodDraftMemory();memory.setOwner(alice);
 const create=periodWorkflowKey('create','team-a','2026-10'),backfill=periodWorkflowKey('backfill','team-a','2026-10');
 assert.notEqual(create,backfill);assert.notEqual(create,periodWorkflowKey('create','team-a','2026-11'));
 const a=use(memory,alice,create,'form'),b=use(memory,alice,backfill,'form');memory.capture(a,{value:'one'});memory.capture(b,{value:'two'});
 assert.equal(memory.discardAll(bob,yes),false);assert.equal(memory.discardAll(alice,()=>false),false);assert.equal(memory.count(alice),2);
 assert.equal(memory.discardAll(alice,yes),true);assert.equal(memory.capture(a,{value:'stale'}),null);assert.equal(memory.read(b),null);assert.equal(memory.count(alice),0);
});
