import type {ActorScope} from '../../src/domain/access.ts';
import type {State} from '../../src/domain/model.ts';
import {portfolioView,type PortfolioQuery} from '../../src/domain/portfolio.ts';
import {fail} from '../../src/domain/validation.ts';
import type {KpiRow} from '../kpi-store.ts';
import type {PortfolioReadRepository} from './types.ts';

export class MemoryPortfolioReadRepository implements PortfolioReadRepository {
 private state:State;private kpis:readonly KpiRow[];private now:Date;
 constructor(state:State,kpis:readonly KpiRow[]=[],now=new Date()){this.state=state;this.kpis=kpis;this.now=now;}
 async queryPortfolio(scope:ActorScope,query:PortfolioQuery){
  const actor=this.state.members.find(member=>member.id===scope.memberId&&member.active);if(!actor)fail('FORBIDDEN','Member access is not active.',403);
  return portfolioView(this.state,actor,this.kpis,query,this.now,scope);
 }
}
