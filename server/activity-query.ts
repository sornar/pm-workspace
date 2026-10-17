import type {PublicActivity,State} from '../src/domain/model.ts';
import {activityDetail} from '../src/lib/i18n/activity.ts';
import {isHumanActivity} from '../src/domain/activity-visibility.ts';
export interface ActivityQuery {actor:string;action:string;entity:string;search:string;since:string;offset:number;limit:number;hidden:string[];matchingIds:string[];}
export interface ActivityPage {items:PublicActivity[];total:number;actors:string[];actions:string[];}
export function memoryActivityPage(state:State,q:ActivityQuery):ActivityPage {
 const visible=state.activity.filter(e=>isHumanActivity(e.action)&&!q.hidden.includes(e.entityId));
 const search=q.search.toLocaleLowerCase();
 const events=visible.filter(e=>(!q.actor||e.actorId===q.actor)&&(!q.action||e.action===q.action)&&(!q.entity||e.entityId===q.entity)&&(!q.since||Date.parse(e.createdAt)>=Date.parse(q.since))&&(!search||[e.detail,activityDetail(e,'en'),e.action,e.entityId].join(' ').toLocaleLowerCase().includes(search)||q.matchingIds.includes(e.entityId)||q.matchingIds.includes(e.actorId))).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)||b.id.localeCompare(a.id));
 return {items:events.slice(q.offset,q.offset+q.limit).map(({id,actorId,action,entityId,detail,createdAt})=>({id,actorId,action,entityId,detail,createdAt})),total:events.length,actors:[...new Set(visible.map(e=>e.actorId))],actions:[...new Set(visible.map(e=>e.action))].sort()};
}
