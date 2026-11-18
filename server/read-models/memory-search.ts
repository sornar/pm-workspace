import type {State} from '../../src/domain/model.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {ActorScope} from '../../src/domain/access.ts';
import {searchWorkspace} from '../../src/domain/search.ts';
import {fail} from '../../src/domain/validation.ts';
import type {SearchReadQuery,SearchReadRepository} from './types.ts';

export class MemorySearchReadRepository implements SearchReadRepository {
 private state:State;private kpis:readonly KpiRow[];
 constructor(state:State,kpis:readonly KpiRow[]=[]){this.state=state;this.kpis=kpis;}
 async search(scope:ActorScope,query:SearchReadQuery){
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return {items:searchWorkspace(this.state,actor,query.q,query.limit,this.kpis,scope)};
 }
}
