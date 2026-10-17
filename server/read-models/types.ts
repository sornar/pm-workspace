import type {ActorScope} from '../../src/domain/access.ts';
import type {ActionCategory,ActionPage} from '../../src/domain/action-center.ts';
import type {OutcomePortfolioPage,OutcomePortfolioQuery} from '../../src/domain/outcome-view.ts';
import type {PortfolioPage,PortfolioQuery} from '../../src/domain/portfolio.ts';
import type {SearchResult} from '../../src/domain/search.ts';
import type {TaskQuery,TaskQueryPage} from '../../src/domain/task-query.ts';
import type {OverviewPage,OverviewQuery} from '../../src/domain/overview-view.ts';
import type {ProjectReviewPage,ProjectReviewQuery} from '../../src/domain/project-review.ts';
import type {KpiRow} from '../kpi-store.ts';

export interface TaskReadRepository {queryTasks(scope:ActorScope,query:TaskQuery):Promise<TaskQueryPage>;}
export interface OverviewReadRepository {queryOverview(scope:ActorScope,query:OverviewQuery):Promise<OverviewPage>;}
export interface TaskDetailReadRepository {queryTaskDetail(scope:ActorScope,taskId:string):Promise<import('../../src/domain/task-detail-view.ts').TaskDetailPage>;}
export interface ActionReadQuery {category?:ActionCategory;limit:number;cursor?:string;}
export interface ActionReadRepository {queryActions(scope:ActorScope,query:ActionReadQuery):Promise<ActionPage>;}
export interface SearchReadQuery {q:string;limit:number;}
export interface SearchPage {items:SearchResult[];}
export interface SearchReadRepository {search(scope:ActorScope,query:SearchReadQuery):Promise<SearchPage>;}
export interface OutcomeReadRepository {queryOutcomes(scope:ActorScope,query:OutcomePortfolioQuery):Promise<OutcomePortfolioPage>;}
export interface PortfolioReadRepository {queryPortfolio(scope:ActorScope,query:PortfolioQuery):Promise<PortfolioPage>;}
export interface ProjectReviewSourceReaders {kpis?:(ids:number[])=>Promise<readonly KpiRow[]>;fteAvailable?:boolean;}
export interface ProjectReviewReadRepository {queryProjectReview(scope:ActorScope,query:ProjectReviewQuery):Promise<ProjectReviewPage>;}
