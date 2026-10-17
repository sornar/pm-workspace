import type {State,Activity,CurrentRecord} from './model.ts';
import {getWorkstreams} from './workstreams.ts';
import {taskParents} from './task-hierarchy.ts';
import {getGovernance} from './governance.ts';
import {signupStatus} from './registration.ts';
import {lastLoginTimes} from './member-history.ts';

export function setCurrent(state:State,kind:CurrentRecord['kind'],entityId:string,body:Record<string,unknown>):void {
 if(!state.current)return;
 const id=kind+':'+entityId,index=state.current.findIndex(r=>r.id===id);
 const row={id,kind,entityId,body:structuredClone(body)};
 if(index<0)state.current.push(row);else state.current[index]=row;
}
export function projectEvent(state:State,event:Activity):void {
 if(!state.current)return;
 if(['CREATE_WORKSTREAM','UPDATE_WORKSTREAM','SET_WORKSTREAM_ACTIVE'].includes(event.action))setCurrent(state,'workstream',event.entityId,event.changes.workstream as Record<string,unknown>);
 if(event.action==='CREATE_SUBTASK')setCurrent(state,'hierarchy',event.entityId,{parentId:event.changes.parentId});
 if(['CREATE_GOVERNANCE','UPDATE_GOVERNANCE','DECIDE_GOVERNANCE'].includes(event.action))setCurrent(state,'governance',event.entityId,event.changes.governance as Record<string,unknown>);
 if(event.action==='REQUEST_GOOGLE_ACCESS'||event.action==='REVIEW_SIGNUP')setCurrent(state,'registration',event.entityId,{status:event.action==='REQUEST_GOOGLE_ACCESS'?'pending':event.changes.approved===true?'approved':'rejected'});
 if(event.action==='LOGIN_SUCCESS')setCurrent(state,'login',event.actorId,{at:event.createdAt});
}
/** Explicit migration only: once present, current rows are authoritative. */
export function materializeCurrent(input:State):State {
 if(input.current)return structuredClone(input);
 const workstreams=getWorkstreams(input),hierarchy=taskParents(input),governance=getGovernance(input),logins=lastLoginTimes(input);
 const registrations=input.members.map(m=>({id:m.id,status:signupStatus(input,m.id)}));
 const state=structuredClone(input);state.current=[];
 for(const row of workstreams)setCurrent(state,'workstream',row.id,{...row});
 for(const [id,parentId] of hierarchy)setCurrent(state,'hierarchy',id,{parentId});
 for(const row of governance)setCurrent(state,'governance',row.id,{...row});
 for(const row of registrations)if(row.status)setCurrent(state,'registration',row.id,{status:row.status});
 for(const [id,at] of logins)setCurrent(state,'login',id,{at});
 return state;
}
