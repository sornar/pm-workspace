import {validateState} from '../src/domain/state-validation.ts';
import {upgradeLegacyState} from '../src/domain/state-upgrade.ts';
import {taskParents} from '../src/domain/task-hierarchy.ts';
import {SheetsError,rejectedWrite} from './upstream-error.ts';
import {stateFingerprint} from './control-store.ts';
import type {State} from '../src/domain/model.ts';import {STATUSES,PRIORITIES} from '../src/domain/model.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {fail,DomainError} from '../src/domain/validation.ts';import type {StateStore} from './store.ts';
export const SCHEMAS={
 TeamMembers:{key:'members',headers:['id','name','email','googleSub','role','active','version','createdAt','defaultWeeklyCapacityHours'],bool:['active'],number:['version'],json:[]},
 Projects:{key:'projects',headers:['id','title','description','ownerId','startDate','dueDate','archived','version','createdAt','updatedAt'],bool:['archived'],number:['version'],json:[]},
 Tasks:{key:'tasks',headers:['id','title','description','workstream','projectId','ownerId','priority','plannedStartDate','dueDate','status','requiresReview','workType','estimatedHours','version','createdBy','createdAt','updatedAt'],bool:['requiresReview'],number:['version'],json:[]},
 TaskLinks:{key:'links',headers:['id','sourceId','targetId','active','createdAt'],bool:['active'],number:[],json:[]},
 TaskUpdates:{key:'updates',headers:['id','taskId','authorId','kind','message','createdAt'],bool:[],number:[],json:[]},
 DomainState:{key:'current',headers:['id','kind','entityId','body'],bool:[],number:[],json:['body']},
 ActivityLog:{key:'activity',headers:['id','actorId','action','entityId','detail','createdAt','requestId','requestHash','result','changes'],bool:[],number:[],json:['result','changes']}
} as const;
export type TabName=keyof typeof SCHEMAS;
export type Tables=Record<string,unknown[][]>;
export interface SheetMeta {sheetId:number;rowCount:number;}
export type SheetRequest=Record<string,unknown>;
const tabs=Object.keys(SCHEMAS) as TabName[];
const includes=(a:readonly string[],v:string)=>a.includes(v);
export function encodeCell(value:unknown):{userEnteredValue:{stringValue:string}|{boolValue:boolean}|{numberValue:number}}{
 if(typeof value==='boolean')return {userEnteredValue:{boolValue:value}};
 if(typeof value==='number'&&Number.isFinite(value))return {userEnteredValue:{numberValue:value}};
 return {userEnteredValue:{stringValue:value==null?'':String(value)}};
}
export function encodeState(state:State):Tables {
 return Object.fromEntries(tabs.filter(tab=>tab!=='DomainState'||state.current!==undefined).map(tab=>{
  const schema=SCHEMAS[tab];const records=(state[schema.key]??[]) as unknown as Record<string,unknown>[];
  const rows=records.map(row=>schema.headers.map(h=>includes(schema.json,h)?JSON.stringify(row[h]):row[h]??''));
  return [tab,[[...schema.headers],...rows]];
 }));
}
export function decodeState(tables:Tables):State{
 const result={} as Record<string,unknown>;
 for(const tab of tabs){
  const schema=SCHEMAS[tab],rows=tables[tab];
  if(tab==='DomainState'&&!rows)continue;
  if(!Array.isArray(rows))fail('SHEET_SCHEMA',`หัวตาราง ${tab} ไม่ตรงกับโครงสร้างที่กำหนด`,503);
  const legacyTaskHeaders=tab==='Tasks'?schema.headers.filter(h=>h!=='plannedStartDate'):[];
  const legacyHeaders=tab==='Tasks'?[legacyTaskHeaders,legacyTaskHeaders.filter(h=>h!=='estimatedHours'),legacyTaskHeaders.filter(h=>h!=='workType'&&h!=='estimatedHours')]:tab==='TeamMembers'?[schema.headers.filter(h=>h!=='defaultWeeklyCapacityHours')]:[];
  const headers=JSON.stringify(rows[0])===JSON.stringify(schema.headers)?schema.headers:legacyHeaders.find(candidate=>JSON.stringify(rows[0])===JSON.stringify(candidate))??fail('SHEET_SCHEMA',`หัวตาราง ${tab} ไม่ตรงกับโครงสร้างที่กำหนด`,503);
  if(rows.length>20001)fail('SHEET_CAPACITY',`${tab} เกินขอบเขต 20,000 รายการของรุ่นนี้`,503);
  const ids=new Set<string>();
  result[schema.key]=rows.slice(1).map(row=>{
   if(!row?.length||!row[0])fail('SHEET_SCHEMA',`พบแถวว่างระหว่างข้อมูลใน ${tab}`,503);
   const out:Record<string,unknown>={};
   headers.forEach((h,i)=>{
    const raw=row[i]??'';
    if(h==='defaultWeeklyCapacityHours'){if(raw==='')out[h]=null;else if(typeof raw!=='number'||!Number.isFinite(raw)||raw<0)fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็นจำนวนไม่ติดลบ`,503);else out[h]=raw;}
    else if(h==='estimatedHours'){if(raw==='')out[h]=null;else if(typeof raw!=='number'||!Number.isFinite(raw)||raw<=0)fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็นจำนวนบวก`,503);else out[h]=raw;}
    else if(includes(schema.bool,h)){if(raw!==true&&raw!==false)fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็น boolean`,503);out[h]=raw;}
    else if(includes(schema.number,h)){if(typeof raw!=='number'||!Number.isSafeInteger(raw)||raw<1)fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็นจำนวนเต็มบวก`,503);out[h]=raw;}
    else if(includes(schema.json,h)){try{out[h]=JSON.parse(String(raw));if(!out[h]||typeof out[h]!=='object')throw Error('invalid');}catch{fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็น JSON object`,503);}}
    else{if(typeof raw!=='string')fail('SHEET_SCHEMA',`${tab}.${h} ต้องเป็นข้อความ`,503);out[h]=raw;}
   });
   if(typeof out.id!=='string'||!out.id||ids.has(out.id))fail('SHEET_SCHEMA',`รหัสซ้ำหรือไม่ถูกต้องใน ${tab}`,503);ids.add(out.id);return out;
  });
 }
 const s=upgradeLegacyState(result);
 const members=new Set(s.members.map(m=>m.id)),tasks=new Set(s.tasks.map(t=>t.id)),projects=new Set(s.projects.map(p=>p.id));
 const emails=new Set<string>(),subjects=new Set<string>();
 for(const m of s.members){
  if(!['PM','MEMBER'].includes(m.role)||!m.name||!m.email||emails.has(m.email.toLowerCase())||(m.googleSub&&subjects.has(m.googleSub)))fail('SHEET_SCHEMA','ข้อมูลสมาชิกไม่ถูกต้องหรือซ้ำ',503);
  emails.add(m.email.toLowerCase());if(m.googleSub)subjects.add(m.googleSub);
 }
 const workstreams=new Set(getWorkstreams(s).map(w=>w.id));
 for(const t of s.tasks)if(!members.has(t.ownerId)||!members.has(t.createdBy)||(t.projectId&&!projects.has(t.projectId))||!STATUSES.includes(t.status)||!workstreams.has(t.workstream)||!PRIORITIES.includes(t.priority))fail('SHEET_SCHEMA','งานอ้างอิงข้อมูลที่ไม่มีหรือสถานะไม่ถูกต้อง',503);
 for(const p of s.projects)if(!members.has(p.ownerId))fail('SHEET_SCHEMA','ผู้รับผิดชอบโปรเจกต์ไม่ถูกต้อง',503);
 for(const l of s.links)if(!tasks.has(l.sourceId)||!tasks.has(l.targetId)||l.sourceId===l.targetId)fail('SHEET_SCHEMA','ข้อมูลการเชื่อมโยงไม่ถูกต้อง',503);
 for(const u of s.updates)if(!tasks.has(u.taskId)||!members.has(u.authorId)||!['PROGRESS','BLOCKER','FOLLOW_UP','REVIEW'].includes(u.kind))fail('SHEET_SCHEMA','ข้อมูลบันทึกงานไม่ถูกต้อง',503);
 taskParents(s);validateState(s);return s;
}
/** No appendRows: fixed coordinates make replaying a batch deterministic. No hard deletes. */
export function planWrites(before:State,after:State,metadata:Record<string,SheetMeta>):SheetRequest[]{
 const previous=encodeState(before),next=encodeState(after),requests:SheetRequest[]=[];
 for(const tab of tabs){
  const a=previous[tab]??[[...SCHEMAS[tab].headers]],b=next[tab]??[[...SCHEMAS[tab].headers]],meta=metadata[tab];if(tab==='DomainState'&&!meta){if(before.current||after.current)fail('MIGRATION_REQUIRED','Materialized state sheet is missing.',503);continue;}if(!meta)fail('SHEET_SCHEMA',`ไม่พบแท็บ ${tab}`,503);
  const rotating=tab==='ActivityLog'&&!!before.current&&!!after.current&&a.length>1001&&b.length===1001;
  if(b.length<a.length&&!rotating)fail('SHEET_SCHEMA','ไม่รองรับการลบแถวถาวร',503);
  if(b.length>20001)fail('SHEET_CAPACITY','เกินขอบเขต 20,000 รายการต่อแท็บ',503);
  if(b.length>meta.rowCount)requests.push({appendDimension:{sheetId:meta.sheetId,dimension:'ROWS',length:Math.max(100,b.length-meta.rowCount)}});
  if(rotating)requests.push({updateCells:{range:{sheetId:meta.sheetId,startRowIndex:b.length,endRowIndex:a.length,startColumnIndex:0,endColumnIndex:SCHEMAS[tab].headers.length},fields:'userEnteredValue'}});
  for(let i=1;i<b.length;i++){
   if(!rotating&&i<a.length&&a[i][0]!==b[i][0])fail('SHEET_SCHEMA','ลำดับรหัสเปลี่ยนระหว่างการบันทึก',503);
   if(JSON.stringify(a[i])===JSON.stringify(b[i]))continue;
   requests.push({updateCells:{range:{sheetId:meta.sheetId,startRowIndex:i,endRowIndex:i+1,startColumnIndex:0,endColumnIndex:SCHEMAS[tab].headers.length},rows:[{values:b[i].map(encodeCell)}],fields:'userEnteredValue'}});
  }
 }
 return requests;
}
export interface SheetsTransport {readTables():Promise<Tables>;metadata():Promise<Record<string,SheetMeta>>;batchWrite(requests:SheetRequest[]):Promise<void>;}
export class SheetsStore implements StateStore {
 private transport:SheetsTransport;private blocked:State|null=null;
 constructor(transport:SheetsTransport){this.transport=transport;}
 async load():Promise<State>{const state=decodeState(await this.transport.readTables());if(this.blocked&&stateFingerprint(state)===stateFingerprint(this.blocked))this.blocked=null;return state;}
 async save(before:State,after:State):Promise<void>{
  if(this.blocked)fail('WRITE_UNCERTAIN','ผลการบันทึกก่อนหน้ายังไม่แน่นอน ต้องตรวจสอบผลคำขอเดิมก่อนเขียนต่อ',503);
  let requests:SheetRequest[];
  try{
   validateState(after);
   if(JSON.stringify(before.fte)!==JSON.stringify(after.fte))fail('MIGRATION_REQUIRED','FTE data is PostgreSQL-only and cannot be written to the retired Sheets format.',503);
   requests=planWrites(before,after,await this.transport.metadata());
  }catch(error){if(error instanceof DomainError)throw new SheetsError(error.code,error.message,'not_committed');throw error;}
  if(!requests.length)return;
  try{await this.transport.batchWrite(requests);}catch(error){
   if(rejectedWrite(error))throw error;
   this.blocked=structuredClone(after);
   fail('WRITE_UNCERTAIN','ยังยืนยันผลการบันทึกไม่ได้ ให้ตรวจสอบคำขอเดิม ห้ามสร้างรหัสคำขอใหม่',503);
  }
 }
}
export class GoogleSheetsTransport implements SheetsTransport {
 private spreadsheetId:string;private getToken:()=>Promise<string>;
 private domainStatePresent=false;private checkedAt=0;
 constructor(spreadsheetId:string,getToken:()=>Promise<string>){
  if(!/^[A-Za-z0-9_-]{5,200}$/.test(spreadsheetId))fail('CONFIG','SPREADSHEET_ID ไม่ถูกต้อง',503);
  this.spreadsheetId=spreadsheetId;this.getToken=getToken;
 }
 async request(path:string,method='GET',body?:unknown):Promise<Record<string,unknown>>{
  let token:string;try{token=await this.getToken();}catch{throw new SheetsError('GOOGLE_AUTH','ตรวจสอบสิทธิ์ service account ไม่สำเร็จ','not_committed');}
  for(let attempt=0;attempt<3;attempt++){
   let response:Response;
   try{response=await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${this.spreadsheetId}${path}`,{method,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(method==='GET'?20_000:195_000)});}
   catch{throw new SheetsError('GOOGLE_UNAVAILABLE','ติดต่อ Google Sheets ไม่สำเร็จ',method==='GET'?'not_committed':'unknown');}
   if(response.ok){try{return await response.json() as Record<string,unknown>;}catch{throw new SheetsError('GOOGLE_RESPONSE','ผลตอบกลับ Google Sheets ไม่สมบูรณ์',method==='GET'?'not_committed':'unknown');}}
   if(method==='GET'&&[429,500,502,503,504].includes(response.status)&&attempt<2){await new Promise(r=>setTimeout(r,500*2**attempt));continue;}
   const rejected=[400,401,403,404,413,429].includes(response.status);
   throw new SheetsError(response.status===429?'GOOGLE_QUOTA':response.status===401||response.status===403?'GOOGLE_ACCESS':rejected?'GOOGLE_REJECTED':'GOOGLE_UNAVAILABLE','Google Sheets ปฏิเสธคำขอ ตรวจสอบสิทธิ์หรือโควตา',method==='GET'||rejected?'not_committed':'unknown');
  }
  throw new DomainError('GOOGLE_UNAVAILABLE','ติดต่อ Google Sheets ไม่สำเร็จ',503);
 }
 async metadata():Promise<Record<string,SheetMeta>>{
  const data=await this.request('?fields=sheets(properties(sheetId,title,gridProperties(rowCount)))');
  return Object.fromEntries(((data.sheets??[]) as {properties:{title:string;sheetId:number;gridProperties:{rowCount:number}}}[]).map(({properties:p})=>[p.title,{sheetId:p.sheetId,rowCount:p.gridProperties.rowCount}]));
 }
 async readTables():Promise<Tables>{
  const params=new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE',dateTimeRenderOption:'FORMATTED_STRING'});
  // One overflow row detects capacity violations; avoid scanning entire columns.
  if(!this.domainStatePresent&&Date.now()-this.checkedAt>5000){this.domainStatePresent=!!(await this.metadata()).DomainState;this.checkedAt=Date.now();}
  const readTabs=tabs.filter(tab=>tab!=='DomainState'||this.domainStatePresent);
  readTabs.forEach(tab=>params.append('ranges',`'${tab}'!A1:${String.fromCharCode(64+SCHEMAS[tab].headers.length)}20002`));
  const data=await this.request(`/values:batchGet?${params}`);
  const ranges=data.valueRanges as {values?:unknown[][]}[];
  if(!Array.isArray(ranges)||ranges.length!==readTabs.length)fail('SHEET_SCHEMA','อ่านโครงสร้าง spreadsheet ไม่ครบ',503);
  return Object.fromEntries(readTabs.map((tab,i)=>[tab,ranges[i].values??[]]));
 }
 async batchWrite(requests:SheetRequest[]):Promise<void>{
  const body={requests};if(Buffer.byteLength(JSON.stringify(body),'utf8')>1_900_000)throw new SheetsError('SHEET_CAPACITY','คำขอมีขนาดใหญ่เกินไป','not_committed');
  await this.request(':batchUpdate','POST',body);
  this.checkedAt=0;
 }
}
export async function serviceAccountTokenProvider(email:string,key:string):Promise<()=>Promise<string>>{
 const {JWT}=await import('google-auth-library');
 const client=new JWT({email,key:key.replace(/\\n/g,'\n'),scopes:['https://www.googleapis.com/auth/spreadsheets']});
 return async()=>{const result=await client.getAccessToken();if(!result.token)fail('GOOGLE_AUTH','ไม่ได้รับ token จาก Google',503);return result.token;};
}

