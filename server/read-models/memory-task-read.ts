import type {ActorScope} from '../../src/domain/access.ts';
import type {State,WorkstreamDefinition} from '../../src/domain/model.ts';
import {queryTasks,type TaskQuery,type TaskQueryPage} from '../../src/domain/task-query.ts';
import {fail} from '../../src/domain/validation.ts';
import {getWorkstreams} from '../../src/domain/workstreams.ts';
import type {TaskReadRepository} from './types.ts';

export class MemoryTaskReadRepository implements TaskReadRepository {
 private state:State;private workstreams:WorkstreamDefinition[];private now:Date;
 constructor(state:State,workstreams:WorkstreamDefinition[]=getWorkstreams(state),now=new Date()){
  this.state=state;this.workstreams=workstreams;this.now=now;
 }
 async queryTasks(scope:ActorScope,query:TaskQuery):Promise<TaskQueryPage>{
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);
  if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return queryTasks(this.state,this.workstreams,actor,query,this.now,scope);
 }
}
