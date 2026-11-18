import test from 'node:test';import assert from 'node:assert/strict';
import {GoogleSheetsTransport} from '../server/sheets.ts';
import {SheetsError} from '../server/upstream-error.ts';
test('Google auth failure never dispatches a write',async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('unexpected');});
 const transport=new GoogleSheetsTransport('test-sheet',async()=>{throw Error('token');});
 await assert.rejects(transport.batchWrite([]),e=>e instanceof SheetsError&&e.outcome==='not_committed'&&e.code==='GOOGLE_AUTH');assert.equal(calls,0);
});
for(const status of [400,401,403,404,413,429,500,503])test(`Google POST ${status} is classified and never automatically retried`,async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('{}',{status});});
 const transport=new GoogleSheetsTransport('test-sheet',async()=>'test-token');
 await assert.rejects(transport.batchWrite([]),e=>e instanceof SheetsError&&e.outcome===(status<500?'not_committed':'unknown'));assert.equal(calls,1);
});
test('network loss and malformed successful write response remain ambiguous',async t=>{
 const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('network');});
 const transport=new GoogleSheetsTransport('test-sheet',async()=>'test-token');
 await assert.rejects(transport.batchWrite([]),e=>e instanceof SheetsError&&e.outcome==='unknown');
 mock.mock.mockImplementation(async()=>new Response('not-json',{status:200}));
 await assert.rejects(transport.batchWrite([]),e=>e instanceof SheetsError&&e.outcome==='unknown');
});
test('Sheets reads use one batch and bounded exact-width ranges including overflow detection',async t=>{
 let address='';t.mock.method(globalThis,'fetch',async(input:string)=>{address=input;return Response.json({valueRanges:Array.from({length:6},()=>({values:[]}))});});
 await new GoogleSheetsTransport('test-sheet',async()=>'test-token').readTables();
 const ranges=new URL(address).searchParams.getAll('ranges');assert.equal(ranges.length,6);
 assert.ok(ranges.includes("'Tasks'!A1:Q20002"));assert.ok(ranges.includes("'TeamMembers'!A1:I20002"));
});
