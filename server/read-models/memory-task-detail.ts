import type {ActorScope} from '../../src/domain/access.ts';
import type {State} from '../../src/domain/model.ts';
import {taskDetailView} from '../../src/domain/task-detail-view.ts';
import type {TaskDetailReadRepository} from './types.ts';

export class MemoryTaskDetailReadRepository implements TaskDetailReadRepository {
 private state:State;private now:Date;
 constructor(state:State,now=new Date()){this.state=state;this.now=now;}
 async queryTaskDetail(scope:ActorScope,taskId:string){return taskDetailView(this.state,scope,taskId,this.now);}
}
