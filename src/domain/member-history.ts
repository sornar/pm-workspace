import type {State} from './model.ts';

export function lastLoginTimes(state:Pick<State,'activity'|'current'>):Map<string,string>{
 if(state.current)return new Map(state.current.filter(r=>r.kind==='login').map(r=>[r.entityId,String(r.body.at)]));
 const times=new Map<string,string>();
 for(const event of state.activity){
  if(event.action!=='LOGIN_SUCCESS'||!Number.isFinite(Date.parse(event.createdAt)))continue;
  const previous=times.get(event.actorId);
  if(!previous||Date.parse(event.createdAt)>Date.parse(previous))times.set(event.actorId,event.createdAt);
 }
 return times;
}
