import assert from 'node:assert/strict';
import {Client} from 'pg';
import {mkdir,writeFile} from 'node:fs/promises';
import {GoogleSheetsTransport,serviceAccountTokenProvider,decodeState} from '../server/sheets.ts';
import {SupabaseControl,validateControlUrl} from '../server/supabase-control.ts';
import {stateFingerprint} from '../server/control-store.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {writePmState,writePmAudit,readPmState} from '../server/postgres-state.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {supabaseTls} from '../server/supabase-tls.ts';
import type {State} from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
const scope=process.env.GOOGLE_SPREADSHEET_ID!,url=process.env.SUPABASE_DB_URL!;
validateControlUrl(url);
const transport=new GoogleSheetsTransport(scope,await serviceAccountTokenProvider(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL!,process.env.GOOGLE_PRIVATE_KEY!));
const client=new Client({connectionString:url,ssl:supabaseTls(),connectionTimeoutMillis:15000,query_timeout:20000});
await client.connect();
try{
 if(process.argv.includes('--check')){
  // A preview never enters writer control, resolves pending work or creates a backup.
  await client.query('begin isolation level repeatable read read only');
  try{
   const existing=await client.query('select source_fingerprint from pm_workspace.pm_storage where scope=$1',[scope]);
   if(existing.rowCount){const state=await readPmState(client,scope);console.log(JSON.stringify({status:'already migrated',checkOnly:true,members:state.members.length,tasks:state.tasks.length}));}
   else{
    const before=decodeState(await transport.readTables());
    const pending=await client.query('select expected_fingerprint from pm_workspace.pending_writes where scope=$1',[scope]);
    if(pending.rows.length>1||pending.rows.some(row=>row.expected_fingerprint!==stateFingerprint(before)))throw Error('Unresolved Sheets request: migration stopped');
    const after=materializeCurrent(before);validateState(after);
    console.log(JSON.stringify({status:'validated',checkOnly:true,pendingRequestPreserved:pending.rows.length===1,counts:Object.fromEntries(Object.entries(after).map(([k,v])=>[k,v.length]))}));
   }
  }finally{await client.query('rollback');}
 }else{
  const control=new SupabaseControl(url,scope);
  await control.exclusive(async session=>{
   const existing=await client.query('select source_fingerprint from pm_workspace.pm_storage where scope=$1',[scope]);
   if(existing.rowCount){const state=await readPmState(client,scope);console.log(JSON.stringify({status:'already migrated',members:state.members.length,tasks:state.tasks.length}));return;}
   const before=decodeState(await transport.readTables()),pending=await session.pending();
   if(pending){if(stateFingerprint(before)!==pending.expectedFingerprint)throw Error('Unresolved Sheets request: migration stopped');await session.complete(pending);}
   const after=materializeCurrent(before);validateState(after);
   await mkdir('.data/migrations',{recursive:true});const backup='.data/migrations/'+new Date().toISOString().replace(/[:.]/g,'-')+'-supabase-source.json';await writeFile(backup,JSON.stringify(before),{mode:0o600});
   await session.assertOwned();await client.query('begin');
   try{
    const empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
    await writePmState(client,scope,empty,after);await writePmAudit(client,scope,after.activity);
    await client.query('insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,$2)',[scope,stateFingerprint(before)]);
    await client.query('set constraints all immediate');
    const verified=await readPmState(client,scope);assert.equal(stateFingerprint(verified),stateFingerprint({...after,activity:after.activity.slice(-100)}),'Imported data differs');
    await session.assertOwned();await client.query('commit');
    console.log(JSON.stringify({status:'migrated',counts:Object.fromEntries(Object.entries(after).map(([k,v])=>[k,v.length])),backup,sourceFingerprint:stateFingerprint(before),sheets:'unchanged; application writes blocked by database cutover guard'}));
   }catch(error){await client.query('rollback').catch(()=>{});throw error;}
  });
 }
}finally{await client.end();}
