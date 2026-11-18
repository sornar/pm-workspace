import test from 'node:test';import assert from 'node:assert/strict';
import {recordLogin} from '../server/login-history.ts';import {lastLoginTimes} from '../src/domain/member-history.ts';import {fixture} from './fixtures.ts';
test('login history preserves account creation and version and selects latest event regardless of row order',()=>{
 const input=fixture(),member=input.members[0],before=structuredClone(input);
 const first=recordLogin(input,member,'2026-09-14T01:00:00Z');
 const second=recordLogin(first.state,member,'2026-09-14T02:00:00Z');
 assert.deepEqual(input,before);assert.deepEqual(second.state.members,input.members);
 second.state.activity.reverse();assert.equal(lastLoginTimes(second.state).get(member.id),'2026-09-14T02:00:00Z');
 assert.equal(lastLoginTimes(input).get(member.id),undefined);
 assert.throws(()=>recordLogin(input,{...member,active:false}));
});
