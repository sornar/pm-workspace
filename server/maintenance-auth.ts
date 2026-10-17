import {projectEvent} from '../src/domain/current-state.ts';
import {isDeepStrictEqual} from 'node:util';
import type {State} from '../src/domain/model.ts';

/** Only an existing approved member's subject binding and login audit may pass
 * maintenance. Inspect the entire state delta, never trust event names alone. */
export function authenticationOnlyChange(before:State,after:State):boolean {
 const events=after.activity.slice(before.activity.length);
 if(events.length<1||events.length>2||!isDeepStrictEqual(before.activity,after.activity.slice(0,before.activity.length)))return false;
 const login=events.at(-1)!;
 if(login.action!=='LOGIN_SUCCESS')return false;
 const member=before.members.find(m=>m.id===login.actorId);
 if(!member?.active)return false;
 const next=after.members.find(m=>m.id===member.id);
 if(!next?.googleSub)return false;
 const binding=events.length===2;
 if(binding&&(member.googleSub||events[0].action!=='BIND_GOOGLE_ACCOUNT'))return false;
 const expectedMember=binding?{...member,googleSub:next.googleSub,version:member.version+1}:member;
 if(!isDeepStrictEqual(after.members,before.members.map(m=>m.id===member.id?expectedMember:m)))return false;
 for(const event of events){
  if(event.actorId!==member.id||event.entityId!==member.id||event.requestId!==''||event.requestHash!==''||
   !isDeepStrictEqual(event.result,{id:member.id,version:expectedMember.version})||
   !isDeepStrictEqual(event.changes,event.action==='BIND_GOOGLE_ACCOUNT'?{bound:true}:{}))return false;
 }
 if(new Set(after.activity.map(e=>e.id)).size!==after.activity.length)return false;
 const expected={...structuredClone(before),members:after.members,activity:after.activity};for(const event of events)projectEvent(expected,event);return isDeepStrictEqual(expected,after);
}
