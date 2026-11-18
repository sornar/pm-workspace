// A test-only model, not an application boundary or proof of provider behavior.
export type Family = 'classic' | 'period';
export type Binding = { id: string; family: Family; actor: string; digest: string; epoch: number };
type Outcome = 'pending' | 'entered' | 'committed' | 'cancelled' | 'unknown';
type Actor = { id: string; epoch: number; active: boolean; revocationPending: boolean };
type RecordState = { binding: Binding; outcome: Outcome; quarantined: boolean };

export class DefaultDenyModel {
  private actors = new Map<string, Actor>();
  private records = new Map<string, RecordState>();
  private bauCount = 0;

  // Fixture bindings represent previously durable admissions, not runtime admission
  // or evidence of any real admission. Future-epoch bindings are rejected.
  constructor(actors: readonly { id: string; epoch: number }[], prior: readonly Binding[]) {
    for (const actor of actors) {
      if (!actor.id || !Number.isSafeInteger(actor.epoch) || actor.epoch < 0 || this.actors.has(actor.id)) throw Error('INVALID_ACTOR');
      this.actors.set(actor.id, { ...actor, active: true, revocationPending: false });
    }
    for (const binding of prior) {
      if (!binding.id || !binding.digest || !this.actors.has(binding.actor) ||
          !['classic', 'period'].includes(binding.family) || !Number.isSafeInteger(binding.epoch) || binding.epoch < 0 ||
          binding.epoch > this.actors.get(binding.actor)!.epoch || this.records.has(binding.id)) throw Error('INVALID_PRIOR_BINDING');
      this.records.set(binding.id, { binding: { ...binding }, outcome: 'pending', quarantined: false });
    }
  }

  admit(binding: Binding, device: string): false {
    void binding;
    void device;
    return false;
  }

  enter(binding: Binding): boolean {
    const record = this.records.get(binding.id);
    const actor = this.actors.get(binding.actor);
    if (!record || !actor || !actor.active || actor.revocationPending || actor.epoch !== binding.epoch ||
        record.outcome !== 'pending' || record.quarantined) return false;
    const prior = record.binding;
    if (prior.actor !== binding.actor || prior.family !== binding.family || prior.digest !== binding.digest || prior.epoch !== binding.epoch) return false;
    record.outcome = 'entered';
    return true;
  }

  finish(id: string, result: 'committed' | 'cancelled', acknowledgementObserved: boolean): boolean {
    const record = this.records.get(id);
    if (!record || record.outcome !== 'entered' || record.quarantined) return false;
    record.outcome = acknowledgementObserved ? result : 'unknown';
    return true;
  }

  revoke(id: string): 'complete' | 'pending' | 'unknown-actor' {
    const actor = this.actors.get(id);
    if (!actor) return 'unknown-actor';
    // Conservative model assumption: revoke waits for all entered/unknown effects.
    // This is not a statement that the candidate implements this ordering.
    const unsettled = [...this.records.values()].some(record => record.binding.actor === id &&
      (record.outcome === 'entered' || record.outcome === 'unknown'));
    if (unsettled) {
      actor.revocationPending = true;
      return 'pending';
    }
    if (!actor.active) return 'complete';
    // Epoch exhaustion is uncertainty, not permission to reuse an epoch.
    if (actor.epoch === Number.MAX_SAFE_INTEGER) {
      actor.revocationPending = true;
      return 'pending';
    }
    actor.active = false;
    actor.revocationPending = false;
    actor.epoch += 1;
    return 'complete';
  }

  regrant(id: string): boolean {
    const actor = this.actors.get(id);
    if (!actor || actor.active || actor.revocationPending || [...this.records.values()].some(record =>
      record.binding.actor === id && (record.outcome === 'entered' || record.outcome === 'unknown'))) return false;
    actor.active = true;
    return true;
  }

  // This copies only known fixture state, not a real snapshot or restore proof.
  // Conservatively quarantine every unresolved ID, including pending work, even
  // if the caller omitted it. Explicit IDs can also make a settled result unknown.
  // Missing IDs cannot be reconstructed and cause the restore to fail closed.
  restoreUncertain(ids: readonly string[]): DefaultDenyModel {
    const copy = new DefaultDenyModel([], []);
    copy.actors = new Map([...this.actors].map(([id, actor]) => [id, { ...actor }]));
    copy.records = new Map([...this.records].map(([id, record]) =>
      [id, { ...record, binding: { ...record.binding } }]));
    copy.bauCount = this.bauCount;
    for (const id of ids) {
      const record = copy.records.get(id);
      if (!record) throw Error('UNCERTAIN_ID_UNKNOWN');
      record.outcome = 'unknown';
    }
    for (const record of copy.records.values()) {
      if (record.outcome === 'pending' || record.outcome === 'entered' || record.outcome === 'unknown') {
        record.outcome = 'unknown';
        record.quarantined = true;
      }
    }
    return copy;
  }

  writeBau(authorized: boolean): boolean {
    if (!authorized) return false;
    this.bauCount += 1;
    return true;
  }

  indirectCoveredWrite(binding: Binding, device: string): false {
    return this.admit(binding, device);
  }

  read(authorized: boolean) {
    return authorized ? this.snapshot() : null;
  }

  snapshot() {
    return {
      closed: true as const,
      actors: [...this.actors.values()].map(actor => ({ ...actor })),
      records: [...this.records.values()].map(record => ({ ...record, binding: { ...record.binding } })),
      bauCount: this.bauCount,
    };
  }
}
