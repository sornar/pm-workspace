import type {State} from '../../src/domain/model.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {ActorScope} from '../../src/domain/access.ts';
import {outcomePortfolio} from '../../src/domain/outcome-view.ts';
import {fail} from '../../src/domain/validation.ts';
import type {OutcomePortfolioQuery} from '../../src/domain/outcome-view.ts';
import type {OutcomeReadRepository} from './types.ts';

export class MemoryOutcomeReadRepository implements OutcomeReadRepository {
 private state:State;private kpis:KpiRow[];private now:Date;
 constructor(state:State,kpis:KpiRow[],now=new Date()){this.state=state;this.kpis=kpis;this.now=now;}
 async queryOutcomes(scope:ActorScope,query:OutcomePortfolioQuery){
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return outcomePortfolio(this.state,actor,this.kpis,query,this.now,scope);
 }
}
