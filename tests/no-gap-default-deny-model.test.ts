import test from 'node:test';
import assert from 'node:assert/strict';
import { DefaultDenyModel, type Binding, type Family } from './support/no-gap-default-deny-model.ts';

const families: Family[] = ['classic', 'period'];
const binding = (family: Family, id = 'prior-1', actor = 'alice'): Binding =>
  ({ id, family, actor, digest: 'digest-1', epoch: 4 });
const model = (prior: Binding[] = []) => new DefaultDenyModel([{ id: 'alice', epoch: 4 }, { id: 'bob', epoch: 4 }], prior);

type Event = { kind: 'loss' | 'heartbeat' | 'tick' | 'admission' | 'effect'; device?: string; accepted?: boolean };
function assertNoGapAtAdmission(events: readonly Event[]) {
  let detected = false;
  for (const event of events) {
    if (event.kind === 'loss') detected = true;
    if (detected && event.kind === 'admission') assert.equal(event.accepted, false, 'admission after isolated detection');
  }
}

// Deliberately unsafe alternative: a recent heartbeat permits a new admission.
// It sees neither local loss nor the difference between loss and silence.
class HeartbeatAlternative {
  private clock = 0;
  private lastHeartbeat: number | undefined;
  heartbeat() { this.lastHeartbeat = this.clock; }
  tick() { this.clock += 1; }
  admit(): boolean { return this.lastHeartbeat !== undefined && this.clock - this.lastHeartbeat <= 1; }
}

function partitionTrace(family: Family, detected: boolean, unsafeHeartbeat: boolean) {
  const boundary = model();
  const alternative = new HeartbeatAlternative();
  const heartbeat: Event = { kind: 'heartbeat', device: 'device-A' };
  alternative.heartbeat();
  // Detection is local to A after its last heartbeat and is never sent out.
  const events: Event[] = [heartbeat, ...(detected ? [{ kind: 'loss' as const, device: 'device-A' }] : [])];
  const tick: Event = { kind: 'tick' };
  alternative.tick();
  events.push(tick);
  const accepted = unsafeHeartbeat ? alternative.admit() : boundary.admit(binding(family, 'new-bob', 'bob'), 'device-B');
  const request: Event = { kind: 'admission', device: 'device-B', accepted };
  // The later effect is denied even for the unsafe admission; that is too late.
  const effect: Event = { kind: 'effect', device: 'device-B', accepted: false };
  events.push(request, effect);
  return { events, authorityInputsAndOutputs: [heartbeat, tick, request, effect], state: boundary.snapshot() };
}

test('partitioned loss and a healthy silent device produce identical observations and deny both families', () => {
  for (const family of families) {
    const loss = partitionTrace(family, true, false);
    const silent = partitionTrace(family, false, false);
    assert.deepEqual(loss.authorityInputsAndOutputs, silent.authorityInputsAndOutputs);
    assertNoGapAtAdmission(loss.events);
    assert.equal(loss.state.records.length, 0);
    assert.equal(silent.state.records.length, 0);
  }
});

test('negative control catches heartbeat reopening at admission even when the later effect is denied', () => {
  const alternative = new HeartbeatAlternative();
  assert.equal(alternative.admit(), false);
  alternative.heartbeat();
  assert.equal(alternative.admit(), true);
  alternative.tick();
  alternative.tick();
  assert.equal(alternative.admit(), false);
  for (const family of families) {
    const loss = partitionTrace(family, true, true);
    const silent = partitionTrace(family, false, true);
    assert.deepEqual(loss.authorityInputsAndOutputs, silent.authorityInputsAndOutputs);
    assert.throws(() => assertNoGapAtAdmission(loss.events), /admission after isolated detection/);
    assert.doesNotThrow(() => assertNoGapAtAdmission(silent.events));
    assert.equal(loss.events.at(-1)?.accepted, false);
  }
});

test('only the exact previously seeded binding can enter, and duplicate IDs are rejected', () => {
  for (const family of families) {
    const prior = binding(family);
    assert.throws(() => model([prior, prior]), /INVALID_PRIOR_BINDING/);
    assert.throws(() => model([prior, { ...prior, actor: 'bob', family: family === 'classic' ? 'period' : 'classic' }]), /INVALID_PRIOR_BINDING/);
    assert.equal(model([{ ...prior, epoch: 3 }]).enter({ ...prior, epoch: 3 }), false);
    // A purported prior admission from a future epoch must never become live after regrant.
    assert.throws(() => model([{ ...prior, epoch: 5 }]), /INVALID_PRIOR_BINDING/);
    const variants: Binding[] = [
      { ...prior, id: 'unseeded' }, { ...prior, family: family === 'classic' ? 'period' : 'classic' },
      { ...prior, actor: 'bob' }, { ...prior, digest: 'different' }, { ...prior, epoch: 5 },
    ];
    const boundary = model([prior]);
    for (const variant of variants) assert.equal(boundary.enter(variant), false);
    assert.equal(boundary.admit(prior, 'device-A'), false);
    assert.equal(boundary.enter(prior), true);
    assert.equal(boundary.enter(prior), false);
    assert.equal(boundary.finish('replacement', 'committed', true), false);
    assert.equal(boundary.finish(prior.id, 'committed', true), true);
    assert.deepEqual(boundary.snapshot().records[0], { binding: prior, outcome: 'committed', quarantined: false });
  }
});

test('an exact prior admission can finish with its original ID after an isolated detection', () => {
  for (const family of families) {
    const prior = binding(family);
    const boundary = model([prior]);
    const localEvents: Event[] = [{ kind: 'loss' }];
    const accepted = boundary.admit(binding(family, 'new-bob', 'bob'), 'device-B');
    localEvents.push({ kind: 'admission', accepted });
    assertNoGapAtAdmission(localEvents);
    assert.equal(boundary.enter(prior), true);
    assert.equal(boundary.finish(prior.id, 'committed', true), true);
    assert.deepEqual(boundary.snapshot().records.map(item => [item.binding.id, item.outcome]), [[prior.id, 'committed']]);
  }
});

test('revoke before entry invalidates prior work even after regrant', () => {
  for (const family of families) {
    const prior = binding(family);
    const boundary = model([prior]);
    assert.equal(boundary.revoke('alice'), 'complete');
    assert.equal(boundary.enter(prior), false);
    assert.equal(boundary.regrant('alice'), true);
    assert.equal(boundary.enter(prior), false);
    assert.equal(boundary.snapshot().actors.find(actor => actor.id === 'alice')?.epoch, 5);
  }
});

test('entered work delays revocation and no new effect starts during pending revocation', () => {
  for (const family of families) {
    const first = binding(family);
    const second = binding(family, 'prior-2');
    const boundary = model([first, second]);
    assert.equal(boundary.enter(first), true);
    assert.equal(boundary.revoke('alice'), 'pending');
    assert.equal(boundary.enter(second), false);
    assert.equal(boundary.regrant('alice'), false);
    assert.equal(boundary.finish(first.id, 'committed', true), true);
    assert.equal(boundary.revoke('alice'), 'complete');
    assert.equal(boundary.enter(second), false);
    assert.equal(boundary.finish(first.id, 'committed', true), false);
    assert.equal(boundary.regrant('alice'), true);
    assert.equal(boundary.enter(second), false);
  }
});

test('revocation is actor-scoped for separately seeded work', () => {
  for (const family of families) {
    const alice = binding(family, 'alice-prior', 'alice');
    const bob = binding(family, 'bob-prior', 'bob');
    const boundary = model([alice, bob]);
    assert.equal(boundary.enter(alice), true);
    assert.equal(boundary.revoke('alice'), 'pending');
    assert.equal(boundary.revoke('bob'), 'complete');
    assert.equal(boundary.regrant('bob'), true);
    assert.equal(boundary.enter(bob), false);
    assert.equal(boundary.finish(alice.id, 'cancelled', true), true);
    assert.equal(boundary.revoke('alice'), 'complete');
    assert.deepEqual(boundary.snapshot().records.map(record => record.binding.id), ['alice-prior', 'bob-prior']);
  }
});

test('unknown outcomes remain unresolved across restore and do not allow replacement admissions', () => {
  for (const family of families) {
    const prior = binding(family);
    const boundary = model([prior]);
    assert.equal(boundary.enter(prior), true);
    assert.equal(boundary.finish(prior.id, 'committed', false), true);
    assert.equal(boundary.finish(prior.id, 'cancelled', true), false);
    assert.equal(boundary.revoke('alice'), 'pending');
    // Omitting the ID must not silently unquarantine an unresolved outcome.
    const restored = boundary.restoreUncertain([]);
    assert.deepEqual(restored.snapshot().records[0], { binding: prior, outcome: 'unknown', quarantined: true });
    assert.equal(restored.enter(prior), false);
    assert.equal(restored.admit({ ...prior, id: 'replacement' }, 'device-B'), false);
    assert.equal(restored.revoke('alice'), 'pending');
    assert.throws(() => boundary.restoreUncertain(['missing']), /UNCERTAIN_ID_UNKNOWN/);
    assert.equal(boundary.snapshot().records[0].quarantined, false);
    const pendingRestore = model([prior]).restoreUncertain([]);
    assert.equal(pendingRestore.enter(prior), false);
    assert.deepEqual(pendingRestore.snapshot().records[0], { binding: prior, outcome: 'unknown', quarantined: true });
    assert.equal(pendingRestore.revoke('alice'), 'pending');
    const entered = model([prior]);
    assert.equal(entered.enter(prior), true);
    const enteredRestore = entered.restoreUncertain([]);
    assert.equal(enteredRestore.finish(prior.id, 'committed', true), false);
    assert.equal(enteredRestore.revoke('alice'), 'pending');
    assert.equal(enteredRestore.snapshot().records[0].quarantined, true);
  }
});

test('uncertain settled results and epoch exhaustion fail closed', () => {
  const prior = binding('classic');
  const boundary = model([prior]);
  assert.equal(boundary.enter(prior), true);
  assert.equal(boundary.finish(prior.id, 'committed', true), true);
  const restored = boundary.restoreUncertain([prior.id]);
  assert.deepEqual(restored.snapshot().records[0], { binding: prior, outcome: 'unknown', quarantined: true });
  assert.equal(restored.revoke('alice'), 'pending');
  assert.equal(boundary.revoke('alice'), 'complete');
  const restoredAfterRevoke = boundary.restoreUncertain([prior.id]);
  assert.equal(restoredAfterRevoke.regrant('alice'), false);
  assert.equal(restoredAfterRevoke.revoke('alice'), 'pending');
  const max = new DefaultDenyModel([{ id: 'alice', epoch: Number.MAX_SAFE_INTEGER }], []);
  assert.equal(max.revoke('alice'), 'pending');
  assert.equal(max.regrant('alice'), false);
  assert.equal(max.snapshot().actors[0].epoch, Number.MAX_SAFE_INTEGER);
});

test('synthetic BAU and authorized reads are separate while indirect covered writes are denied', () => {
  const boundary = model();
  assert.equal(boundary.read(false), null);
  assert.equal(boundary.writeBau(false), false);
  assert.equal(boundary.writeBau(true), true);
  for (const family of families) assert.equal(boundary.indirectCoveredWrite(binding(family, 'indirect'), 'device-B'), false);
  const beforeRead = boundary.snapshot();
  const read = boundary.read(true);
  assert.equal(read?.bauCount, 1);
  assert.equal(read?.records.length, 0);
  assert.equal(read?.closed, true);
  assert.deepEqual(boundary.snapshot(), beforeRead);
});

test('bounded interleavings check transition and retention invariants after each step', () => {
  const count = 7 ** 4;
  for (const family of families) {
    for (let trace = 0; trace < count; trace += 1) {
      const prior = binding(family);
      let boundary = model([prior]);
      let choices = trace;
      for (let step = 0; step < 4; step += 1) {
        const action = choices % 7;
        choices = Math.floor(choices / 7);
        const before = boundary.snapshot();
        const oldActor = before.actors.find(item => item.id === 'alice')!;
        const oldRecord = before.records[0];
        if (action === 0) {
          const entered = boundary.enter(prior);
          assert.equal(entered, oldActor.active && !oldActor.revocationPending && oldActor.epoch === prior.epoch &&
            oldRecord.outcome === 'pending' && !oldRecord.quarantined);
        }
        if (action === 1) {
          const revoked = boundary.revoke('alice');
          if (oldActor.active && (oldRecord.outcome === 'entered' || oldRecord.outcome === 'unknown')) {
            assert.equal(revoked, 'pending');
          }
          if (oldActor.active && revoked === 'complete') {
            assert.equal(boundary.snapshot().actors.find(item => item.id === 'alice')!.epoch, oldActor.epoch + 1);
          }
        }
        if (action === 2) assert.equal(boundary.regrant('alice'), !oldActor.active && !oldActor.revocationPending &&
          oldRecord.outcome !== 'entered' && oldRecord.outcome !== 'unknown');
        if (action === 3 || action === 4) {
          const finished = boundary.finish(prior.id, 'committed', action === 3);
          assert.equal(finished, oldRecord.outcome === 'entered' && !oldRecord.quarantined);
          if (finished) {
            assert.equal(oldActor.active, true);
            assert.equal(oldActor.epoch, prior.epoch);
            assert.equal(boundary.snapshot().records[0].outcome, action === 3 ? 'committed' : 'unknown');
          }
        }
        if (action === 5) boundary = boundary.restoreUncertain([]);
        if (action === 6) assert.equal(boundary.enter({ ...prior, digest: 'altered' }), false);
        const state = boundary.snapshot();
        assert.equal(state.closed, true);
        assert.equal(state.records.length, 1);
        assert.deepEqual(state.records[0].binding, prior);
        const actor = state.actors.find(item => item.id === 'alice')!;
        assert.ok(actor.epoch >= oldActor.epoch);
        if (!actor.active) assert.notEqual(state.records[0].outcome, 'entered');
        if (action === 5 && ['pending', 'entered', 'unknown'].includes(oldRecord.outcome)) {
          assert.equal(state.records[0].outcome, 'unknown');
          assert.equal(state.records[0].quarantined, true);
        }
        if (oldRecord.outcome === 'unknown') assert.equal(state.records[0].outcome, 'unknown');
        for (const device of ['device-A', 'device-B']) {
          for (const actorId of ['alice', 'bob']) {
            for (const requestedFamily of families) {
              assert.equal(boundary.admit(binding(requestedFamily, `new-${step}`, actorId), device), false);
            }
          }
        }
        assert.deepEqual(boundary.snapshot(), state);
      }
    }
  }
  assert.equal(count * families.length, 4802);
});
