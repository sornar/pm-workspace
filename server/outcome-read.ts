import type {KpiRow,KpiStore} from './kpi-store.ts';
import {safeErrorCode,type LogSink} from './observability.ts';
import {fail} from '../src/domain/validation.ts';

/** The 1.4 compatibility read adapter; 2.0 replaces production composition with scoped SQL. */
export async function readKpiCatalog(store:KpiStore):Promise<KpiRow[]>{
 const result:KpiRow[]=[],seen=new Set<number>();
 for(let offset=0;;offset+=500){
  const page=await store.list(500,offset);
  for(const row of page){
   if(!Number.isSafeInteger(row.id)||row.id<1||seen.has(row.id))fail('DEPENDENCY_UNAVAILABLE','The KPI catalog changed while reading. Retry the view.',503);
   seen.add(row.id);
   // Drop notes, SMART documents and other fields not used by outcome/search reads.
   result.push({id:row.id,name:row.name,team:row.team,team_id:row.team_id,workstream_id:row.workstream_id,target:row.target,actual:row.actual,unit:row.unit,rating_grade:row.rating_grade});
  }
  if(page.length<500)return result;
 }
}

export async function outcomeDependency<T>(dependency:'pm'|'kpi',requestId:string,log:LogSink,work:()=>Promise<T>):Promise<T>{
 const started=performance.now();
 try{
  const result=await work();
  log({event:'read_dependency',requestId,route:'/api/outcomes',dependency,ok:true,durationMs:Math.round(performance.now()-started)});
  return result;
 }catch(error){
  log({event:'read_dependency',requestId,route:'/api/outcomes',dependency,ok:false,errorCode:safeErrorCode(error),durationMs:Math.round(performance.now()-started)});
  fail('DEPENDENCY_UNAVAILABLE','Outcome data is temporarily unavailable. Retry without changing the request.',503);
 }
}
