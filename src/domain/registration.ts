import type {State} from './model.ts';

export type SignupStatus = 'pending' | 'rejected' | 'approved';

/** Registration status is materialized after migration, with a legacy audit fallback. */
export function signupStatus(state:State,memberId:string):SignupStatus|undefined {
 if(state.current)return state.current.find(r=>r.kind==='registration'&&r.entityId===memberId)?.body.status as SignupStatus|undefined;
 const event=[...state.activity].reverse().find(a=>a.entityId===memberId&&
  (a.action==='REQUEST_GOOGLE_ACCESS'||a.action==='REVIEW_SIGNUP'));
 if(!event)return undefined;
 return event.action==='REQUEST_GOOGLE_ACCESS'?'pending':event.changes.approved===true?'approved':'rejected';
}
