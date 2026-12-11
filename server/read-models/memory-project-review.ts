import type {ActorScope} from '../../src/domain/access.ts';
import {actorScope as freshScope} from '../../src/domain/access.ts';
import type {State} from '../../src/domain/model.ts';
import {normalizeProjectReviewSelection,projectReview,projectReviewSelection,type ProjectReviewQuery} from '../../src/domain/project-review.ts';
import {fail} from '../../src/domain/validation.ts';
import type {ProjectReviewReadRepository,ProjectReviewSourceReaders} from './types.ts';

export class MemoryProjectReviewReadRepository implements ProjectReviewReadRepository {
 private state:State;private now:Date;private readers:ProjectReviewSourceReaders;
 constructor(state:State,now=new Date(),readers:ProjectReviewSourceReaders={}){this.state=state;this.now=now;this.readers=readers;}
 async queryProjectReview(scope:ActorScope,query:ProjectReviewQuery){
  const normalized=normalizeProjectReviewSelection(query);
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  const current=freshScope(this.state.access,actor);
  if(!this.readers.kpis)return projectReview(this.state,current,normalized,this.now,{fteAvailable:this.readers.fteAvailable,kpiCheckedAt:new Date().toISOString()});
  const {project,projectTasks}=projectReviewSelection(this.state,current,normalized);
  const taskIds=new Set(projectTasks.map(task=>task.id));
  const ids=[...new Set((this.state.outcomeLinks??[]).filter(link=>link.targetKind==='project'?link.targetId===project.id:taskIds.has(link.targetId)).map(link=>link.kpiId))];
  let kpis;
  try{kpis=ids.length?await this.readers.kpis(ids):[];}catch{/* Optional source errors never expose messages or become recorded zero. */}
  return projectReview(this.state,current,normalized,this.now,{fteAvailable:this.readers.fteAvailable,kpis,kpiCheckedAt:new Date().toISOString()});
 }
}
