import type {KpiCatalogSource,KpiPeriodCatalogPage} from '@/domain/kpi-period-edit-view';

export type CreateDraftRow={sourceId:number;pageOffset:number;definition:string;aggregation:string;direction:string;target:string;weight:string;editorId:string;inputKey:string;sourceContract:string};
const fields=['sourceId','pageOffset','definition','aggregation','direction','target','weight','editorId','inputKey','sourceContract'].sort().join(',');
export const catalogDefinition=(item:KpiCatalogSource)=>JSON.stringify([item.id,item.teamId,item.definitionVersion,item.title,item.unit,String(item.target)]);

/** A malformed in-memory draft remains quarantined; never guess its shape. */
export function parseCreateDraftRows(value:string):CreateDraftRow[]|null{
 try{
  const parsed:unknown=JSON.parse(value);if(!Array.isArray(parsed)||parsed.length>100)return null;
  const seen=new Set<number>();
  for(const item of parsed){
   if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).sort().join(',')!==fields)return null;
   const row=item as Record<string,unknown>;
   if(!Number.isSafeInteger(row.sourceId)||Number(row.sourceId)<1||seen.has(Number(row.sourceId))||!Number.isSafeInteger(row.pageOffset)||Number(row.pageOffset)<0||Number(row.pageOffset)>100000||Number(row.pageOffset)%20!==0)return null;
   if(['definition','aggregation','direction','target','weight','editorId','inputKey','sourceContract'].some(key=>typeof row[key]!=='string'))return null;
   seen.add(Number(row.sourceId));
  }
  return parsed as CreateDraftRow[];
 }catch{return null;}
}

/** Validate the requested page before using it as an authorization observation. */
export function isCatalogPage(value:unknown,teamId:string,offset:number):value is KpiPeriodCatalogPage{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const page=value as Partial<KpiPeriodCatalogPage>;
 if(page.sourceState!=='ready'||typeof page.checkedAt!=='string'||page.offset!==offset||page.limit!==20||!Number.isSafeInteger(page.total)||Number(page.total)<0||!Array.isArray(page.items)||page.items.length>20||!Array.isArray(page.members))return false;
 if(page.items.length>0&&offset+page.items.length>Number(page.total))return false;
 const ids=new Set<number>(),members=new Set<string>();
 for(const item of page.items){
  if(!item||!Number.isSafeInteger(item.id)||item.id<1||ids.has(item.id)||item.teamId!==teamId||!Number.isSafeInteger(item.definitionVersion)||item.definitionVersion<1||typeof item.title!=='string'||typeof item.unit!=='string'||typeof item.target!=='string'&&typeof item.target!=='number')return false;
  if(typeof item.target==='number'&&!Number.isFinite(item.target))return false;ids.add(item.id);
 }
 for(const member of page.members){if(!member||typeof member.id!=='string'||!member.id.trim()||typeof member.name!=='string'||members.has(member.id))return false;members.add(member.id);}
 return true;
}

export function inspectCreateSelections(rows:CreateDraftRow[],pages:ReadonlyMap<number,KpiPeriodCatalogPage>):'checking'|'conflict'|'ready'{
 const observations=new Map<number,string>();
 for(const page of pages.values())for(const source of page.items){const key=catalogDefinition(source),prior=observations.get(source.id);if(prior!==undefined&&prior!==key)return 'conflict';observations.set(source.id,key);}
 for(const row of rows){
  const page=pages.get(row.pageOffset);if(!page)return 'checking';
  const source=page.items.find(item=>item.id===row.sourceId);
  if(!source||catalogDefinition(source)!==row.definition||row.editorId&&![...pages.values()].every(item=>item.members.some(member=>member.id===row.editorId)))return 'conflict';
 }
 return 'ready';
}

/** Identify only selections the current read cannot verify, without exposing old labels. */
export function unresolvedCreateSelections(rows:CreateDraftRow[],pages:ReadonlyMap<number,KpiPeriodCatalogPage>):number[]|null{
 if(rows.some(row=>!pages.has(row.pageOffset)))return null;
 const seen=new Map<number,string>(),ambiguous=new Set<number>();
 for(const page of pages.values())for(const source of page.items){const value=catalogDefinition(source),old=seen.get(source.id);if(old!==undefined&&old!==value)ambiguous.add(source.id);seen.set(source.id,value);}
 return rows.filter(row=>{
  const source=pages.get(row.pageOffset)!.items.find(item=>item.id===row.sourceId);
  return !source||ambiguous.has(row.sourceId)||catalogDefinition(source)!==row.definition||!!row.editorId&&![...pages.values()].every(page=>page.members.some(member=>member.id===row.editorId));
 }).map(row=>row.sourceId);
}
