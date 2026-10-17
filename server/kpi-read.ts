import type {KpiRow,KpiStore} from './kpi-store.ts';

export async function kpiPage(store:KpiStore,limit:number,offset:number,visibleTeamIds?:ReadonlySet<string>):Promise<KpiRow[]> {
 return store.list(limit,offset,visibleTeamIds);
}
