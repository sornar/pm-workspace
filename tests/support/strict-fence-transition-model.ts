// Synthetic test instrument only; inventory and verifier do not establish real coverage or authority.
export type Family = 'classic' | 'period';
export type Path = { id: string; family: Family; kind: string };
export type Work = {
  id: string; path: string; family: Family; actor: string;
  account: string; scope: string; subject: string; commandType: string;
  digest: string; digestVersion: number; authorityEpoch: number;
  authorityIncarnation: string; admissionGeneration: number;
};
export type TerminalProof = Work & { generation: number; verifier: string; outcome: 'committed' | 'cancelled' };
export type StopProof = { path: string; generation: number; verifier: string; stopped: boolean };

export const PATHS: readonly Path[] = Object.freeze(([
  { id: 'classic-app', family: 'classic', kind: 'app' },
  { id: 'period-app', family: 'period', kind: 'app' },
  { id: 'classic-legacy', family: 'classic', kind: 'legacy' },
  { id: 'period-legacy', family: 'period', kind: 'legacy' },
  { id: 'classic-direct', family: 'classic', kind: 'direct' },
  { id: 'period-direct', family: 'period', kind: 'direct' },
  { id: 'team-indirect', family: 'classic', kind: 'indirect-team' },
  { id: 'classic-privileged', family: 'classic', kind: 'privileged' },
  { id: 'period-privileged', family: 'period', kind: 'privileged' },
] as Path[]).map(p => Object.freeze(p)));

const verifier = 'synthetic-independent-proof';
// Local simulation assumption: admission and hold generations share one logical
// sequence. Initial hold is 1; all seeded prior admissions must be earlier.
// This is not a claim about production authority or ordering.
const initialHoldGeneration = 1;
const validNumber = (n: number) => Number.isSafeInteger(n) && n >= 0;
const validText = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s;
const sameWork = (a: Work, b: Work) => a.id === b.id && a.path === b.path && a.family === b.family &&
  a.actor === b.actor && a.account === b.account && a.scope === b.scope && a.subject === b.subject &&
  a.commandType === b.commandType && a.digest === b.digest && a.digestVersion === b.digestVersion &&
  a.authorityEpoch === b.authorityEpoch && a.authorityIncarnation === b.authorityIncarnation &&
  a.admissionGeneration === b.admissionGeneration;

type Outcome = 'committed' | 'cancelled';
type Item = {
  work: Work;
  state: 'pending' | 'unknown' | Outcome;
  evidence?: Outcome;
  history?: Outcome;
  conflict: boolean;
};

export class StrictTransition {
  private generation = initialHoldGeneration;
  private coverageValid: boolean;
  private reports = new Map<string, boolean>();
  private stops = new Map<string, boolean>();
  private stopConflicts = new Set<string>();
  private items = new Map<string, Item>();
  // Observations of previously admitted fixture work, not new effects.
  private observedFixtureEffects = new Set<string>();
  private bau = 0;

  constructor(coverage: readonly Path[], prior: readonly Work[]) {
    const ids = new Set<string>();
    this.coverageValid = Array.isArray(coverage) && coverage.length === PATHS.length && coverage.every(p => {
      if (!p || !validText(p.id) || ids.has(p.id)) return false;
      ids.add(p.id);
      return PATHS.some(expected => expected.id === p.id && expected.family === p.family && expected.kind === p.kind);
    });
    for (const work of prior) {
      if (!work || !validText(work.id) || !validText(work.actor) || !validText(work.account) ||
          !validText(work.scope) || !validText(work.subject) || !validText(work.commandType) ||
          !validText(work.digest) || !validNumber(work.digestVersion) || work.digestVersion === 0 ||
          !validNumber(work.authorityEpoch) || !validText(work.authorityIncarnation) ||
          !validNumber(work.admissionGeneration) || work.admissionGeneration >= initialHoldGeneration ||
          this.items.has(work.id) ||
          !PATHS.some(p => p.id === work.path && p.family === work.family)) throw Error('INVALID_FIXTURE_WORK');
      this.items.set(work.id, { work: { ...work }, state: 'pending', conflict: false });
    }
  }

  // No open operation exists, even at a prepared checkpoint.
  admit(request: Work): false { void request; return false; }

  reportStop(path: string, stopped: boolean): void {
    if (!PATHS.some(p => p.id === path)) {
      this.coverageValid = false;
      return;
    }
    if (stopped !== true && (this.reports.get(path) === true || this.stops.get(path) === true)) {
      this.stopConflicts.add(path);
    }
    this.reports.set(path, stopped === true);
  }

  proveStop(proof: StopProof): boolean {
    if (!proof) return false;
    if (!PATHS.some(p => p.id === proof.path)) {
      this.coverageValid = false;
      return false;
    }
    if (proof.generation !== this.generation || proof.verifier !== verifier ||
        typeof proof.stopped !== 'boolean' || this.stopConflicts.has(proof.path)) return false;
    if (this.stops.has(proof.path)) {
      if (this.stops.get(proof.path) !== proof.stopped) this.stopConflicts.add(proof.path);
      return false;
    }
    this.stops.set(proof.path, proof.stopped);
    return true;
  }

  markUnknown(id: string): boolean {
    const item = this.items.get(id);
    if (!item || item.state !== 'pending') return false;
    item.state = 'unknown';
    return true;
  }

  proveTerminal(proof: TerminalProof): boolean {
    if (!proof || proof.generation !== this.generation || proof.verifier !== verifier ||
        (proof.outcome !== 'committed' && proof.outcome !== 'cancelled')) return false;
    const item = this.items.get(proof.id);
    if (!item || !sameWork(item.work, proof) || item.conflict) return false;
    // Historical evidence survives generations; a contradiction permanently
    // quarantines the item in this simulation, including after another restore.
    if (item.history && item.history !== proof.outcome) {
      item.conflict = true;
      item.state = 'unknown';
      item.evidence = undefined;
      return false;
    }
    if (item.evidence) return false;
    item.history = proof.outcome;
    item.evidence = proof.outcome;
    item.state = proof.outcome;
    if (proof.outcome === 'committed') this.observedFixtureEffects.add(item.work.id);
    return true;
  }

  // Current evidence is lost; historical outcomes, conflicts, observations and
  // coverage invalidation survive. Fresh same-outcome evidence can settle again.
  restartOrRestore(): void {
    this.generation += 1;
    this.reports.clear();
    this.stops.clear();
    this.stopConflicts.clear();
    for (const item of this.items.values()) {
      item.state = 'unknown';
      item.evidence = undefined;
    }
  }

  writeBau(authorized: boolean): boolean {
    if (!authorized) return false;
    this.bau += 1;
    return true;
  }
  read(authorized: boolean) { return authorized ? this.snapshot() : null; }

  snapshot() {
    const prepared = this.coverageValid && PATHS.every(p => this.reports.get(p.id) === true &&
      this.stops.get(p.id) === true && !this.stopConflicts.has(p.id)) &&
      [...this.items.values()].every(item => !item.conflict && (item.state === 'committed' || item.state === 'cancelled'));
    return {
      syntheticPrepared: prepared,
      admissionClosed: true as const,
      generation: this.generation,
      coverageValid: this.coverageValid,
      prior: [...this.items.values()].map(item => ({ work: { ...item.work }, state: item.state, conflict: item.conflict })),
      newBindings: [] as Work[],
      observedFixtureEffects: [...this.observedFixtureEffects],
      bau: this.bau,
    };
  }
}
