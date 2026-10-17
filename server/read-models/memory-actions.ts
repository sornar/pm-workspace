import type {State} from '../../src/domain/model.ts';
import {actionCenter} from '../../src/domain/action-center.ts';
import type {ActorScope} from '../../src/domain/access.ts';
import {fail} from '../../src/domain/validation.ts';
import type {ActionReadQuery,ActionReadRepository} from './types.ts';

export class MemoryActionReadRepository implements ActionReadRepository {
 private state:State;private now:Date;
 constructor(state:State,now=new Date()){this.state=state;this.now=now;}
 async queryActions(scope:ActorScope,query:ActionReadQuery){
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return actionCenter(this.state,actor,this.now.toISOString(),query,scope);
 }
}
