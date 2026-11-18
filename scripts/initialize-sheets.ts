import {randomUUID} from 'node:crypto';import {GoogleSheetsTransport,SCHEMAS,encodeCell,decodeState,serviceAccountTokenProvider} from '../server/sheets.ts';import type {TabName,Tables,SheetRequest} from '../server/sheets.ts';
import {fail} from '../src/domain/validation.ts';
import {SupabaseControl} from '../server/supabase-control.ts';
import {rejectedWrite} from '../server/upstream-error.ts';
import {stateFingerprint} from '../server/control-store.ts';
async function initialize(){
 const id=process.env.GOOGLE_SPREADSHEET_ID??'',email=process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL??'',key=process.env.GOOGLE_PRIVATE_KEY??'';
 if(!id||!email||!key)fail('CONFIG','ต้องกำหนด GOOGLE_SPREADSHEET_ID, GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY');
 const control=new SupabaseControl(process.env.SUPABASE_DB_URL??'',id);
 return control.exclusive(async session=>{
 if(await session.pending())fail('WRITE_UNCERTAIN','มีคำขอค้างอยู่ ต้องตรวจสอบก่อนเปลี่ยนโครงสร้าง spreadsheet',503);
 const client=new GoogleSheetsTransport(id,await serviceAccountTokenProvider(email,key));const meta=await client.metadata();
 const target:Tables={},requests:SheetRequest[]=[];const tabs=Object.keys(SCHEMAS).filter(tab=>tab!=='DomainState'||!!meta.DomainState) as TabName[];let nextId=Math.max(0,...Object.values(meta).map(m=>m.sheetId))+1;
 // Inspect every existing table before issuing any write. Never replace non-matching data.
 for(const tab of tabs){
  const schema=SCHEMAS[tab];if(meta[tab]){
   const response=await client.request(`/values/${encodeURIComponent(`'${tab}'!A:Z`)}?valueRenderOption=UNFORMATTED_VALUE`);
   const rows=(response.values??[]) as unknown[][];
   if(rows.length&&JSON.stringify(rows[0])!==JSON.stringify(schema.headers))fail('SHEET_SCHEMA',`แท็บ ${tab} มีข้อมูลหรือหัวตารางที่ไม่ตรงกัน ยกเลิกโดยไม่แก้ไข spreadsheet`);
   target[tab]=rows.length?rows:[[...schema.headers]];
   if(!rows.length)requests.push({updateCells:{range:{sheetId:meta[tab].sheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:schema.headers.length},rows:[{values:schema.headers.map(encodeCell)}],fields:'userEnteredValue'}});
  }else{
   const sheetId=nextId++;meta[tab]={sheetId,rowCount:1000};target[tab]=[[...schema.headers]];
   requests.push({addSheet:{properties:{sheetId,title:tab,gridProperties:{rowCount:1000,columnCount:26,frozenRowCount:1}}}});
   requests.push({updateCells:{range:{sheetId,startRowIndex:0,endRowIndex:1,startColumnIndex:0,endColumnIndex:schema.headers.length},rows:[{values:schema.headers.map(encodeCell)}],fields:'userEnteredValue'}});
  }
 }
 if(target.TeamMembers.length===1){
  const pmEmail=(process.env.BOOTSTRAP_PM_EMAIL??'').trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pmEmail))fail('CONFIG','ต้องกำหนด BOOTSTRAP_PM_EMAIL สำหรับ PM คนแรก');
  const row=[`usr_${randomUUID()}`,process.env.BOOTSTRAP_PM_NAME?.trim()||'Project Manager',pmEmail,'','PM',true,1,new Date().toISOString()];
  target.TeamMembers.push(row);requests.push({updateCells:{range:{sheetId:meta.TeamMembers.sheetId,startRowIndex:1,endRowIndex:2,startColumnIndex:0,endColumnIndex:row.length},rows:[{values:row.map(encodeCell)}],fields:'userEnteredValue'}});
 }
 const state=decodeState(target);if(!state.members.some(m=>m.role==='PM'&&m.active))fail('SHEET_SCHEMA','ต้องมี PM ที่เปิดใช้งานอย่างน้อยหนึ่งคน');
 if(requests.length){const pending={id:randomUUID(),expectedFingerprint:stateFingerprint(state),events:[]};await session.prepare(pending);await session.assertOwned();
  try{await client.batchWrite(requests);}catch(error){if(rejectedWrite(error))await session.reject(pending.id);throw error;}
  await session.complete(pending);
 }
 console.log(requests.length?'สร้างโครงสร้างที่ขาดและ PM เริ่มต้นเรียบร้อย ไม่ได้เติมข้อมูลสาธิต':'โครงสร้างมีอยู่แล้วและถูกต้อง ไม่มีการแก้ไขข้อมูล');
 });
}
initialize().catch(error=>{console.error(error instanceof Error?error.message:'ตั้งค่า spreadsheet ไม่สำเร็จ');process.exitCode=1;});
