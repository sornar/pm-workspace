import type {ActorScope} from '../../src/domain/access.ts';
import {actorScope as freshScope,canReadProject,canReadTask} from '../../src/domain/access.ts';
import type {State} from '../../src/domain/model.ts';
import {normalizeProjectReviewQuery,projectReview,type ProjectReviewQuery} from '../../src/domain/project-review.ts';
import {fail} from '../../src/domain/validation.ts';
import type {ProjectReviewReadRepository,ProjectReviewSourceReaders} from './types.ts';

export class MemoryProjectReviewReadRepository implements ProjectReviewReadRepository {
 private state:State;private now:Date;private readers:ProjectReviewSourceReaders;
 constructor(state:State,now=new Date(),readers:ProjectReviewSourceReaders={}){this.state=state;this.now=now;this.readers=readers;}
 async queryProjectReview(scope:ActorScope,query:ProjectReviewQuery){
  normalizeProjectReviewQuery(new URLSearchParams({project:query.projectId,weekStart:query.weekStart,...(query.teamId?{team:query.teamId}:{})}));
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const current=freshScope(this.state.access,actor),project=this.state.projects.find(row=>row.id===query.projectId);
  if(!project||!canReadProject(this.state,current,project))fail('NOT_FOUND','Project unavailable in this scope.',404);
  const taskIds=new Set(this.state.tasks.filter(task=>task.projectId===project.id&&canReadTask(this.state,current,task)).map(task=>task.id));
  const ids=[...new Set((this.state.outcomeLinks??[]).filter(link=>link.targetKind==='project'?link.targetId===project.id:taskIds.has(link.targetId)).map(link=>link.kpiId))];
  let kpis;
  if(this.readers.kpis){try{kpis=ids.length?await this.readers.kpis(ids):[];}catch{/* Optional source errors never expose messages or become recorded zero. */}}
  return projectReview(this.state,current,query,this.now,{fteAvailable:this.readers.fteAvailable,kpis,kpiCheckedAt:new Date().toISOString()});
 }
}
