import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {PostgresKpiStore} from '../server/kpi-store.ts';

test('KP1 runtime adapter reuses the existing KPI pool and transaction lock',async()=>{
 let connections=0,releases=0;const statements:string[]=[];
 const pool={on:()=>{},connect:async()=>{
  connections++;return Object.assign(new EventEmitter(),{query:async(sql:string)=>{statements.push(sql);return {rows:[],rowCount:0,command:sql.split(' ')[0].toUpperCase()};},release:()=>{releases++;}});
 }} as unknown as Pool;
 const legacy=new PostgresKpiStore('postgresql://unused:unused@fixture.supabase.co/postgres','test-scope',pool);
 const periods=legacy.periodStore();
 assert.equal(periods.scope,'test-scope');
 assert.equal(await periods.transaction('test-scope',async()=>42),42);
 assert.equal(connections,1);assert.equal(releases,1);
 assert.ok(statements.some(sql=>sql.includes("hashtextextended('pm_workspace:kpi',0)")));
 assert.equal(statements.at(-1),'commit');
});
