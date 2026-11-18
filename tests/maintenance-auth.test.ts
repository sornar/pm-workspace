import test from 'node:test';
import assert from 'node:assert/strict';
import {authenticationOnlyChange} from '../server/maintenance-auth.ts';
import {recordLogin} from '../server/login-history.ts';
import {authenticateGoogle} from '../server/auth.ts';
import {fixture} from './fixtures.ts';

test('existing approved login is allowed without changing access',()=>{
 const before=fixture(),after=recordLogin(before,before.members[0]).state;
 assert.equal(authenticationOnlyChange(before,after),true);
 for(const mutate of [
  (s:typeof after)=>{s.tasks[0].title='changed';},
  (s:typeof after)=>{s.members[1].role='PM';},
  (s:typeof after)=>{s.members[0].email='other@gmail.com';},
  (s:typeof after)=>{s.members[0].googleSub='other';},
  (s:typeof after)=>{s.activity[0].actorId='bob';},
  (s:typeof after)=>{s.activity[0].changes={approved:true};},
 ]){const changed=structuredClone(after);mutate(changed);assert.equal(authenticationOnlyChange(before,changed),false);}
});
test('signup and activation cannot masquerade as login during maintenance',()=>{
 const before=fixture();
 const signup=authenticateGoogle(before,{sub:'new',email:'new@gmail.com',email_verified:true},'signup');
 assert.equal(authenticationOnlyChange(before,signup.state),false);
 before.members[0].active=false;
 const altered=structuredClone(before);altered.members[0].active=true;
 assert.equal(authenticationOnlyChange(before,recordLogin(altered,altered.members[0]).state),false);
});
test('login cannot alter existing history',()=>{
 const initial=fixture(),before=recordLogin(initial,initial.members[0]).state;
 const after=recordLogin(before,before.members[0]).state;after.activity[0].detail='rewritten';
 assert.equal(authenticationOnlyChange(before,after),false);
});
