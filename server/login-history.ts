import {projectEvent} from '../src/domain/current-state.ts';
import {randomUUID} from 'node:crypto';
import type {State,Member} from '../src/domain/model.ts';
import {fail} from '../src/domain/validation.ts';

export function recordLogin(input:State,member:Member,now=new Date().toISOString()):{state:State;result:Member}{
 if(!member.active)fail('FORBIDDEN','บัญชีไม่มีสิทธิ์ใช้งาน',403);
 const state=structuredClone(input);
 state.activity.push({id:`evt_${randomUUID()}`,actorId:member.id,action:'LOGIN_SUCCESS',entityId:member.id,detail:'เข้าสู่ระบบสำเร็จ',createdAt:now,requestId:'',requestHash:'',result:{id:member.id,version:member.version},changes:{}});
 projectEvent(state,state.activity.at(-1)!);return {state,result:member};
}
