import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canonicalEnvelopeJSON,envelopeDigest} from '../src/lib/bound-envelope-digest.ts';

test('full envelope digest uses stable sorted-key JSON and UTF-8 SHA-256',async()=>{
 const input={requestId:'req-001',command:{type:'SAVE',note:'ทดสอบ',version:1,rows:[{z:1,a:'x'},null]}};
 const expected='{"envelope":{"command":{"note":"ทดสอบ","rows":[{"a":"x","z":1},null],"type":"SAVE","version":1},"requestId":"req-001"},"service":"period","version":1}';
 assert.equal(canonicalEnvelopeJSON('period',input),expected);
 assert.equal(await envelopeDigest('period',input),createHash('sha256').update(expected,'utf8').digest('hex'));
 assert.equal(await envelopeDigest('period',{command:{rows:[{a:'x',z:1},null],version:1,type:'SAVE',note:'ทดสอบ'},requestId:'req-001'}),await envelopeDigest('period',input));
});

test('binding separates service, request identity and the complete preview token',async()=>{
 const base={requestId:'request-a',command:{type:'CONFIRM',previewToken:'token-one',selected:['2026-10-19']}};
 const first=await envelopeDigest('bau',base);
 assert.notEqual(first,await envelopeDigest('period',base));
 assert.notEqual(first,await envelopeDigest('bau',{...base,requestId:'request-b'}));
 assert.notEqual(first,await envelopeDigest('bau',{...base,command:{...base.command,previewToken:'token-two'}}));
 assert.match(first,/^[a-f0-9]{64}$/);
});

test('digest rejects malformed or nonserializable envelopes',async()=>{
 for(const value of [null,undefined,3,[],{value:1n}]){
  assert.throws(()=>canonicalEnvelopeJSON('period',value));
  await assert.rejects(envelopeDigest('period',value));
 }
});
