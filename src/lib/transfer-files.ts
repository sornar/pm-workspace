import {csvText,parseCsv,type DataRow} from '../domain/data-transfer.ts';

export function downloadBlob(name:string,blob:Blob){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
/** G3=B: CSV-only candidate. Keep explicit runtime denial for stale XLSX callers. */
export async function exportFile(name:string,headers:string[],rows:DataRow[],format:'csv'|'xlsx'){
 if(format!=='csv')throw Error('XLSX is disabled. Use CSV-only export.');
 downloadBlob(name+'.csv',new Blob([csvText(headers,rows)],{type:'text/csv;charset=utf-8'}));
}
export async function readImportFile(file:File,maxRows=200):Promise<DataRow[]>{
 if(!/\.csv$/i.test(file.name))throw Error('XLSX is disabled. Choose a CSV-only file.');
 if(file.size>5*1024*1024)throw Error('File must be no larger than 5 MB.');
 return parseCsv(await file.text(),maxRows);
}
