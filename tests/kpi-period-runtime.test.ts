import test from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';

test('KP1 runtime adapter reuses the existing KPI pool and transaction lock',async()=>{
 let connections=0,releases=0;const statements:string[]=[];
 const pool={on:()=>{},connect:async()=>{
  connections++;return {query:async(sql:string)=>{statements.push(sql);return {rows:[],rowCount:0};},release:()=>{releases++;}};
 }} as unknown as Pool;
 const legacy=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','test-scope',pool);
 const periods=legacy.periodStore();
 assert.equal(periods.scope,'test-scope');
 assert.equal(await periods.transaction('test-scope',async()=>42),42);
 assert.equal(connections,1);assert.equal(releases,1);
 assert.ok(statements.some(sql=>sql.includes("hashtextextended('pm_workspace:kpi',0)")));
 assert.equal(statements.at(-1),'commit');
});

test('KPI Period store permits only the explicit writable gate in a transaction',async()=>{
 let gateRows:unknown[]=[];
 let releases=0;
 const statements:string[]=[];
 const pool={on:()=>{},connect:async()=>({
  query:async(sql:string)=>{
   statements.push(sql);
   return {rows:sql.includes('kpi_documents')?gateRows:[]};
  },
  release:()=>{releases++;},
 })} as unknown as Pool;
 const legacy=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','test-scope',pool);
 const periods=legacy.periodStore();
 const writeCheck=()=>periods.transaction('test-scope',tx=>tx.assertWritable());
 const closed=[[],...[null,{}, {readOnly:true},{readOnly:null},{readOnly:0},{readOnly:''},{readOnly:'false'}].map(body=>[{body}])];
 for(const rows of closed){
  gateRows=rows;
  await assert.rejects(writeCheck,{code:'READ_ONLY',status:503});
  assert.equal(statements.at(-1),'rollback');
 }
 gateRows=[{body:{readOnly:false}}];
 await writeCheck();
 assert.equal(statements.at(-1),'commit');
 assert.equal(releases,closed.length+1);
});
