import type {ActorScope} from '../../src/domain/access.ts';
import type {State} from '../../src/domain/model.ts';
import {overviewView,type OverviewPage,type OverviewQuery} from '../../src/domain/overview-view.ts';
import type {OverviewReadRepository} from './types.ts';

export class MemoryOverviewReadRepository implements OverviewReadRepository {
 private state:State;private now:Date;
 constructor(state:State,now=new Date()){this.state=state;this.now=now;}
 async queryOverview(scope:ActorScope,query:OverviewQuery):Promise<OverviewPage>{return overviewView(this.state,scope,query,this.now);}
}
