import {DomainError,fail,identifier} from '../src/domain/validation.ts';
import type {KpiPeriodQuery} from '../src/domain/kpi-period-view.ts';
import type {SessionClaims} from './auth.ts';
import type {KpiPeriodService} from './kpi-period-service.ts';

type Route={kind:'list';query:KpiPeriodQuery}|{kind:'catalog';query:KpiPeriodQuery&{teamId:string}}|{kind:'backfill-access';teamId:string}|{kind:'command'|'backfill-preview'|'bound-outcome'}|{kind:'detail'|'history'|'outcome'|'editor';id:string};
function pagination(url:URL):Pick<KpiPeriodQuery,'limit'|'offset'> {
 const result:Pick<KpiPeriodQuery,'limit'|'offset'>={};
 for(const key of ['limit','offset'] as const){
  const value=url.searchParams.get(key);if(value!==null){
   if(!/^\d+$/.test(value))fail('VALIDATION','Pagination must be a non-negative integer.');
   result[key]=Number(value);
  }
 }
 return result;
}
function query(url:URL,allowed:readonly string[]):void {
 for(const key of url.searchParams.keys()){
  if(!allowed.includes(key)||url.searchParams.getAll(key).length!==1||url.searchParams.get(key)===''){
   fail('VALIDATION','Invalid KPI period query parameter.');
  }
 }
}
function id(segment:string):string {
 let decoded:string;try{decoded=decodeURIComponent(segment);}catch{fail('VALIDATION','Invalid KPI period path.');}
 return identifier(decoded);
}
export function kpiPeriodRoute(method:string,url:URL):Route {
 const suffix=url.pathname.slice('/api/kpi-periods'.length);
 if(suffix==='/commands'){
  query(url,[]);if(method!=='POST')fail('METHOD_NOT_ALLOWED','Use POST for KPI period commands.',405);
  return {kind:'command'};
 }
 if(suffix==='/backfill/preview'){
  query(url,[]);if(method!=='POST')fail('METHOD_NOT_ALLOWED','Use POST for read-only KPI backfill preview.',405);
  return {kind:'backfill-preview'};
 }
 if(suffix==='/backfill/access'){
  query(url,['teamId']);if(method!=='GET')fail('METHOD_NOT_ALLOWED','Use GET to check KPI backfill access.',405);
  return {kind:'backfill-access',teamId:identifier(url.searchParams.get('teamId'))};
 }
 if(suffix==='/outcome/check'){
  query(url,[]);if(method!=='POST')fail('METHOD_NOT_ALLOWED','Use POST to verify the original KPI command.',405);
  return {kind:'bound-outcome'};
 }
 if(method!=='GET')fail('METHOD_NOT_ALLOWED','Use GET for KPI period reads.',405);
 if(suffix==='/catalog'){
  query(url,['teamId','limit','offset']);
  return {kind:'catalog',query:{teamId:identifier(url.searchParams.get('teamId')),...pagination(url)}};
 }
 if(suffix===''){
  query(url,['teamId','month','limit','offset']);
  const filters:KpiPeriodQuery={};
  for(const key of ['teamId','month'] as const){const value=url.searchParams.get(key);if(value!==null)filters[key]=value;}
  return {kind:'list',query:{...filters,...pagination(url)}};
 }
 query(url,[]);
 const segments=suffix.split('/').slice(1);
 if(segments.length===2&&segments[0]==='outcome')return {kind:'outcome',id:id(segments[1])};
 if(segments.length===2&&(segments[1]==='history'||segments[1]==='editor'))return {kind:segments[1],id:id(segments[0])};
 if(segments.length===1&&segments[0])return {kind:'detail',id:id(segments[0])};
 return fail('NOT_FOUND','Unknown KPI period endpoint.',404);
}
/** All period operations bind the verified subject again in the sidecar transaction. */
export async function dispatchKpiPeriod(service:KpiPeriodService,claims:SessionClaims,route:Route,payload?:unknown):Promise<unknown> {
 try{
  switch(route.kind){
   case 'list':return await service.page(claims.uid,route.query,claims.sub);
   case 'catalog':return await service.catalog(claims.uid,route.query,claims.sub);
   case 'backfill-access':return await service.backfillAccess(claims.uid,route.teamId,claims.sub);
   case 'editor':return await service.editor(claims.uid,route.id,claims.sub);
   case 'detail':return await service.detailPage(claims.uid,route.id,claims.sub);
   case 'history':return await service.history(claims.uid,route.id,claims.sub);
   case 'outcome':return await service.outcome(claims.uid,route.id,claims.sub);
   case 'bound-outcome':return await service.boundOutcome(claims.uid,payload,claims.sub);
   case 'command':return await service.execute(claims.uid,payload,new Date().toISOString(),claims.sub);
   case 'backfill-preview':return await service.previewBackfill(claims.uid,payload,claims.sub);
  }
 }catch(error){
  if(error instanceof DomainError)throw error;
  // A transport error can occur after COMMIT. Never label an uncertain write as rejected.
  throw Object.assign(new DomainError('DEPENDENCY_UNAVAILABLE','KPI periods are unavailable. Check the original request result before retrying a write.',503),
   route.kind==='command'?{outcome:'unknown'}:{});
 }
}
