import {csvText,parseCsv,type DataRow} from '../domain/data-transfer.ts';

export function downloadBlob(name:string,blob:Blob,assertCurrent?:()=>void){
 assertCurrent?.();const url=URL.createObjectURL(blob);
 try{const link=document.createElement('a');link.href=url;link.download=name;assertCurrent?.();link.click();}
 catch(error){URL.revokeObjectURL(url);throw error;}
 setTimeout(()=>URL.revokeObjectURL(url),1000);
}
/** G3=B: CSV-only candidate. Keep explicit runtime denial for stale XLSX callers. */
export async function exportFile(name:string,headers:string[],rows:DataRow[],format:'csv'|'xlsx',assertCurrent?:()=>void){
 if(format!=='csv')throw Error('XLSX is disabled. Use CSV-only export.');
 const blob=new Blob([csvText(headers,rows)],{type:'text/csv;charset=utf-8'});downloadBlob(name+'.csv',blob,assertCurrent);
}
export async function readImportFile(file:File,maxRows=200):Promise<DataRow[]>{
 if(!/\.csv$/i.test(file.name))throw Error('XLSX is disabled. Choose a CSV-only file.');
 if(file.size>5*1024*1024)throw Error('File must be no larger than 5 MB.');
 let bytes:ArrayBuffer,text:string;
 try{bytes=await file.arrayBuffer();}catch{throw Error('อ่านไฟล์ CSV ไม่ได้ กรุณาเลือกไฟล์อีกครั้ง / Could not read the CSV file. Please choose it again.');}
 try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Error('ไฟล์ต้องเป็น CSV แบบ UTF-8 ที่ถูกต้อง / Invalid UTF-8 CSV. Save as UTF-8 and retry.');}
 // Content policy is separate from encoding: TAB/LF/CR and valid U+FFFD remain data.
 for(const char of text){const code=char.charCodeAt(0);if((code<32&&code!==9&&code!==10&&code!==13)||code===127)throw Error('ไฟล์ CSV มีอักขระควบคุมที่ไม่รองรับ / Unsupported control characters in CSV.');}
 return parseCsv(text,maxRows);
}
