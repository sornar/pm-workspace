import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {GoogleSheetsTransport,serviceAccountTokenProvider,decodeState,encodeState,encodeCell,SCHEMAS,type SheetRequest} from '../server/sheets.ts';
import {SupabaseControl} from '../server/supabase-control.ts';
import {stateFingerprint} from '../server/control-store.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {publicData} from '../src/domain/engine.ts';
import {rejectedWrite} from '../server/upstream-error.ts';

async function main(){
 const sheet=process.env.GOOGLE_SPREADSHEET_ID!;
 const transport=new GoogleSheetsTransport(sheet,await serviceAccountTokenProvider(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL!,process.env.GOOGLE_PRIVATE_KEY!));
 const control=new SupabaseControl(process.env.SUPABASE_DB_URL!,sheet);
 await control.exclusive(async session=>{
  const before=decodeState(await transport.readTables()),pending=await session.pending();
  if(pending){if(stateFingerprint(before)!==pending.expectedFingerprint)throw Error('Unresolved previous write; migration stopped');await session.complete(pending);}
  const after=materializeCurrent(before);validateState(after);
  const withoutCapacity=(state:typeof before)=>{const {capacity:_,...data}=publicData(state,true);return data;};
  if(JSON.stringify(withoutCapacity(before))!==JSON.stringify(withoutCapacity(after)))throw Error('Materialized state differs from historical projections');
  await mkdir('.data/migrations',{recursive:true});
  const backup='.data/migrations/'+new Date().toISOString().replace(/[:.]/g,'-')+'-before.json';
  await writeFile(backup,JSON.stringify(before),{mode:0o600});
  if(process.argv.includes('--check')){console.log(JSON.stringify({status:'validated',currentRows:after.current!.length,auditRows:before.activity.length,backup,fingerprint:stateFingerprint(before)}));return;}
  for(let i=0;i<before.activity.length;i+=100)await session.archive!(before.activity.slice(i,i+100));
  if(before.current){console.log('Current state already materialized; audit backfill verified. Backup: '+backup);return;}
  const metadata=await transport.metadata();if(metadata.DomainState)throw Error('Unexpected DomainState tab; manual review required');
  const id=Math.max(...Object.values(metadata).map(m=>m.sheetId))+1,rows=encodeState(after).DomainState;
  const requests:SheetRequest[]=[{addSheet:{properties:{sheetId:id,title:'DomainState',gridProperties:{rowCount:Math.max(1000,rows.length),columnCount:4,frozenRowCount:1}}}},{updateCells:{range:{sheetId:id,startRowIndex:0,endRowIndex:rows.length,startColumnIndex:0,endColumnIndex:SCHEMAS.DomainState.headers.length},rows:rows.map(row=>({values:row.map(encodeCell)})),fields:'userEnteredValue'}}];
  const write={id:randomUUID(),expectedFingerprint:stateFingerprint(after),events:[]};
  await session.prepare(write);await session.assertOwned();
  try{await transport.batchWrite(requests);}catch(error){if(rejectedWrite(error))await session.reject(write.id);throw error;}
  const verified=decodeState(await transport.readTables());
  if(stateFingerprint(verified)!==write.expectedFingerprint)throw Error('Migration verification failed; pending barrier retained');
  await session.complete(write);
  console.log(JSON.stringify({status:'materialized',currentRows:after.current!.length,auditRows:before.activity.length,backup}));
 });
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Migration failed');process.exitCode=1;});
