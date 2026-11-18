import test from 'node:test';
import assert from 'node:assert/strict';
import {ControlledStore, stateFingerprint, type ControlSession, type PendingWrite, type WriterControl} from '../server/control-store.ts';
import {Repository} from '../server/store.ts';
import {decodeState, encodeState, SCHEMAS, SheetsStore, type SheetMeta, type SheetRequest, type SheetsTransport, type Tables} from '../server/sheets.ts';
import type {State} from '../src/domain/model.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {envelope, fixture, NOW} from './fixtures.ts';

const clone = <T>(value: T): T => structuredClone(value);
// SHA-256 vectors computed independently with Python canonical JSON.
const receiptA = {requestHash:'57fa221c5b8a52202d2fdd7675c9353b3f7fcf65b9bd480a0ca9da3cecb52fcf', result:{id:'task1',version:2}};
const receiptB = {requestHash:'532e0f19f2cfb3a2699266fd373ad7ff427767492eb04412829537f37489e55c', result:{id:'task1',version:3}};
function keys(value: unknown, expected: string[]): asserts value is Record<string, unknown> {
 assert.ok(value && typeof value === 'object' && !Array.isArray(value));
 assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
}
function integer(value: unknown): number {
 assert.ok(typeof value === 'number');
 assert.ok(Number.isSafeInteger(value));
 return value;
}

class FakeControl implements WriterControl {
 current: PendingWrite | null = null;
 completed: PendingWrite[] = [];
 receipts = new Map<string, {requestHash: string; result: {id: string; version: number}}>();
 locked = false;
 private log: string[];
 constructor(log: string[]) {this.log = log;}
 async exclusive<T>(work: (session: ControlSession) => Promise<T>): Promise<T> {
  assert.equal(this.locked, false);
  this.locked = true;
  try {
   return await work({
    receipt: async (actor, request) => clone(this.receipts.get(`${actor}/${request}`) ?? null),
    pending: async () => clone(this.current),
    prepare: async write => {
     assert.equal(this.current, null);
     this.current = clone(write);
     this.log.push('prepare');
    },
    complete: async write => {
     assert.equal(this.current?.id, write.id);
     this.completed.push(clone(write));
     for (const event of write.events) {
      if (event.requestId) {
       this.receipts.set(`${event.actorId}/${event.requestId}`, {requestHash: event.requestHash, result: clone(event.result)});
      }
     }
     this.current = null;
     this.log.push('complete');
    },
    reject: async () => { throw Error('Unexpected rejection'); },
    assertOwned: async () => {}
   });
  } finally { this.locked = false; }
 }
}

class FakeSheets implements SheetsTransport {
 tables: Tables;
 meta: Record<string, SheetMeta>;
 queued: SheetRequest[] | null = null;
 calls = 0;
 applications = 0;
 private log: string[];
 constructor(initial: State, log: string[]) {
  this.log = log;
  this.tables = clone(encodeState(initial));
  // This is a legacy workbook without a DomainState sheet. All present tabs
  // have enough rows, so appendDimension is never an expected request.
  this.meta = Object.fromEntries(Object.keys(this.tables).map((name, sheetId) => [name, {sheetId, rowCount: 20001}]));
 }
 async readTables(): Promise<Tables> { return clone(this.tables); }
 async metadata(): Promise<Record<string, SheetMeta>> { return clone(this.meta); }
 async batchWrite(requests: SheetRequest[]): Promise<void> {
  this.calls++;
  this.log.push(`dispatch:${this.calls}`);
  if (this.calls === 1) {
   assert.equal(this.queued, null);
   // Validate now without applying; the provider has not executed this batch.
   this.applyTo(clone(this.tables), requests);
   this.queued = clone(requests);
   throw Error('synthetic unknown outcome');
  }
  assert.equal(this.calls, 2);
  this.apply(requests);
  this.log.push('apply:2');
 }
 private applyTo(tables: Tables, requests: SheetRequest[]): void {
  assert.ok(requests.length > 0);
  for (const request of requests) {
   keys(request, ['updateCells']);
   const update = request.updateCells;
   keys(update, ['range', 'rows', 'fields']);
   assert.equal(update.fields, 'userEnteredValue');
   const r = update.range;
   keys(r, ['sheetId', 'startRowIndex', 'endRowIndex', 'startColumnIndex', 'endColumnIndex']);
   const sheetId = integer(r.sheetId), startRow = integer(r.startRowIndex), endRow = integer(r.endRowIndex);
   const startColumn = integer(r.startColumnIndex), endColumn = integer(r.endColumnIndex);
   const entry = Object.entries(this.meta).find(([, meta]) => meta.sheetId === sheetId);
   assert.ok(entry);
   const [name, meta] = entry;
   const width = SCHEMAS[name as keyof typeof SCHEMAS].headers.length;
   assert.ok(startRow >= 1 && endRow === startRow + 1 && endRow <= meta.rowCount);
   assert.equal(startColumn, 0);
   assert.equal(endColumn, width);
   assert.ok(Array.isArray(update.rows) && update.rows.length === 1);
   keys(update.rows[0], ['values']);
   const values = update.rows[0].values;
   assert.ok(Array.isArray(values) && values.length === width);
   const row = values.map((cell: unknown) => {
    keys(cell, ['userEnteredValue']);
    const v = cell.userEnteredValue;
    assert.ok(v && typeof v === 'object' && !Array.isArray(v));
    const value = v as Record<string, unknown>;
    const names = Object.keys(value);
    assert.equal(names.length, 1);
    if (names[0] === 'stringValue') { assert.equal(typeof value.stringValue, 'string'); return value.stringValue; }
    if (names[0] === 'boolValue') { assert.equal(typeof value.boolValue, 'boolean'); return value.boolValue; }
    if (names[0] === 'numberValue') { assert.equal(typeof value.numberValue, 'number'); assert.ok(Number.isFinite(value.numberValue)); return value.numberValue; }
    throw Error(`Unsupported cell value: ${names[0]}`);
   });
   assert.ok(startRow <= tables[name].length, 'No synthetic gaps');
   tables[name][startRow] = row;
  }
 }
 private apply(requests: SheetRequest[]): void {
  const next = clone(this.tables);
  this.applyTo(next, requests);
  this.tables = next;
  this.applications++;
 }
 injectCopy(): void {
  assert.ok(this.queued);
  this.apply(clone(this.queued));
  this.log.push('inject-copy');
 }
 releaseOriginal(): void {
  assert.ok(this.queued);
  const original = this.queued;
  this.queued = null;
  this.apply(original);
  this.log.push('release-original');
 }
}

class ObservedSheetsStore extends SheetsStore {
 intended: State | null = null;
 async save(before: State, after: State): Promise<void> {
  if (!this.intended) this.intended = clone(after);
  return super.save(before, after);
 }
}

const command = (title: string, version: number, request: string) => (state: State) =>
 applyCommand(state, 'alice', envelope({type: 'UPDATE_TASK', id: 'task1', version, patch: {title}}, request), NOW);

async function scenario(late: boolean): Promise<void> {
 const log: string[] = [];
 const initial = decodeState(encodeState(fixture()));
 const transport = new FakeSheets(initial, log);
 const control = new FakeControl(log);
 const sheets = new ObservedSheetsStore(transport);
 const controlled = new ControlledStore(sheets, control);
 const repository = new Repository(controlled);

 await assert.rejects(repository.transact(command('Synthetic A', 1, 'late-a')), {code: 'WRITE_UNCERTAIN'});
 assert.equal(transport.calls, 1);
 assert.equal(transport.applications, 0);
 assert.ok(transport.queued);
 assert.ok(control.current);
 assert.equal(control.completed.length, 0);
 assert.equal(control.receipts.size, 0);
 assert.deepEqual(decodeState(await transport.readTables()), initial);
 const pending = clone(control.current!);
 const intended = clone(sheets.intended!);
 assert.ok(intended);
 assert.equal(intended.tasks.find(t => t.id === 'task1')?.title, 'Synthetic A');
 assert.equal(intended.tasks.find(t => t.id === 'task1')?.version, 2);
 assert.equal(pending.expectedFingerprint, stateFingerprint(intended));

 // Without a match, recovery must retain the pending barrier and dispatch nothing.
 await assert.rejects(controlled.withWriter(() => controlled.load()), {code: 'WRITE_UNCERTAIN'});
 assert.deepEqual(control.current, pending);
 assert.equal(transport.calls, 1);
 assert.equal(control.completed.length, 0);
 assert.equal(control.receipts.size, 0);

 if (late) {
  // Strong synthetic precondition, not evidence that such a writer exists:
  // an independent out-of-band actor copies every captured cell update.
  transport.injectCopy();
  assert.ok(transport.queued, 'Original A is still queued');
 } else {
  // Normal-order control: the original A executes before recovery and B.
  transport.releaseOriginal();
  assert.equal(transport.queued, null);
 }
 const observed = decodeState(await transport.readTables());
 // Full order-sensitive equality, not merely fingerprint equality.
 assert.deepEqual(observed, intended);
 assert.equal(stateFingerprint(observed), pending.expectedFingerprint);
 assert.equal(control.completed.length, 0);
 assert.equal(control.receipts.size, 0);

 const recovered = await controlled.withWriter(() => controlled.load());
 assert.deepEqual(recovered, intended);
 assert.equal(control.current, null);
 assert.deepEqual(control.completed, [pending]);
 assert.deepEqual(control.receipts.get('alice/late-a'), receiptA);
 assert.equal(!!transport.queued, late);
 assert.equal(transport.calls, 1);

 const b = await repository.transact(command('Synthetic B', 2, 'late-b'));
 assert.deepEqual(b, {id: 'task1', version: 3});
 assert.equal(control.current, null);
 assert.equal(control.completed.length, 2);
 assert.deepEqual(control.receipts.get('alice/late-b'), receiptB);
 assert.equal(transport.calls, 2);
 const afterB = decodeState(await transport.readTables());
 const bTask = afterB.tasks.find(t => t.id === 'task1')!;
 assert.equal(bTask.title, 'Synthetic B');
 assert.equal(bTask.version, 3);
 assert.deepEqual(afterB.activity.map(({actorId,requestId,requestHash,result}) => ({actorId,requestId,requestHash,result})), [
  {actorId:'alice',requestId:'late-a',...receiptA},
  {actorId:'alice',requestId:'late-b',...receiptB}
 ]);

 if (late) {
  assert.ok(transport.queued);
  transport.releaseOriginal();
  const corrupted = decodeState(await transport.readTables());
  const reverted = corrupted.tasks.find(t => t.id === 'task1')!;
  assert.deepEqual(reverted, intended.tasks.find(t => t.id === 'task1'));
  assert.equal(reverted.title, 'Synthetic A');
  assert.equal(reverted.version, 2);
  assert.notDeepEqual(reverted, bTask);
  assert.deepEqual(corrupted.activity, afterB.activity);
  assert.ok(corrupted.activity.some(event => event.requestId === 'late-b'));
  assert.deepEqual(log, ['prepare', 'dispatch:1', 'inject-copy', 'complete', 'prepare', 'dispatch:2', 'apply:2', 'complete', 'release-original']);
  assert.equal(transport.applications, 3);
 } else {
  assert.deepEqual(decodeState(await transport.readTables()), afterB);
  assert.deepEqual(log, ['prepare', 'dispatch:1', 'release-original', 'complete', 'prepare', 'dispatch:2', 'apply:2', 'complete']);
  assert.equal(transport.applications, 2);
 }
 assert.equal(transport.queued, null);
 assert.equal(transport.calls, 2);
 assert.equal(control.receipts.size, 2);
 assert.deepEqual(control.receipts.get('alice/late-a'), receiptA);
 assert.deepEqual(control.receipts.get('alice/late-b'), receiptB);
}

test('negative control: an exact synthetic match can release a still-queued writer', async () => {
 await scenario(false);
 await scenario(true);
});
