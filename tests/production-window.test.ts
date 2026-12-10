import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import type {Permit} from '../server/production-host.ts';
import {assertActiveWindow, observeWindow, readWindow, sendWindowChange, windowRetryOf, windowTarget, type WindowRecord} from '../server/production-window.ts';

const primary = {candidate:'1'.repeat(40), deployment:'dpl_New'};
const fallback = {candidate:'2'.repeat(40), deployment:'dpl_Rollback'};
const initial = {candidate:'3'.repeat(40), deployment:'dpl_Old'};
const open: WindowRecord = {releaseId:'aa11bb22', project:'prj_Test', pair:{primary:primary.candidate, fallback:fallback.candidate},
  leaseReference:'pm-window', initial, target:initial, action:'open', status:'REQUESTED', requestedAt:new Date().toISOString()};
const plan = {releaseId:open.releaseId, provider:{project:open.project}, pair:open.pair,
  lease:{reference:open.leaseReference}, predecessor:initial, staged:{primary,fallback}, operation:'stage-fallback'} as Permit;
const expiry = () => new Date(Date.now() + 60_000).toISOString();

test('lost provider responses reconcile from the exact setting and preserve the terminal archive', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'smartkpi-window-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  let sent = 0;
  const actual = await sendWindowChange(dir, open, expiry(), enabled => {
    assert.equal(readWindow(dir)?.status, 'REQUESTED');
    assert.equal(enabled, false);
    sent++;
    throw new Error('response lost');
  }, async () => false);
  assert.equal(actual.status, 'OPEN');
  assertActiveWindow(dir, plan);
  assert.throws(() => assertActiveWindow(dir, {...plan,releaseId:'bb22cc33'}));
  const restore: WindowRecord = {...open, target:primary, action:'restore'};
  const pending = await sendWindowChange(dir,restore,expiry(), enabled => {
    sent++;
    assert.equal(enabled, true);
  }, async () => false);
  assert.equal(pending.status, 'REQUEST_NOT_APPLIED');
  assert.throws(() => assertActiveWindow(dir,plan));
  const closed = observeWindow(dir,readWindow(dir)!,true);
  assert.equal(closed.status, 'RESTORED');
  const archived = readFileSync(join(dir, 'production-assignment-window-aa11bb22.json'), 'utf8');
  assert.deepEqual(observeWindow(dir,readWindow(dir)!,true), closed);
  assert.equal(readFileSync(join(dir, 'production-assignment-window-aa11bb22.json'), 'utf8'), archived);
  assert.throws(() => observeWindow(dir,readWindow(dir)!,false));
  assert.equal(sent, 2);
});

test('expired leases reject setting writes and restore targets are selected from the signed operation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'smartkpi-window-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  let calls = 0;
  await assert.rejects(sendWindowChange(dir,open,'2000-01-01T00:00:00.000Z',() => { calls++; },async () => false));
  assert.equal(calls,0);
  assert.equal(readWindow(dir),undefined);
  assert.deepEqual(windowTarget('open',plan),initial);
  assert.throws(() => windowTarget('restore',plan));
  assert.deepEqual(windowTarget('restore',{...plan,operation:'promote'}),primary);
  assert.deepEqual(windowTarget('restore',{...plan,operation:'rollback'}),fallback);
});

test('an interrupted planning step leaves the single retry available until the provider intent is persisted', async t => {
  const dir=mkdtempSync(join(tmpdir(),'smartkpi-window-retry-'));
  const journal=join(dir,'production-assignment-window.json');
  t.after(()=>{rmSync(journal,{force:true});rmdirSync(dir);});
  const original = await sendWindowChange(dir,open,expiry(),()=>{},async()=>true);
  assert.equal(original.status,'REQUEST_NOT_APPLIED');
  const planned=windowRetryOf(readWindow(dir)!);
  assert.equal(windowRetryOf(readWindow(dir)!),planned);
  let writes=0;
  const retried=await sendWindowChange(dir,{...open,retryOf:planned},expiry(),()=>{
    assert.equal(readWindow(dir)?.retryOf,planned);
    writes++;
    throw new Error('provider response lost');
  },async()=>true);
  assert.equal(retried.status,'REQUEST_NOT_APPLIED');
  assert.equal(writes,1);
  assert.throws(()=>windowRetryOf(readWindow(dir)!),/RETRY_ALREADY_USED/);
  assert.equal(observeWindow(dir,readWindow(dir)!,false).status,'OPEN');
});
