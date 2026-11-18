import test from 'node:test';
import assert from 'node:assert/strict';
import {writePmState} from '../server/postgres-state.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {fixture} from './fixtures.ts';

test('linear deletion guard preserves immutable row IDs and writes only changed records',async()=>{
 const before=materializeCurrent(fixture());const after=structuredClone(before);after.tasks[0].title='Changed';
 const calls:unknown[][]=[];const client={query:async(...args:unknown[])=>{calls.push(args);return {rows:[],rowCount:0};}};
 await writePmState(client as never,'test',before,after);
 assert.equal(calls.length,1);assert.match(String(calls[0][0]),/pm_tasks/);
 const parameters=calls[0][1] as string[];assert.equal(JSON.parse(parameters[1]).length,1);
 const removed=structuredClone(before);removed.tasks.pop();
 await assert.rejects(()=>writePmState(client as never,'test',before,removed),/Permanent record deletion/);
});
