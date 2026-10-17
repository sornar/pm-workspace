import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PM_TABLES,tableRows,stateFromTables} from '../server/pm-tables.ts';
import {writePmState} from '../server/postgres-state.ts';
import {createReadiness,type ProbeClient} from '../server/readiness.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {fixture,NOW} from './fixtures.ts';
import type {OutcomeLink} from '../src/domain/outcomes.ts';

const link:OutcomeLink={id:'out-one',kpiId:101,targetKind:'task',targetId:'task1',version:1,createdBy:'alice',createdAt:NOW,updatedAt:NOW};

test('typed outcome mapping round-trips safe numeric IDs and timestamps',()=>{
 const def=PM_TABLES.find(item=>item.table==='outcome_links');assert.ok(def);
 const state=materializeCurrent(fixture());state.outcomeLinks=[link];
 const rows=tableRows(state,def);
 assert.equal(rows[0].kpiId,101);
 const restored=stateFromTables({outcome_links:rows});
 assert.deepEqual(restored.outcomeLinks,[link]);
});

test('outcome unlink deletes only the scoped relationship while permanent task deletion stays forbidden',async()=>{
 const before=materializeCurrent(fixture());before.outcomeLinks=[link];
 const after=structuredClone(before);after.outcomeLinks=[];
 const calls:Array<{sql:string;params:unknown[]}>=[];
 const client={query:async(sql:string,params:unknown[]=[])=>{calls.push({sql,params});return {rows:[],rowCount:0};}};
 await writePmState(client as never,'scope-a',before,after);
 const deletion=calls.find(call=>/^delete from pm_workspace.pm_outcome_links/.test(call.sql));
 assert.ok(deletion,'explicit unlink must persist');
 assert.match(deletion.sql,/scope=\$1/);
 assert.deepEqual(deletion.params,['scope-a',['out-one']]);
 const bad=structuredClone(before);bad.tasks.pop();
 await assert.rejects(()=>writePmState(client as never,'scope-a',before,bad),/Permanent record deletion/);
});

test('readiness requires the new outcome table without loading data',async()=>{
 const logs:Record<string,unknown>[]=[],queries:string[]=[];
 const factory=():ProbeClient=>({connect:async()=>{},end:async()=>{},query:async(sql:string)=>{
  queries.push(sql);
  if(sql.includes('pm_outcome_links'))throw Object.assign(Error('missing'),{code:'42P01'});
  return {rows:sql.includes('pm_storage')||sql.includes('pg_trigger')?[{ready:1}]:sql.includes("id='writes'")?[{body:{readOnly:false}}]:[]};
 }});
 const check=createReadiness({mode:'google',controlUrl:'pm',kpiUrl:'kpi',workspaceScopeId:'scope-a'},factory);
 assert.equal(await check('outcomes-probe',entry=>logs.push(entry)),false);
 assert.ok(queries.some(query=>query.includes('pm_outcome_links')&&query.includes('limit 0')));
 assert.ok(logs.some(entry=>entry.errorCode==='MIGRATION_REQUIRED'));
});

test('outcome migration is additive, uniquely scoped and private with explicit unlink privilege',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260920090000_outcome_links.sql',import.meta.url),'utf8');
 assert.match(sql,/create table pm_workspace\.pm_outcome_links/i);
 assert.match(sql,/unique\s*\(scope,\s*"kpiId",\s*"targetKind",\s*"targetId"\)/i);
 assert.match(sql,/enable row level security/i);
 assert.match(sql,/revoke all .* from public,anon,authenticated/i);
 assert.match(sql,/grant select,insert,update,delete .* to pm_workspace_writer/i);
 assert.doesNotMatch(sql,/references public\.kpis|drop table|truncate/i);
});
