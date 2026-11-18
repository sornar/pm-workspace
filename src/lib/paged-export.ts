/** Check the next page at the inclusive cap rather than discarding a full export. */
export async function collectExportPages<T>(load:(offset:number)=>Promise<T[]>,pageSize=100,maxRows=20000):Promise<T[]>{
 const rows:T[]=[];
 for(let offset=0;offset<=maxRows;offset+=pageSize){
  const page=await load(offset);
  if(rows.length+page.length>maxRows)throw Error(`Export is limited to ${maxRows.toLocaleString('en-US')} audit events.`);
  rows.push(...page);
  if(page.length<pageSize)return rows;
 }
 throw Error(`Export is limited to ${maxRows.toLocaleString('en-US')} audit events.`);
}
