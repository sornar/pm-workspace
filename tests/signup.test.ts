import test from 'node:test';
import assert from 'node:assert/strict';
import {authenticateGoogle} from '../server/auth.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {signupStatus} from '../src/domain/registration.ts';
import {Repository,MemoryStore} from '../server/store.ts';
import {encodeState,decodeState} from '../server/sheets.ts';
import {fixture,envelope,NOW} from './fixtures.ts';
const identity={sub:'new-google-sub',email:'new@gmail.com',email_verified:true,name:'New Member'};

test('Google signup stays inactive, private, and persists through existing Sheets schema',()=>{
 const source=fixture(),{state,result}=authenticateGoogle(source,identity,'signup',NOW);
 assert.deepEqual(result,{status:'pending'});assert.equal(source.members.length,3);
 const member=state.members.at(-1)!;
 assert.equal(member.active,false);assert.equal(member.role,'MEMBER');assert.equal(signupStatus(state,member.id),'pending');
 assert.deepEqual(decodeState(encodeState(state)),state);
 assert.equal(publicData(state).members.some(m=>m.id===member.id),false);
 assert.equal(publicData(state).activity.some(a=>a.entityId===member.id),false);
 assert.equal(publicData(state,true).members.at(-1)?.signupStatus,'pending');
 assert.throws(()=>applyCommand(state,member.id,envelope({type:'CREATE_TASK',fields:{title:'No access',workstream:'ORDERING',workType:'BAU',estimatedHours:8}})),/FORBIDDEN/);
});
test('concurrent repeated Google signup creates exactly one pending member',async()=>{
 const repo=new Repository(new MemoryStore(fixture()));
 await Promise.all([1,2,3].map(()=>repo.transact(s=>authenticateGoogle(s,identity,'signup',NOW))));
 const state=await repo.read();assert.equal(state.members.length,4);assert.equal(state.activity.length,1);
 assert.deepEqual(authenticateGoogle(state,identity,'signin').result,{status:'pending'});
});
test('only PM can approve a pending signup; approval preserves MEMBER role and audits decision',()=>{
 const {state}=authenticateGoogle(fixture(),identity,'signup',NOW);const member=state.members.at(-1)!;
 const command=envelope({type:'REVIEW_SIGNUP',id:member.id,version:1,approved:true});
 assert.throws(()=>applyCommand(state,'alice',command),/FORBIDDEN/);
 assert.throws(()=>applyCommand(state,'pm',envelope({type:'UPDATE_MEMBER',id:member.id,version:1,active:true,role:'PM'})),/INVALID_STATE/);
 const approved=applyCommand(state,'pm',command,NOW).state;
 assert.equal(approved.members.at(-1)?.role,'MEMBER');assert.equal(signupStatus(approved,member.id),'approved');
 assert.equal(authenticateGoogle(approved,identity,'signin').result.status,'authenticated');
 assert.deepEqual(applyCommand(approved,'pm',command).state,approved);
 assert.throws(()=>applyCommand(approved,'pm',envelope({type:'REVIEW_SIGNUP',id:member.id,version:1,approved:false})),/CONFLICT/);
});
test('rejection and suspended accounts cannot regain access by signing up again',()=>{
 const {state}=authenticateGoogle(fixture(),identity,'signup',NOW);const member=state.members.at(-1)!;
 const rejected=applyCommand(state,'pm',envelope({type:'REVIEW_SIGNUP',id:member.id,version:1,approved:false})).state;
 for(const intent of ['signin','signup'] as const)assert.deepEqual(authenticateGoogle(rejected,identity,intent).result,{status:'rejected'});
 const suspended=fixture();suspended.members[1].active=false;
 assert.throws(()=>authenticateGoogle(suspended,{...identity,sub:'sub-alice',email:'alice@gmail.com'},'signup'),/FORBIDDEN/);
 assert.throws(()=>authenticateGoogle(rejected,{...identity,sub:'another-sub'},'signup'),/FORBIDDEN/);
});
test('signin does not auto-enroll, signup rejects unverified identities and preserves invited accounts',()=>{
 assert.throws(()=>authenticateGoogle(fixture(),identity,'signin'),/NOT_REGISTERED/);
 assert.throws(()=>authenticateGoogle(fixture(),{...identity,email_verified:false},'signup'),/FORBIDDEN/);
 assert.throws(()=>authenticateGoogle(fixture(),{...identity,email:'new@external.example'},'signup'),/FORBIDDEN/);
 const invited=fixture();invited.members[1].googleSub='';
 const result=authenticateGoogle(invited,{...identity,email:'alice@gmail.com'},'signup');
 assert.equal(result.result.status,'authenticated');assert.equal(result.state.members.length,3);
});
