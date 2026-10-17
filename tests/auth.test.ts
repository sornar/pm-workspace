import test from 'node:test';import assert from 'node:assert/strict';
import {seal,unseal,sameSecret,bindIdentity,authenticateGoogle,issueSession,SESSION_SECONDS,type SessionClaims} from '../server/auth.ts';import {fixture,NOW} from './fixtures.ts';
const secret='test-secret-with-at-least-thirty-two-characters';
test('sessions last exactly 72 hours and expire at the boundary',()=>{
 const now=Math.floor(Date.now()/1000),{token,claims}=issueSession(fixture().members[0],secret);
 assert.equal(SESSION_SECONDS,259200);assert.ok(claims.exp>=now+259200&&claims.exp<=now+259201);
 assert.equal(unseal<SessionClaims>(token,secret,'session',claims.exp-1).uid,claims.uid);
 assert.throws(()=>unseal(token,secret,'session',claims.exp),/UNAUTHENTICATED/);
});
test('signed sessions reject tampering, expiry, and wrong purpose',()=>{
 const token=seal({kind:'session',uid:'alice',exp:200},secret);
 assert.equal(unseal<{uid:string}>(token,secret,'session',100).uid,'alice');
 assert.throws(()=>unseal(token+'x',secret,'session',100),/UNAUTHENTICATED/);
 assert.throws(()=>unseal(token,secret,'session',200),/UNAUTHENTICATED/);
 assert.throws(()=>unseal(token,secret,'challenge',100),/UNAUTHENTICATED/);
 assert.throws(()=>unseal(token,'different-secret','session',100),/UNAUTHENTICATED/);
});
test('CSRF comparison rejects missing and mismatched values',()=>{assert.equal(sameSecret('a','a'),true);assert.equal(sameSecret('a','b'),false);assert.equal(sameSecret('',''),false);assert.equal(sameSecret(undefined,'a'),false);});
test('new Gmail invitation binds stable Google sub',()=>{
 const s=fixture();s.members[1].googleSub='';
 const {state,result}=bindIdentity(s,{sub:'new-sub',email:'ALICE@GMAIL.COM',email_verified:true},NOW);
 assert.equal(result.id,'alice');assert.equal(state.members[1].googleSub,'new-sub');assert.equal(s.members[1].googleSub,'');
});
test('company Workspace invitation can bind across a different domain',()=>{
 const s=fixture();s.members[2].email='bob@company.example';s.members[2].googleSub='';
 assert.equal(bindIdentity(s,{sub:'workspace-bob',email:'bob@company.example',email_verified:true,hd:'company.example'},NOW).result.id,'bob');
});
test('unapproved account, unverified email and non-authoritative email cannot auto-bind',()=>{
 assert.throws(()=>bindIdentity(fixture(),{sub:'stranger',email:'stranger@gmail.com',email_verified:true},NOW),/FORBIDDEN/);
 const s=fixture();s.members[1].googleSub='';s.members[1].email='alice@thirdparty.example';
 assert.throws(()=>bindIdentity(s,{sub:'new-sub',email:'alice@thirdparty.example',email_verified:true},NOW),/FORBIDDEN/);
 s.members[1].email='alice@gmail.com';assert.throws(()=>bindIdentity(s,{sub:'new-sub',email:'alice@gmail.com',email_verified:false},NOW),/FORBIDDEN/);
});
test('bound account uses sub even when email changes, never rebinds to a new sub',()=>{
 assert.equal(bindIdentity(fixture(),{sub:'sub-alice',email:'changed@gmail.com',email_verified:true},NOW).result.id,'alice');
 assert.throws(()=>bindIdentity(fixture(),{sub:'different-sub',email:'alice@gmail.com',email_verified:true},NOW),/FORBIDDEN/);
});
test('deactivated bound account denied',()=>{const s=fixture();s.members[1].active=false;assert.throws(()=>bindIdentity(s,{sub:'sub-alice',email:'alice@gmail.com',email_verified:true},NOW),/FORBIDDEN/);});
test('ENFORCED signup recognizes an explicit Workspace Admin even when the legacy role is MEMBER',()=>{const s=fixture(),admin=s.members[0];admin.role='MEMBER';s.access={workspaceRoles:[{id:'wr-admin',memberId:admin.id,role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:admin.id}};const result=authenticateGoogle(s,{sub:'new-user',email:'new.user@gmail.com',email_verified:true,name:'New User'},'signup',NOW);assert.equal(result.result.status,'pending');});
