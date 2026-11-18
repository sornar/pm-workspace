import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore,type KpiRow} from '../server/kpi-store.ts';

const row={id:1,name:'Synthetic',owner:'Owner',team:'Team',team_id:'T',workstream_id:'W',target:1,actual:0} as KpiRow;
class Client extends EventEmitter {
 payload:Record<string,unknown>[]=[];
 statements:string[]=[];
 async query(sql:string,params:unknown[]=[]){
  this.statements.push(sql);
  if(sql.startsWith('select team_id,team_name,is_active'))return {command:'SELECT',rows:[{team_id:'T',team_name:'Team',is_active:true}]};
  if(sql.startsWith('select id,"teamId"'))return {command:'SELECT',rows:[{id:'W',team_id:'T',is_active:true}]};
  if(sql.startsWith('insert into public.kpis')){this.payload=JSON.parse(String(params[0])) as Record<string,unknown>[];return {command:'INSERT',rows:[row]};}
  return {command:sql.split(/\s+/)[0].toUpperCase(),rows:[]};
 }
 release(){}
}
class FakePool extends EventEmitter {client=new Client();async connect(){return this.client;}async end(){}}
function fixture(){const pool=new FakePool();return {pool,store:new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','synthetic',pool as unknown as Pool)};}

test('top-level serialization hooks cannot replace the classification sent to SQL',async()=>{
 const {pool,store}=fixture();let calls=0;
 const input={...row,toJSON(){calls++;return {...row,team_id:'OTHER'};}} as KpiRow;
 await store.transaction(tx=>tx.put([input]));
 assert.equal(calls,0);assert.equal(pool.client.payload[0]?.team_id,'T');assert.equal(pool.client.payload[0]?.workstream_id,'W');assert.equal(pool.client.payload[0]?.workstream_scope,'synthetic');
});

test('an empty workstream ID is a recoverable local validation failure',async()=>{
 const {pool,store}=fixture();let code:unknown;
 await store.transaction(async tx=>{
  await tx.put([{...row,workstream_id:''}]).catch(error=>{code=(error as {code?:unknown}).code;});
  await tx.writeReceipt('rejected',{code:'VALIDATION'});
 });
 assert.equal(code,'VALIDATION');assert.equal(pool.client.statements.some(sql=>sql.startsWith('insert into public.kpis')),false);
 assert.ok(pool.client.statements.includes('rollback to savepoint kpi_put'));assert.ok(pool.client.statements.includes('commit'));
});

test('classification and SQL use the same captured accessor values',async()=>{
 const {pool,store}=fixture();let teams=0,workstreams=0;
 const input={...row};
 Object.defineProperty(input,'team_id',{enumerable:true,get(){teams++;return teams===1?'T':'OTHER';}});
 Object.defineProperty(input,'workstream_id',{enumerable:true,get(){workstreams++;return workstreams===1?'W':null;}});
 await store.transaction(tx=>tx.put([input]));
 assert.equal(teams,1);assert.equal(workstreams,1);assert.equal(pool.client.payload[0]?.team_id,'T');assert.equal(pool.client.payload[0]?.workstream_id,'W');assert.equal(pool.client.payload[0]?.workstream_scope,'synthetic');
});
