import test from 'node:test';
import assert from 'node:assert/strict';
import { StrictTransition, PATHS, type Path, type Work, type TerminalProof } from './support/strict-fence-transition-model.ts';

const verifier = 'synthetic-independent-proof';
const prior: Work[] = [
  { id: 'old-classic', path: 'classic-legacy', family: 'classic', actor: 'alice', account: 'acct', scope: 'scope', subject: 'sub-alice', commandType: 'save', digest: 'c', digestVersion: 1, authorityEpoch: 4, authorityIncarnation: 'inc-1', admissionGeneration: 0 },
  { id: 'old-period', path: 'period-direct', family: 'period', actor: 'alice', account: 'acct', scope: 'scope', subject: 'sub-alice', commandType: 'publish', digest: 'p', digestVersion: 1, authorityEpoch: 4, authorityIncarnation: 'inc-1', admissionGeneration: 0 },
];
const proof = (work: Work, generation = 1): TerminalProof => ({ ...work, generation, verifier, outcome: 'committed' });
const stop = (model: StrictTransition, generation = 1) => {
  for (const path of PATHS) {
    model.reportStop(path.id, true);
    assert.equal(model.proveStop({ path: path.id, generation, verifier, stopped: true }), true);
  }
};
const denyEveryPath = (model: StrictTransition) => {
  const before = model.snapshot();
  for (const path of PATHS) {
    for (const actor of ['alice', 'bob']) {
      assert.equal(model.admit({ ...prior[0], id: `new-${path.id}-${actor}`, path: path.id, family: path.family, actor, digest: 'new', admissionGeneration: 1 }), false);
    }
  }
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual(model.snapshot().newBindings, []);
};

test('synthetic stop/drain races in both orders retain prior identities and never admit', () => {
  for (const order of ['stop-first', 'drain-first']) {
    const model = new StrictTransition(PATHS, prior);
    // A paused old issuer has not obtained a new binding. A detects locally;
    // the enforcer never observes that detection, while actor B attempts admission.
    denyEveryPath(model);
    assert.equal(model.snapshot().syntheticPrepared, false);
    if (order === 'stop-first') stop(model);
    denyEveryPath(model);
    assert.equal(model.proveTerminal(proof(prior[0])), true);
    assert.equal(model.snapshot().syntheticPrepared, false);
    denyEveryPath(model);
    assert.equal(model.proveTerminal({ ...proof(prior[1]), outcome: 'cancelled' }), true);
    if (order === 'drain-first') stop(model);
    const state = model.snapshot();
    assert.equal(state.syntheticPrepared, true); // Structural only, never reopen.
    assert.equal(state.admissionClosed, true);
    assert.deepEqual(state.prior.map(x => x.work), prior);
    assert.deepEqual(state.prior.map(x => x.state), ['committed', 'cancelled']);
    assert.deepEqual(state.observedFixtureEffects, ['old-classic']);
    denyEveryPath(model);
  }
});

test('complete assumed coverage and separate current stop proofs are mandatory', () => {
  const invalid: Path[][] = [
    PATHS.slice(1),
    [...PATHS.slice(0, -1), PATHS[0]],
    [...PATHS.slice(0, -1), { ...PATHS[0], id: 'unknown' }],
    [...PATHS.slice(0, -1), { ...PATHS[PATHS.length - 1], kind: 'wrong' }],
    [...PATHS.slice(0, -1), { ...PATHS[PATHS.length - 1], id: '' }],
  ];
  for (const list of invalid) {
    const model = new StrictTransition(list, []);
    stop(model);
    assert.equal(model.snapshot().coverageValid, false);
    assert.equal(model.snapshot().syntheticPrepared, false);
    denyEveryPath(model);
  }
  const model = new StrictTransition(PATHS, []);
  for (const path of PATHS) model.reportStop(path.id, true);
  assert.equal(model.snapshot().syntheticPrepared, false); // self-report is not proof
  assert.equal(model.proveStop({ path: PATHS[0].id, generation: 0, verifier, stopped: true }), false);
  assert.equal(model.proveStop({ path: PATHS[0].id, generation: 1, verifier: 'self', stopped: true }), false);
  assert.equal(model.snapshot().syntheticPrepared, false);
  for (const path of PATHS) assert.equal(model.proveStop({ path: path.id, generation: 1, verifier, stopped: true }), true);
  assert.equal(model.snapshot().syntheticPrepared, true);
  assert.equal(model.proveStop({ path: PATHS[0].id, generation: 1, verifier, stopped: false }), false);
  assert.equal(model.snapshot().syntheticPrepared, false);
  denyEveryPath(model);
});

test('unknown work needs exact current terminal evidence; conflicting duplicates quarantine it', () => {
  const model = new StrictTransition(PATHS, prior);
  stop(model);
  assert.equal(model.markUnknown(prior[0].id), true);
  const good = proof(prior[0]);
  const bad: TerminalProof[] = [
    { ...good, id: '' }, { ...good, id: 'missing' }, { ...good, path: 'classic-app' },
    { ...good, family: 'period' }, { ...good, actor: 'bob' }, { ...good, digest: 'forged' },
    { ...good, account: 'other-account' }, { ...good, scope: 'other-scope' }, { ...good, subject: 'other-subject' },
    { ...good, commandType: 'delete' }, { ...good, digestVersion: 2 }, { ...good, authorityEpoch: 5 },
    { ...good, authorityIncarnation: 'inc-2' },
    { ...good, admissionGeneration: 1 }, { ...good, generation: 0 }, { ...good, verifier: 'self' },
  ];
  for (const evidence of bad) {
    assert.equal(model.proveTerminal(evidence), false);
    assert.equal(model.snapshot().prior[0].state, 'unknown');
    assert.deepEqual(model.snapshot().observedFixtureEffects, []);
    assert.equal(model.snapshot().syntheticPrepared, false);
  }
  assert.equal(model.proveTerminal(good), true);
  assert.equal(model.proveTerminal(good), false);
  assert.deepEqual(model.snapshot().observedFixtureEffects, ['old-classic']);
  assert.equal(model.proveTerminal(proof(prior[1])), true);
  assert.equal(model.snapshot().syntheticPrepared, true);
  assert.equal(model.proveTerminal({ ...good, outcome: 'cancelled' }), false);
  assert.equal(model.snapshot().prior[0].state, 'unknown');
  assert.equal(model.snapshot().prior[0].conflict, true);
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.deepEqual(model.snapshot().observedFixtureEffects, ['old-classic', 'old-period']);
  denyEveryPath(model);
});

test('restart and restore discard current stop evidence and retain unresolved original IDs', () => {
  for (const initiallySettled of [false, true]) {
    const model = new StrictTransition(PATHS, prior);
    stop(model);
    if (initiallySettled) for (const work of prior) assert.equal(model.proveTerminal(proof(work)), true);
    else assert.equal(model.markUnknown(prior[0].id), true);
    model.restartOrRestore();
    const restored = model.snapshot();
    assert.equal(restored.generation, 2);
    assert.equal(restored.syntheticPrepared, false);
    assert.deepEqual(restored.prior.map(x => x.work), prior);
    assert.deepEqual(restored.prior.map(x => x.state), ['unknown', 'unknown']);
    assert.equal(model.proveStop({ path: PATHS[0].id, generation: 1, verifier, stopped: true }), false);
    assert.equal(model.proveTerminal(proof(prior[0], 1)), false);
    denyEveryPath(model);
    stop(model, 2);
    assert.equal(model.snapshot().syntheticPrepared, false);
    for (const work of prior) assert.equal(model.proveTerminal(proof(work, 2)), true);
    assert.equal(model.snapshot().syntheticPrepared, true);
    assert.deepEqual(model.snapshot().observedFixtureEffects, ['old-classic', 'old-period']);
    denyEveryPath(model);
  }
});

test('fixture identity validation and separate synthetic BAU/read behavior', () => {
  assert.throws(() => new StrictTransition(PATHS, [prior[0], prior[0]]), /INVALID_FIXTURE_WORK/);
  assert.throws(() => new StrictTransition(PATHS, [{ ...prior[0], path: 'missing' }]), /INVALID_FIXTURE_WORK/);
  for (const invalid of [
    { ...prior[0], account: '' }, { ...prior[0], scope: '' }, { ...prior[0], subject: '' },
    { ...prior[0], commandType: '' }, { ...prior[0], digestVersion: 0 },
    { ...prior[0], authorityEpoch: -1 }, { ...prior[0], authorityIncarnation: '' },
  ]) assert.throws(() => new StrictTransition(PATHS, [invalid]), /INVALID_FIXTURE_WORK/);
  const model = new StrictTransition(PATHS, []);
  assert.equal(model.writeBau(false), false);
  assert.equal(model.writeBau(true), true);
  assert.equal(model.read(false), null);
  const before = model.snapshot();
  assert.equal(model.read(true)?.bau, 1);
  assert.deepEqual(model.snapshot(), before);
  assert.deepEqual(before.observedFixtureEffects, []);
  denyEveryPath(model);
  // This independent counter does not establish real shared-table isolation.
});

test('discovering an unlisted route invalidates synthetic inventory even after otherwise complete evidence', () => {
  for (const method of ['report', 'proof']) {
    const model = new StrictTransition(PATHS, []);
    stop(model);
    assert.equal(model.snapshot().syntheticPrepared, true);
    if (method === 'report') model.reportStop('unexpected-indirect-route', true);
    else assert.equal(model.proveStop({path:'unexpected-indirect-route',generation:1,verifier,stopped:true}), false);
    assert.equal(model.snapshot().coverageValid, false);
    assert.equal(model.snapshot().syntheticPrepared, false);
    model.restartOrRestore();
    stop(model, 2);
    assert.equal(model.snapshot().syntheticPrepared, false);
    denyEveryPath(model);
  }
});

test('a route that resumes invalidates prior stop evidence until a fresh generation', () => {
  const model = new StrictTransition(PATHS, []);
  stop(model);
  assert.equal(model.snapshot().syntheticPrepared, true);
  model.reportStop(PATHS[0].id, false);
  assert.equal(model.snapshot().syntheticPrepared, false);
  model.reportStop(PATHS[0].id, true);
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.equal(model.proveStop({path:PATHS[0].id,generation:1,verifier,stopped:true}), false);
  model.restartOrRestore();
  stop(model, 2);
  assert.equal(model.snapshot().syntheticPrepared, true);
  denyEveryPath(model);
});

test('synthetic path inventory cannot be mutated through exported references', () => {
  assert.equal(Object.isFrozen(PATHS), true);
  assert.equal(PATHS.every(Object.isFrozen), true);
  assert.equal(Reflect.set(PATHS[0], 'id', 'mutated-path'), false);
  const model = new StrictTransition(PATHS, []);
  stop(model);
  assert.equal(model.snapshot().coverageValid, true);
  denyEveryPath(model);
});

test('synthetic unsafe negative control: app-only gate misses direct admissions', () => {
  const bindings: string[] = [];
  const effects: string[] = [];
  const unsafeAdmit = (path: string, id: string) => {
    if (path.endsWith('-app')) return false;
    bindings.push(id);
    effects.push(id);
    return true;
  };
  for (const family of ['classic', 'period']) {
    assert.equal(unsafeAdmit(`${family}-app`, `${family}-app-new`), false);
    assert.equal(unsafeAdmit(`${family}-direct`, `${family}-direct-new`), true);
  }
  assert.deepEqual(bindings, ['classic-direct-new', 'period-direct-new']);
  assert.deepEqual(effects, bindings);
  assert.throws(() => assert.deepEqual(bindings, []));
  const strict = new StrictTransition(PATHS, []);
  denyEveryPath(strict);
  assert.deepEqual(strict.snapshot().observedFixtureEffects, []);
});

test('each family has a distinct privileged route requiring its own current report and proof', () => {
  const classic = PATHS.filter(p => p.family === 'classic' && p.kind === 'privileged');
  const period = PATHS.filter(p => p.family === 'period' && p.kind === 'privileged');
  assert.equal(classic.length, 1);
  assert.equal(period.length, 1);
  assert.notEqual(classic[0].id, period[0].id);
  for (const target of [classic[0], period[0]]) {
    const model = new StrictTransition(PATHS, []);
    for (const path of PATHS) {
      if (path.id === target.id) continue;
      model.reportStop(path.id, true);
      assert.equal(model.proveStop({ path: path.id, generation: 1, verifier, stopped: true }), true);
    }
    assert.equal(model.snapshot().syntheticPrepared, false);
    assert.equal(model.proveStop({ path: target.id, generation: 0, verifier, stopped: true }), false);
    model.reportStop(target.id, true);
    assert.equal(model.snapshot().syntheticPrepared, false);
    assert.equal(model.proveStop({ path: target.id, generation: 1, verifier, stopped: true }), true);
    assert.equal(model.snapshot().syntheticPrepared, true);
    denyEveryPath(model);
    model.restartOrRestore();
    assert.equal(model.snapshot().syntheticPrepared, false);
    assert.equal(model.proveStop({ path: target.id, generation: 1, verifier, stopped: true }), false);
    stop(model, 2);
    assert.equal(model.snapshot().syntheticPrepared, true);
    denyEveryPath(model);
  }
  // A proof without its own report must not complete the checkpoint either.
  for (const target of [classic[0], period[0]]) {
    const model = new StrictTransition(PATHS, []);
    for (const path of PATHS) {
      if (path.id !== target.id) model.reportStop(path.id, true);
      assert.equal(model.proveStop({ path: path.id, generation: 1, verifier, stopped: true }), true);
    }
    assert.equal(model.snapshot().syntheticPrepared, false);
    model.reportStop(target.id, true);
    assert.equal(model.snapshot().syntheticPrepared, true);
    denyEveryPath(model);
  }
});

test('only fixture bindings earlier than the initial hold can reach a checkpoint', () => {
  for (const admissionGeneration of [1, 2, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => new StrictTransition(PATHS, [{ ...prior[0], admissionGeneration }]), /INVALID_FIXTURE_WORK/);
  }
  const model = new StrictTransition(PATHS, [prior[0]]);
  stop(model);
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.equal(model.proveTerminal(proof(prior[0])), true);
  assert.equal(model.snapshot().syntheticPrepared, true);
  assert.deepEqual(model.snapshot().prior.map(x => x.work), [prior[0]]);
  denyEveryPath(model);
});

test('a conflicting terminal outcome after restore remains quarantined across generations', () => {
  const model = new StrictTransition(PATHS, [prior[0]]);
  stop(model);
  assert.equal(model.proveTerminal(proof(prior[0])), true);
  assert.equal(model.snapshot().syntheticPrepared, true);
  model.restartOrRestore();
  stop(model, 2);
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.equal(model.proveTerminal({ ...proof(prior[0], 2), outcome: 'cancelled' }), false);
  assert.equal(model.snapshot().prior[0].state, 'unknown');
  assert.equal(model.snapshot().prior[0].conflict, true);
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.deepEqual(model.snapshot().observedFixtureEffects, ['old-classic']);
  denyEveryPath(model);
});

test('cancelled-to-committed contradiction remains quarantined after another restore', () => {
  const model = new StrictTransition(PATHS, [prior[0]]);
  stop(model);
  assert.equal(model.proveTerminal({ ...proof(prior[0]), outcome: 'cancelled' }), true);
  model.restartOrRestore();
  stop(model, 2);
  assert.equal(model.proveTerminal(proof(prior[0], 2)), false);
  assert.equal(model.snapshot().prior[0].conflict, true);
  model.restartOrRestore();
  stop(model, 3);
  assert.equal(model.proveTerminal({ ...proof(prior[0], 3), outcome: 'cancelled' }), false);
  assert.equal(model.snapshot().prior[0].state, 'unknown');
  assert.equal(model.snapshot().syntheticPrepared, false);
  assert.deepEqual(model.snapshot().observedFixtureEffects, []);
  denyEveryPath(model);
});
