import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from './support/kpi-postgres-error-ledger-model.ts';
import type { Frame, Request } from './support/kpi-postgres-error-ledger-model.ts';

function ack(ledger: Ledger, frame: Frame, kind: 'rollback-to-put' | 'release-put' | 'rollback-to-command' | 'release-command'): Request {
  const request = ledger.control(frame, kind);
  ledger.acknowledge(frame, request, { kind, frame, request });
  return request;
}

function provisional(ledger: Ledger, put: Frame, error: unknown) {
  return ledger.fail(put, ledger.dispatch(put), error, 'confirmed_constraint');
}

for (const child of [false, true]) {
  test(`ignored ${child ? 'command' : 'root'} failure blocks commit`, () => {
    const signals: unknown[] = [];
    const ledger = new Ledger(error => signals.push(error));
    const frame = child ? ledger.open(ledger.root, 'command') : ledger.root;
    const error = new Error('audit failed');
    ledger.fail(frame, ledger.dispatch(frame), error, 'permanent');
    assert.equal(signals[0], error);
    assert.ok(ledger.diagnostics.includes(error));
    assert.throws(() => ledger.dispatch(frame));
    assert.throws(() => ledger.close(frame));
    assert.equal(ledger.canCommit(), false);
  });
}

test('clean root closes and permits the synthetic commit decision', () => {
  const ledger = new Ledger();
  ledger.succeed(ledger.root, ledger.dispatch(ledger.root));
  assert.equal(ledger.canCommit(), false);
  ledger.close(ledger.root);
  assert.equal(ledger.canCommit(), true);
});

test('nested command and put recover only with exact propagation and ordered acknowledgements', () => {
  const ledger = new Ledger();
  const command = ledger.open(ledger.root, 'command');
  const put = ledger.open(command, 'put');
  const error = new Error('adapter-recognized constraint');
  const failure = provisional(ledger, put, error);
  ledger.propagate(put, failure.id, error);
  ack(ledger, put, 'rollback-to-put');
  ack(ledger, put, 'release-put');
  assert.equal(ledger.failures[0].error, error);
  ledger.succeed(command, ledger.dispatch(command));
  ledger.close(command);
  ledger.succeed(ledger.root, ledger.dispatch(ledger.root));
  ledger.close(ledger.root);
  assert.equal(ledger.canCommit(), true);
});

test('caught business error without SQL failure remains recoverable', () => {
  const ledger = new Ledger();
  const command = ledger.open(ledger.root, 'command');
  const error = new Error('business rejection');
  ledger.succeed(command, ledger.dispatch(command));
  assert.equal(ledger.close(command, error)?.error, error);
  assert.equal(ledger.canCommit(), false);
  ack(ledger, command, 'rollback-to-command');
  ack(ledger, command, 'release-command');
  ledger.succeed(ledger.root, ledger.dispatch(ledger.root));
  ledger.close(ledger.root);
  assert.equal(ledger.canCommit(), true);
});

test('a root business error cannot be turned into a commit', () => {
  const ledger = new Ledger();ledger.close(ledger.root, new Error('root work failed'));
  assert.equal(ledger.canCommit(), false);
});

test('a child business error cannot commit without acknowledged cleanup', () => {
  for (const kind of ['command','put'] as const) {
    const ledger = new Ledger(), child = ledger.open(ledger.root, kind);
    try { ledger.close(child, new Error('child work failed'));ledger.close(ledger.root); } catch { /* cleanup is required */ }
    assert.equal(ledger.canCommit(), false);
  }
});

test('a command business error can recover only after rollback and release', () => {
  const ledger = new Ledger(), command = ledger.open(ledger.root, 'command'), error = new Error('business rejection');
  assert.equal(ledger.close(command, error)?.error, error);
  const rollback = ledger.control(command, 'rollback-to-command' as 'rollback-to-put');
  ledger.acknowledge(command, rollback, {kind:'rollback-to-command',frame:command,request:rollback});
  const release = ledger.control(command, 'release-command' as 'release-put');
  ledger.acknowledge(command, release, {kind:'release-command',frame:command,request:release});
  ledger.succeed(ledger.root, ledger.dispatch(ledger.root));ledger.close(ledger.root);
  assert.equal(ledger.canCommit(), true);
});

test('a child cannot open while a parent request remains outstanding', () => {
  const ledger = new Ledger(), request = ledger.dispatch(ledger.root);
  try {
    const command = ledger.open(ledger.root, 'command');
    ledger.succeed(ledger.root, request);ledger.close(command);ledger.close(ledger.root);
  } catch { /* cross-boundary overlap must fail closed */ }
  assert.equal(ledger.canCommit(), false);
});

test('outstanding parent work blocks child opening and retains failure ownership', () => {
  const ledger = new Ledger();
  const rootRequest = ledger.dispatch(ledger.root);
  assert.throws(() => ledger.open(ledger.root, 'command'));
  const error = new Error('root failure');
  const failure = ledger.fail(ledger.root, rootRequest, error, 'confirmed_constraint');
  assert.equal(failure.frame, ledger.root);
  assert.equal(failure.request, rootRequest);
  assert.equal(failure.error, error);
  assert.throws(() => ledger.close(ledger.root));
  assert.equal(ledger.canCommit(), false);
});

test('a sibling savepoint cannot remain usable after rollback to an earlier savepoint', () => {
  const ledger = new Ledger(), first = ledger.open(ledger.root, 'put');
  try {
    const sibling = ledger.open(ledger.root, 'put'), error = new Error('constraint');
    const failure = provisional(ledger, first, error);ledger.propagate(first, failure.id, error);
    ack(ledger, first, 'rollback-to-put');ack(ledger, first, 'release-put');
    ledger.succeed(sibling, ledger.dispatch(sibling));ledger.close(sibling);ledger.close(ledger.root);
  } catch { /* sibling overlap must fail closed */ }
  assert.equal(ledger.canCommit(), false);
});

test('a parent cannot dispatch an application query while its child frame is open', () => {
  const ledger = new Ledger(), command = ledger.open(ledger.root, 'command');
  try { ledger.succeed(ledger.root, ledger.dispatch(ledger.root));ledger.close(command);ledger.close(ledger.root); }
  catch { /* parent work cannot overlap its child */ }
  assert.equal(ledger.canCommit(), false);
});

test('serial sibling frames remain usable after the earlier frame is closed', () => {
  const ledger = new Ledger(), first = ledger.open(ledger.root, 'put');ledger.close(first);
  const second = ledger.open(ledger.root, 'put');ledger.close(second);ledger.close(ledger.root);
  assert.equal(ledger.canCommit(), true);
});

test('an invalid runtime frame kind cannot be ignored before committing', () => {
  for (const kind of ['bogus','root',undefined,Symbol('synthetic')]) {
    const ledger = new Ledger();
    try { const frame = ledger.open(ledger.root, kind as 'put');ledger.close(frame); } catch { /* reject malformed kind */ }
    try { ledger.close(ledger.root); } catch { /* invalid transitions must poison */ }
    assert.equal(ledger.canCommit(), false);
  }
});

test('a provisional failure blocks application work and successful closure', () => {
  for (const action of ['dispatch', 'close'] as const) {
    const ledger = new Ledger();
    const put = ledger.open(ledger.root, 'put');
    provisional(ledger, put, new Error('constraint'));
    assert.throws(() => action === 'dispatch' ? ledger.dispatch(ledger.root) : ledger.close(put));
    assert.equal(ledger.canCommit(), false);
  }
});

test('swallowed, wrong identity, wrong frame, and duplicate propagation fail closed', () => {
  for (const mode of ['swallowed', 'identity', 'frame', 'duplicate'] as const) {
    const ledger = new Ledger();
    const put = ledger.open(ledger.root, 'put');
    const error = new Error('constraint');
    const failure = provisional(ledger, put, error);
    if (mode === 'swallowed') assert.throws(() => ledger.close(put));
    if (mode === 'identity') assert.throws(() => ledger.propagate(put, failure.id, new Error('constraint')));
    if (mode === 'frame') assert.throws(() => ledger.propagate(ledger.root, failure.id, error));
    if (mode === 'duplicate') {
      ledger.propagate(put, failure.id, error);
      assert.throws(() => ledger.propagate(put, failure.id, error));
    }
    assert.equal(ledger.canCommit(), false);
  }
});

test('a returned failure record cannot be changed to validate a different error', () => {
  const ledger = new Ledger();
  const put = ledger.open(ledger.root, 'put');
  const original = new Error('original constraint');
  const forged = new Error('different error');
  const failure = provisional(ledger, put, original);
  try { Object.assign(failure, {error: forged}); } catch { /* frozen records may reject mutation */ }
  try {
    ledger.propagate(put, failure.id, forged);
    ack(ledger, put, 'rollback-to-put');
    ack(ledger, put, 'release-put');
    ledger.close(ledger.root);
  } catch { /* rejection and permanent poisoning are acceptable */ }
  assert.equal(ledger.canCommit(), false);
});

test('an invalid runtime control kind cannot clear a constraint', () => {
  const ledger = new Ledger(), put = ledger.open(ledger.root, 'put'), error = new Error('constraint');
  const failure = provisional(ledger, put, error);
  ledger.propagate(put, failure.id, error);ack(ledger, put, 'rollback-to-put');
  try {
    const request = ledger.control(put, 'bogus' as 'release-put');
    ledger.acknowledge(put, request, {kind:'bogus',frame:put,request});
    ledger.close(ledger.root);
  } catch { /* invalid transitions must fail closed */ }
  assert.equal(ledger.canCommit(), false);
});

test('a throwing acknowledgement getter cannot be retried into a commit', () => {
  const ledger = new Ledger(), put = ledger.open(ledger.root, 'put'), error = new Error('constraint');
  const failure = provisional(ledger, put, error);ledger.propagate(put, failure.id, error);
  const first = ledger.control(put, 'rollback-to-put');
  try { ledger.acknowledge(put, first, {get kind(){throw Error('synthetic getter');},frame:put,request:first}); } catch { /* expected */ }
  try { ack(ledger, put, 'rollback-to-put');ack(ledger, put, 'release-put');ledger.close(ledger.root); } catch { /* fail closed */ }
  assert.equal(ledger.canCommit(), false);
});

test('a reentrant release getter cannot clear the same failure twice', () => {
  const ledger = new Ledger(), put = ledger.open(ledger.root, 'put'), error = new Error('constraint');
  const failure = provisional(ledger, put, error);ledger.propagate(put, failure.id, error);ack(ledger, put, 'rollback-to-put');
  const first = ledger.control(put, 'release-put');
  try {
    ledger.acknowledge(put, first, {get kind(){ack(ledger, put, 'release-put');return 'release-put';},frame:put,request:first});
    ledger.close(ledger.root);
  } catch { /* fail closed */ }
  assert.equal(ledger.canCommit(), false);
});

test('callers cannot erase original diagnostic evidence through exposed arrays', () => {
  const ledger = new Ledger(), error = new Error('original failure');
  ledger.fail(ledger.root, ledger.dispatch(ledger.root), error, 'permanent');
  try { (ledger.diagnostics as unknown[]).length = 0; } catch { /* a frozen snapshot may reject mutation */ }
  try { (ledger.failures as unknown[]).length = 0; } catch { /* a frozen snapshot may reject mutation */ }
  assert.ok(ledger.diagnostics.includes(error));
  assert.equal(ledger.failures[0]?.error, error);
});

test('a poison callback cannot reenter indefinitely', () => {
  let calls = 0;
  const ledger = new Ledger(() => { calls++;try { ledger.dispatch(ledger.root); } catch { /* already poisoned */ } });
  ledger.fail(ledger.root, ledger.dispatch(ledger.root), new Error('failure'), 'permanent');
  assert.equal(calls, 1);assert.equal(ledger.canCommit(), false);
});

test('rewriting the public root cannot redirect the commit decision', () => {
  const ledger = new Ledger(), command = ledger.open(ledger.root, 'command');
  ledger.close(command);
  try { Object.assign(ledger, {root: command}); } catch { /* a protected root may reject mutation */ }
  try { Object.defineProperty(ledger, 'root', {value:command,configurable:true}); } catch { /* protected instance */ }
  assert.equal(ledger.canCommit(), false);
});

test('a JavaScript caller cannot clear the internal poison flag', () => {
  const ledger = new Ledger();
  ledger.fail(ledger.root, ledger.dispatch(ledger.root), new Error('failure'), 'permanent');
  try { Object.assign(ledger, {poisoned: false}); } catch { /* protected state may reject mutation */ }
  try { ledger.close(ledger.root); } catch { /* expected */ }
  assert.equal(ledger.canCommit(), false);
});

test('an outstanding request cannot be settled through a private helper', () => {
  const ledger = new Ledger(), request = ledger.dispatch(ledger.root);
  const helper = (ledger as unknown as Record<string,unknown>).settle;
  if (typeof helper === 'function') helper.call(ledger, ledger.root, request);
  try { ledger.close(ledger.root); } catch { /* outstanding work must prevent closure */ }
  assert.equal(ledger.canCommit(), false);
});

test('a proxy acknowledgement is rejected without invoking its traps', () => {
  const ledger = new Ledger(), put = ledger.open(ledger.root, 'put'), error = new Error('constraint');
  const failure = provisional(ledger, put, error);ledger.propagate(put, failure.id, error);
  const request = ledger.control(put, 'rollback-to-put');let calls = 0;
  const value = new Proxy({kind:'rollback-to-put',frame:put,request},{ownKeys(target){calls++;return Reflect.ownKeys(target);}});
  assert.throws(() => ledger.acknowledge(put, request, value));
  assert.equal(calls, 0);assert.equal(ledger.canCommit(), false);
});

test('release alone, malformed acknowledgement, and duplicate acknowledgement fail closed', () => {
  for (const mode of ['release', 'malformed', 'duplicate'] as const) {
    const ledger = new Ledger();
    const put = ledger.open(ledger.root, 'put');
    const error = new Error('constraint');
    const failure = provisional(ledger, put, error);
    ledger.propagate(put, failure.id, error);
    if (mode === 'release') assert.throws(() => ledger.control(put, 'release-put'));
    if (mode === 'malformed') {
      const request = ledger.control(put, 'rollback-to-put');
      assert.throws(() => ledger.acknowledge(put, request, { kind: 'rollback-to-put', frame: put }));
    }
    if (mode === 'duplicate') {
      const request = ack(ledger, put, 'rollback-to-put');
      assert.throws(() => ledger.acknowledge(put, request, { kind: 'rollback-to-put', frame: put, request }));
    }
    assert.equal(ledger.canCommit(), false);
  }
});

test('missing acknowledgement and outstanding work prevent closure or cleanup', () => {
  {
    const ledger = new Ledger();
    const put = ledger.open(ledger.root, 'put');
    const error = new Error('constraint');
    const failure = provisional(ledger, put, error);
    ledger.propagate(put, failure.id, error);
    ledger.control(put, 'rollback-to-put');
    assert.throws(() => ledger.close(put));
    assert.equal(ledger.canCommit(), false);
  }
  {
    const ledger = new Ledger();
    const put = ledger.open(ledger.root, 'put');
    const outstanding = ledger.dispatch(put);
    const error = new Error('constraint');
    const failure = provisional(ledger, put, error);
    ledger.propagate(put, failure.id, error);
    assert.throws(() => ledger.control(put, 'rollback-to-put'));
    ledger.succeed(put, outstanding);
    assert.equal(ledger.canCommit(), false);
  }
});

test('another failure, including an uncertain timeout, permanently poisons', () => {
  const ledger = new Ledger();
  const put = ledger.open(ledger.root, 'put');
  const first = ledger.dispatch(put);
  const second = ledger.dispatch(put);
  const constraint = new Error('constraint');
  const timeout = new Error('timeout');
  ledger.fail(put, first, constraint, 'confirmed_constraint');
  ledger.fail(put, second, timeout, 'uncertain');
  assert.ok(ledger.diagnostics.includes(constraint));
  assert.ok(ledger.diagnostics.includes(timeout));
  assert.throws(() => ledger.control(put, 'rollback-to-put'));
  assert.equal(ledger.canCommit(), false);
});

test('cleanup failure preserves both original values', () => {
  const ledger = new Ledger();
  const put = ledger.open(ledger.root, 'put');
  const original = new Error('constraint');
  const cleanup = new Error('rollback timeout');
  const failure = provisional(ledger, put, original);
  ledger.propagate(put, failure.id, original);
  ledger.fail(put, ledger.control(put, 'rollback-to-put'), cleanup, 'uncertain');
  assert.ok(ledger.diagnostics.includes(original));
  assert.ok(ledger.diagnostics.includes(cleanup));
  assert.equal(ledger.canCommit(), false);
});

test('cross-frame settlement, duplicate settlement, and expired frames are rejected', () => {
  {
    const ledger = new Ledger();
    const command = ledger.open(ledger.root, 'command');
    const request = ledger.dispatch(command);
    assert.throws(() => ledger.succeed(ledger.root, request));
    assert.equal(ledger.canCommit(), false);
  }
  {
    const ledger = new Ledger();
    const request = ledger.dispatch(ledger.root);
    ledger.succeed(ledger.root, request);
    assert.throws(() => ledger.succeed(ledger.root, request));
    assert.equal(ledger.canCommit(), false);
  }
  {
    const ledger = new Ledger();
    const command = ledger.open(ledger.root, 'command');
    ledger.close(command);
    assert.throws(() => ledger.dispatch(command));
    assert.equal(ledger.canCommit(), false);
  }
});

test('invalid failure settlement retains the supplied error without accepting the transition', () => {
  for (const mode of ['wrong-frame','already-settled'] as const) {
    const ledger = new Ledger(), request = ledger.dispatch(ledger.root), original = new Error('SQL failure');
    if (mode === 'already-settled') ledger.succeed(ledger.root, request);
    const frame = mode === 'wrong-frame' ? Symbol('invalid frame') : ledger.root;
    assert.throws(() => ledger.fail(frame, request, original, 'permanent'));
    assert.ok(ledger.diagnostics.includes(original));
    assert.equal(ledger.canCommit(), false);
  }
});

test('business errors require same-frame cleanup and preserve identity', () => {
  for (const kind of ['command', 'put'] as const) {
    for (const error of [undefined, null, NaN, new Error('business')]) {
      const ledger = new Ledger(), frame = ledger.open(ledger.root, kind);
      ledger.succeed(frame, ledger.dispatch(frame));
      assert.ok(Object.is(ledger.close(frame, error)?.error, error));
      assert.equal(ledger.canCommit(), false);
      ack(ledger, frame, kind === 'command' ? 'rollback-to-command' : 'rollback-to-put');
      assert.equal(ledger.canCommit(), false);
      ack(ledger, frame, kind === 'command' ? 'release-command' : 'release-put');
      assert.throws(() => ledger.dispatch(frame));
      assert.equal(ledger.canCommit(), false); // the invalid dispatch poisons
    }
    const ledger = new Ledger(), frame = ledger.open(ledger.root, kind);
    ledger.close(frame, 'business');
    ack(ledger, frame, kind === 'command' ? 'rollback-to-command' : 'rollback-to-put');
    ack(ledger, frame, kind === 'command' ? 'release-command' : 'release-put');
    ledger.succeed(ledger.root, ledger.dispatch(ledger.root));
    ledger.close(ledger.root);
    assert.equal(ledger.canCommit(), true);
  }
});

test('root business errors permanently block commit, including explicit undefined', () => {
  for (const error of [undefined, null, new Error('root business')]) {
    const ledger = new Ledger();
    assert.ok(Object.is(ledger.close(ledger.root, error)?.error, error));
    assert.equal(ledger.canCommit(), false);
  }
});

test('business cleanup rejects blocked work and incorrect controls', () => {
  for (const kind of ['command', 'put'] as const) {
    for (const action of ['dispatch', 'open', 'close', 'wrong-kind', 'wrong-frame', 'release-first', 'invalid', 'missing'] as const) {
      const ledger = new Ledger(), frame = ledger.open(ledger.root, kind);
      ledger.close(frame, 'business');
      const rollback = kind === 'command' ? 'rollback-to-command' : 'rollback-to-put';
      const release = kind === 'command' ? 'release-command' : 'release-put';
      if (action === 'dispatch') assert.throws(() => ledger.dispatch(ledger.root));
      if (action === 'open') assert.throws(() => ledger.open(ledger.root, 'put'));
      if (action === 'close') assert.throws(() => ledger.close(frame));
      if (action === 'wrong-kind') assert.throws(() => ledger.control(frame, kind === 'command' ? 'rollback-to-put' : 'rollback-to-command'));
      if (action === 'wrong-frame') assert.throws(() => ledger.control(ledger.root, rollback));
      if (action === 'release-first') assert.throws(() => ledger.control(frame, release));
      if (action === 'invalid') assert.throws(() => ledger.control(frame, 'bogus' as typeof rollback));
      if (action === 'missing') {
        ledger.control(frame, rollback);
        assert.throws(() => ledger.control(frame, rollback));
      }
      assert.equal(ledger.canCommit(), false);
      assert.throws(() => ledger.close(ledger.root));
    }
  }
});

test('failed business cleanup retains both the work and cleanup error identities', () => {
  const ledger = new Ledger(), command = ledger.open(ledger.root, 'command');
  const business = new Error('business failure'), cleanup = new Error('cleanup failure');
  ledger.close(command, business);
  ledger.fail(command, ledger.control(command, 'rollback-to-command'), cleanup, 'uncertain');
  assert.ok(ledger.diagnostics.includes(business));
  assert.ok(ledger.diagnostics.includes(cleanup));
  assert.equal(ledger.canCommit(), false);
});

test('a later business error remains diagnostic when a SQL failure already poisoned the ledger', () => {
  const ledger = new Ledger(), command = ledger.open(ledger.root, 'command');
  const sql = new Error('SQL failure'), business = new Error('later business failure');
  ledger.fail(command, ledger.dispatch(command), sql, 'permanent');
  assert.throws(() => ledger.close(command, business));
  assert.ok(ledger.diagnostics.includes(sql));
  assert.ok(ledger.diagnostics.includes(business));
  assert.equal(ledger.canCommit(), false);
});

test('business acknowledgement identity, order and uniqueness are enforced', () => {
  for (const kind of ['command', 'put'] as const) {
    for (const mode of ['kind', 'frame', 'request', 'extra', 'accessor', 'duplicate', 'rollback-twice', 'missing-release'] as const) {
      const ledger = new Ledger(), frame = ledger.open(ledger.root, kind);
      ledger.close(frame, 'business');
      const rollback = kind === 'command' ? 'rollback-to-command' : 'rollback-to-put';
      const release = kind === 'command' ? 'release-command' : 'release-put';
      const request = ledger.control(frame, rollback);
      if (mode === 'kind') assert.throws(() => ledger.acknowledge(frame, request, { kind: release, frame, request }));
      if (mode === 'frame') assert.throws(() => ledger.acknowledge(frame, request, { kind: rollback, frame: ledger.root, request }));
      if (mode === 'request') assert.throws(() => ledger.acknowledge(frame, request, { kind: rollback, frame, request: Symbol() }));
      if (mode === 'extra') assert.throws(() => ledger.acknowledge(frame, request, { kind: rollback, frame, request, extra: true }));
      if (mode === 'accessor') assert.throws(() => ledger.acknowledge(frame, request, { get kind() { throw Error('getter'); }, frame, request }));
      if (mode === 'duplicate' || mode === 'rollback-twice' || mode === 'missing-release') {
        ledger.acknowledge(frame, request, { kind: rollback, frame, request });
        if (mode === 'duplicate') assert.throws(() => ledger.acknowledge(frame, request, { kind: rollback, frame, request }));
        if (mode === 'rollback-twice') assert.throws(() => ledger.control(frame, rollback));
        if (mode === 'missing-release') {
          ledger.control(frame, release);
          assert.throws(() => ledger.close(ledger.root));
        }
      }
      assert.equal(ledger.canCommit(), false);
      assert.throws(() => ledger.close(ledger.root));
    }
  }
});

test('outstanding work and unresolved SQL failure prevent business cleanup', () => {
  for (const kind of ['command', 'put'] as const) {
    const ledger = new Ledger(), frame = ledger.open(ledger.root, kind);
    ledger.dispatch(frame);
    assert.throws(() => ledger.close(frame, 'business'));
    assert.equal(ledger.canCommit(), false);
  }
  const ledger = new Ledger(), put = ledger.open(ledger.root, 'put');
  provisional(ledger, put, new Error('constraint'));
  assert.throws(() => ledger.close(put, 'business'));
  assert.equal(ledger.canCommit(), false);
});

test('opening a child with outstanding work poisons even after settlement', () => {
  for (const parentKind of ['root', 'command'] as const) {
    const ledger = new Ledger();
    const parent = parentKind === 'root' ? ledger.root : ledger.open(ledger.root, 'command');
    const request = ledger.dispatch(parent);
    assert.throws(() => ledger.open(parent, 'put'));
    ledger.succeed(parent, request);
    assert.throws(() => ledger.close(parent));
    assert.equal(ledger.canCommit(), false);
  }
});

test('an acknowledgement is an input, not independent quiescence or classifier evidence', () => {
  const ledger = new Ledger();
  const put = ledger.open(ledger.root, 'put');
  const error = { code: 'synthetic' };
  const failure = provisional(ledger, put, error);
  ledger.propagate(put, failure.id, error);
  ack(ledger, put, 'rollback-to-put');
  ack(ledger, put, 'release-put');
  assert.equal(ledger.failures[0].classification, 'confirmed_constraint');
  assert.equal(ledger.failures[0].error, error);
  // The model trusts supplied inputs; it cannot establish server completion.
});
