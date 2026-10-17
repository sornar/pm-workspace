import assert from 'node:assert/strict';
import {Client} from 'pg';
import {randomUUID} from 'node:crypto';
import {writeFile,mkdir} from 'node:fs/promises';
import {PostgresStateStore,writePmState} from '../server/postgres-state.ts';
import {supabaseTls} from '../server/supabase-tls.ts';
import {fixture,envelope} from '../tests/fixtures.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {Repository} from '../server/store.ts';
import {stateFingerprint} from '../server/control-store.ts';
import type {Envelope,State} from '../src/domain/model.ts';
import {emptyFteState} from '../src/domain/fte-model.ts';
const scope='pm-migration-test-'+randomUUID(),url=process.env.SUPABASE_DB_URL!;
await mkdir('.data',{recursive:true});await writeFile('.data/pm-migration-test-scope.txt',scope);
const client=new Client({connectionString:url,ssl:supabaseTls()});await client.connect();
const first=new PostgresStateStore(url,scope),second=new PostgresStateStore(url,scope),repo=new Repository(first),other=new Repository(second);
const seed=materializeCurrent(fixture()),empty:State={members:[],projects:[],tasks:[],links:[],updates:[],activity:[],current:[],fte:emptyFteState()};
const execute=(r:Repository,e:Envelope)=>r.transact(async state=>{const receipt=await r.receipt('alice',e.requestId);if(receipt){assert.equal(receipt.requestHash,commandHash(e.command));return {state,result:receipt.result};}return applyCommand(state,'alice',e);});
try{
 await assert.rejects(first.load(),/MIGRATION_REQUIRED/);
 await client.query('begin');await writePmState(client,scope,empty,seed);await client.query('insert into pm_workspace.pm_storage(scope,source_fingerprint) values($1,$2)',[scope,stateFingerprint(seed)]);await client.query('commit');
 assert.equal(stateFingerprint(await first.load()),stateFingerprint(seed));
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),wait=new Promise<void>(r=>release=r);
 const command=envelope({type:'UPDATE_TASK',id:'task1',version:1,patch:{title:'Committed once'}});
 const save=repo.transact(async state=>{entered();await wait;return applyCommand(state,'alice',command);});await started;
 await assert.rejects(execute(other,command),/WRITER_BUSY/);release();const result=await save;
 // Simulate a lost HTTP response: a fresh store retries the same request.
 assert.deepEqual(await execute(other,command),result);assert.equal((await first.load()).tasks[0].version,2);
 const before=await first.load();
 await assert.rejects(first.withWriter(async()=>{const state=await first.load(),change=applyCommand(state,'alice',envelope({type:'UPDATE_TASK',id:'task1',version:2,patch:{title:'Must roll back'}}));await first.save(state,change.state);throw Error('injected after audit');}),/injected/);
 assert.equal(stateFingerprint(await first.load()),stateFingerprint(before));
 await client.query('begin');await assert.rejects(client.query('insert into pm_workspace.pending_writes(scope,id,expected_fingerprint,events) values($1,$2,$3,$4)',[scope,randomUUID(),'0'.repeat(64),'[]']),/Sheets writes retired/);await client.query('rollback');
 await client.query('begin');await assert.rejects(client.query('update pm_workspace.pm_tasks set "ownerId"=$1 where scope=$2',['missing',scope]).then(()=>client.query('set constraints all immediate')),/foreign key/);await client.query('rollback');
 await assert.rejects(client.query('update pm_workspace.activity_events set detail=$1 where scope=$2',['tampered',scope]),/permission denied/);
 const counts=await client.query('select (select count(*) from pm_workspace.activity_events where scope=$1) as audit,(select count(*) from pm_workspace.request_receipts where scope=$1) as receipts',[scope]);assert.equal(Number(counts.rows[0].audit),1);assert.equal(Number(counts.rows[0].receipts),1);
 console.log(JSON.stringify({status:'passed',scope,checks:['typed roundtrip','missing migration fails closed','two-instance writer exclusion','lost-response retry exactly once','atomic domain/audit/receipt rollback','legacy Sheets writer blocked','foreign key enforcement','immutable audit']}));
}finally{await first.close();await second.close();await client.end();}
