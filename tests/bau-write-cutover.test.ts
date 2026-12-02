import assert from 'node:assert/strict';
import test from 'node:test';
import type {Pool} from 'pg';
import {PostgresBauStore} from '../server/bau-postgres.ts';
import type {KpiWriteIntent,WriteCutover} from '../server/write-cutover.ts';
import {DomainError} from '../src/domain/validation.ts';

const scope='synthetic-bau';
const intent:KpiWriteIntent={lane:'bau',actorId:'actor',requestId:'bau-fixture-01',digest:'a'.repeat(64)};

function fixture(lostAck?:'commit'|'rollback'){
 const events:string[]=[],rejected:KpiWriteIntent[]=[];
 const writer={
  query:async(sql:string,params?:unknown[])=>{
   if(sql==='begin'||sql==='commit'||sql==='rollback'){
    events.push(sql);
    if(sql===lostAck)throw new Error('Simulated acknowledgement loss');
    return {command:sql.toUpperCase(),rows:[]};
   }
   if(sql.startsWith('select pm_cutover.claim')){
    assert.deepEqual(params,[scope,intent.lane,intent.actorId,intent.requestId,intent.digest]);
    events.push('claim');
   }
   if(sql.startsWith('insert into pm_workspace.bau_receipts')){
    assert.deepEqual(params?.slice(0,3),[scope,intent.actorId,intent.requestId]);
    assert.equal(JSON.parse(String(params?.[3])).hash,intent.digest);
    events.push('native receipt');
   }
   if(sql.startsWith('select 1 from pm_workspace.pm_storage'))return {rows:[{}],rowCount:1};
   if(sql.startsWith('select jsonb_build_object'))return {rows:[{tables:{}}]};
   if(sql.startsWith('select body from pm_workspace.kpi_documents'))return {rows:[{body:{readOnly:false}}],rowCount:1};
   return {rows:[],rowCount:0};
  },
  release:(discard:boolean)=>events.push(discard?'discard':'release'),
 };
 const control:WriteCutover={
  reserve:async()=>{throw new Error('The writer transaction must not reserve admissions.');},
  missingOutcomeHeld:async()=>true,
  reject:async value=>{events.push('reject');rejected.push(value);},
 };
 return {store:new PostgresBauStore({connect:async()=>writer} as unknown as Pool,scope,control),events,rejected};
}

test('BAU writer acknowledges rollback before recording a definite domain rejection',async()=>{
 const {store,events,rejected}=fixture();
 const validation=new DomainError('CONFLICT','Synthetic stale schedule',409);
 await assert.rejects(store.transact(async(_draft,claimWrite)=>{
  await claimWrite!();throw validation;
 },intent),error=>error===validation);
 assert.deepEqual(events,['begin','claim','rollback','release','reject']);
 assert.deepEqual(rejected,[intent]);
});

test('BAU writer holds when rollback acknowledgement is lost and keeps admission unresolved',async()=>{
 const {store,events,rejected}=fixture('rollback');
 await assert.rejects(store.transact(async(_draft,claimWrite)=>{
  await claimWrite!();throw new DomainError('CONFLICT','Synthetic stale schedule',409);
 },intent),{code:'WRITE_CUTOVER_HELD'});
 assert.deepEqual(events,['begin','claim','rollback','discard']);
 assert.deepEqual(rejected,[]);
});

test('BAU writer inserts the native receipt on its claimed connection and holds on lost COMMIT acknowledgement',async()=>{
 const {store,events,rejected}=fixture('commit');
 await assert.rejects(store.transact(async(draft,claimWrite)=>{
  await claimWrite!();
  draft.ledger.receipts[JSON.stringify([intent.actorId,intent.requestId])]={
   hash:intent.digest,action:'SAVE',scheduleId:'fixture-schedule',result:{version:1},
  };
 },intent),{code:'WRITE_CUTOVER_HELD'});
 assert.deepEqual(events,['begin','claim','native receipt','commit','rollback','release']);
 assert.deepEqual(rejected,[]);
});
