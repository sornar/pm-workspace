import type {State} from './model.ts';
/** Apply the same document visibility to current and paginated audit projections. */
export function hiddenPlanningIds(state:State,actorId:string,pm:boolean):string[]{
 if(pm)return [];
 return (state.current??[]).filter(row=>{
  if(row.kind!=='planning')return false;
  const d=row.body.document as Record<string,unknown>|undefined;
  if(!d||!['template','plan'].includes(String(d.kind)))return false;
  return d.createdBy!==actorId&&d.status!==(d.kind==='template'?'PUBLISHED':'APPROVED');
 }).map(row=>row.entityId);
}
