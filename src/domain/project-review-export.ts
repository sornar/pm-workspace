import type {ProjectReviewPage} from './project-review';

/** Explicit columns avoid copying adapter payloads or private source fields. */
export function projectReviewExportRows(page:ProjectReviewPage,language:'th'|'en'):Array<Record<string,string|number|boolean>> {
 const label=language==='th'?'ข้อมูลล่าสุด':'Latest state';
 const base={project:page.project.title,view:label,checkedAt:page.latestStateCheckedAt,fteWeek:page.weekStart};
 const taskOwner=page.query.ownerId?page.ownerOptions.find(owner=>owner.id===page.query.ownerId)?.name:page.project.ownerName;
 return [
  {...base,source:'PM',title:page.project.title,reason:'TASK_FACTS',owner:taskOwner??'',requester:'',sourceDate:'',sourceStatus:page.sources.pm.status,sourceCheckedAt:page.sources.pm.checkedAt,plannedHours:'',actualHours:'',taskTotal:page.facts.total,taskDone:page.facts.done,taskOpen:page.facts.open,taskBlocked:page.facts.blocked,taskOverdue:page.facts.overdue,taskReview:page.facts.review,href:'/projects',taskUnscheduled:page.facts.unscheduled},
  {...base,source:'FTE',title:page.project.title,reason:'SELECTED_FTE_WEEK',owner:'',requester:'',sourceDate:page.weekStart,sourceStatus:page.sources.fte.status,sourceCheckedAt:page.sources.fte.checkedAt,plannedHours:page.weeklyHours?.plannedHours??'',actualHours:page.weeklyHours?.actualHours??'',planEntryCount:page.weeklyHours?.planEntryCount??'',actualEntryCount:page.weeklyHours?.actualEntryCount??'',href:'/fte?week='+encodeURIComponent(page.weekStart)},
  {...base,source:'KPI_SOURCE',title:page.project.title,reason:'CONNECTED_OUTCOMES_SOURCE',owner:'',requester:'',sourceDate:'',sourceStatus:page.sources.outcomes.status,sourceCheckedAt:page.sources.outcomes.checkedAt},
  ...page.items.map(item=>({...base,source:item.sourceKind,title:item.title,reason:item.reasons.join(' | '),owner:item.ownerName??'',requester:item.requesterName??'',sourceDate:item.sourceUpdatedAt??item.dueDate??'',sourceStatus:'ready',sourceCheckedAt:item.sourceKind==='FTE'?page.sources.fte.checkedAt:page.sources.pm.checkedAt,canAct:item.canAct,href:item.href})),
  ...(page.outcomes??[]).map(item=>({...base,source:'KPI',title:item.title,reason:'EXPLICIT_OUTCOME_LINK',owner:'',requester:'',sourceDate:'',sourceStatus:page.sources.outcomes.status,sourceCheckedAt:page.sources.outcomes.checkedAt,href:item.href}))
 ];
}
