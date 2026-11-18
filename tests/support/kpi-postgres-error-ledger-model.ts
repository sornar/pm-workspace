import { isProxy } from 'node:util/types';

export type Frame = symbol;
export type Request = symbol;
export type FailureId = symbol;
export type Kind = 'root' | 'command' | 'put';
export type Classification = 'confirmed_constraint' | 'permanent' | 'uncertain';
type Control = 'rollback-to-put' | 'release-put' | 'rollback-to-command' | 'release-command';
type FrameState = { kind: Kind; parent?: Frame; open: boolean; failures: FailureId[] };
type RequestState = { frame: Frame; control?: Control; settled: boolean };
export type Failure = Readonly<{ id: FailureId; frame: Frame; request: Request; error: unknown; classification: Classification }>;
type Pending = { frame: Frame; kind: 'command' | 'put'; failure?: Failure; propagated: boolean; phase: 'initial' | 'rolled-back' };

/** Synthetic bookkeeping only. Adapter classifications and acknowledgements are inputs, not evidence. */
export class Ledger {
  #root: Frame;
  get root(): Frame { return this.#root; }
  #diagnostics: unknown[] = [];
  #failures: Failure[] = [];
  #frames = new Map<Frame, FrameState>();
  #requests = new Map<Request, RequestState>();
  #pending?: Pending;
  #poisoned = false;
  #rootBusinessError = false;
  #notifying = false;
  #acknowledging = false;
  #signal: (error: unknown) => void;

  get diagnostics(): readonly unknown[] { return Object.freeze([...this.#diagnostics]); }
  get failures(): readonly Failure[] { return Object.freeze([...this.#failures]); }

  constructor(signal: (error: unknown) => void = () => {}) {
    this.#signal = signal;
    this.#root = Symbol('root');
    this.#frames.set(this.#root, { kind: 'root', open: true, failures: [] });
  }

  #poison(error: unknown): void {
    this.#diagnostics.push(error);
    this.#poisoned = true;
    if (this.#notifying) return;
    this.#notifying = true;
    try { this.#signal(error); } catch (callbackError) { this.#diagnostics.push(callbackError); }
    finally { this.#notifying = false; }
  }

  #reject(message: string): never {
    const error = new Error(message);
    this.#poison(error);
    throw error;
  }

  #frame(frame: Frame): FrameState {
    const state = this.#frames.get(frame);
    if (!state || !state.open) return this.#reject('Unknown or closed frame');
    let parent = state.parent;
    while (parent !== undefined) {
      const ancestor = this.#frames.get(parent);
      if (!ancestor || !ancestor.open) return this.#reject('Expired frame');
      parent = ancestor.parent;
    }
    return state;
  }

  #outstanding(): number {
    let count = 0;
    for (const request of this.#requests.values()) if (!request.settled) count++;
    return count;
  }

  open(parent: Frame, kind: 'command' | 'put'): Frame {
    const state = this.#frame(parent);
    if (kind !== 'command' && kind !== 'put') return this.#reject('Invalid frame kind');
    if (this.#poisoned || this.#pending || this.#outstanding() !== 0) return this.#reject('Ledger blocks opening a frame');
    if (this.#hasOpenChild(parent)) return this.#reject('Parent already has an open child');
    if ((kind === 'command' && state.kind !== 'root') || (kind === 'put' && state.kind === 'put')) {
      return this.#reject('Invalid frame nesting');
    }
    const id = Symbol(kind);
    this.#frames.set(id, { kind, parent, open: true, failures: [] });
    return id;
  }

  dispatch(frame: Frame): Request {
    this.#frame(frame);
    if (this.#poisoned || this.#pending) return this.#reject('Application dispatch blocked');
    if (this.#hasOpenChild(frame)) return this.#reject('Application dispatch blocked by open child');
    return this.#reserve(frame);
  }

  #reserve(frame: Frame, control?: Control): Request {
    const id = Symbol(control ?? 'application');
    this.#requests.set(id, { frame, control, settled: false });
    return id;
  }

  #settle(frame: Frame, request: Request): RequestState {
    this.#frame(frame);
    const state = this.#requests.get(request);
    if (!state || state.frame !== frame || state.settled) return this.#reject('Invalid or duplicate settlement');
    state.settled = true;
    return state;
  }

  succeed(frame: Frame, request: Request): void {
    const state = this.#settle(frame, request);
    if (state.control) this.#reject('Control requires an acknowledgement');
  }

  fail(frame: Frame, request: Request, error: unknown, classification: Classification): Failure {
    let state: RequestState;
    try { state = this.#settle(frame, request); }
    catch (settlementError) {
      this.#diagnostics.push(error);
      if (!this.#poisoned) this.#poison(settlementError);
      throw settlementError;
    }
    const owner = this.#frames.get(frame)!;
    const failure: Failure = Object.freeze({ id: Symbol('failure'), frame, request, error, classification });
    this.#failures.push(failure);
    owner.failures.push(failure.id);
    if (!state.control && !this.#poisoned && !this.#pending && owner.kind === 'put' && classification === 'confirmed_constraint' && owner.failures.length === 1) {
      this.#diagnostics.push(error);
      this.#pending = { frame, kind: 'put', failure, propagated: false, phase: 'initial' };
    } else {
      this.#poison(error);
    }
    return failure;
  }

  propagate(frame: Frame, id: FailureId, error: unknown): void {
    this.#frame(frame);
    const pending = this.#pending;
    if (this.#poisoned || !pending || !pending.failure || pending.frame !== frame || pending.failure.id !== id || !Object.is(pending.failure.error, error) || pending.propagated) {
      return this.#reject('Invalid failure propagation');
    }
    pending.propagated = true;
  }

  #recoverable(pending: Pending): boolean {
    const owner = this.#frames.get(pending.frame);
    if (!owner || !owner.open || owner.kind !== pending.kind || this.#hasOpenChild(pending.frame)) return false;
    return pending.failure
      ? owner.failures.length === 1 && owner.failures[0] === pending.failure.id
      : owner.failures.length === 0;
  }

  control(frame: Frame, kind: Control): Request {
    if (this.#acknowledging) return this.#reject('Reentrant control dispatch');
    if (kind !== 'rollback-to-put' && kind !== 'release-put' && kind !== 'rollback-to-command' && kind !== 'release-command') {
      return this.#reject('Invalid control kind');
    }
    this.#frame(frame);
    const pending = this.#pending;
    if (this.#poisoned || !pending || pending.frame !== frame || !pending.propagated || !this.#recoverable(pending) || this.#outstanding() !== 0 ||
        (kind !== `rollback-to-${pending.kind}` && kind !== `release-${pending.kind}`) ||
        (kind === `rollback-to-${pending.kind}` ? pending.phase !== 'initial' : pending.phase !== 'rolled-back')) {
      return this.#reject('Invalid or non-quiescent control dispatch');
    }
    return this.#reserve(frame, kind);
  }

  acknowledge(frame: Frame, request: Request, ack: unknown): void {
    if (this.#acknowledging) return this.#reject('Reentrant acknowledgement');
    this.#acknowledging = true;
    try {
      this.#frame(frame);
      const state = this.#requests.get(request);
      const pending = this.#pending;
      if (this.#poisoned || !state || state.frame !== frame || state.settled ||
          !pending || pending.frame !== frame || !pending.propagated || !this.#recoverable(pending) ||
          (state.control !== `rollback-to-${pending.kind}` && state.control !== `release-${pending.kind}`) ||
          (state.control === `rollback-to-${pending.kind}` ? pending.phase !== 'initial' : pending.phase !== 'rolled-back')) {
        return this.#reject('Malformed or out-of-order acknowledgement');
      }

      if (ack === null || typeof ack !== 'object' || isProxy(ack)) {
        return this.#reject('Malformed acknowledgement object');
      }
      const keys = Reflect.ownKeys(ack);
      if (keys.length !== 3 || !keys.includes('kind') || !keys.includes('frame') || !keys.includes('request')) {
        return this.#reject('Malformed acknowledgement properties');
      }
      const kind = Object.getOwnPropertyDescriptor(ack, 'kind');
      const ackFrame = Object.getOwnPropertyDescriptor(ack, 'frame');
      const ackRequest = Object.getOwnPropertyDescriptor(ack, 'request');
      if (!kind || !('value' in kind) || kind.value !== state.control ||
          !ackFrame || !('value' in ackFrame) || ackFrame.value !== frame ||
          !ackRequest || !('value' in ackRequest) || ackRequest.value !== request) {
        return this.#reject('Malformed acknowledgement values');
      }
      if (this.#outstanding() !== 1) return this.#reject('Acknowledgement does not establish quiescence');

      const owner = this.#frames.get(frame)!;
      if (!this.#recoverable(pending)) {
        return this.#reject('Frame is not uniquely recoverable');
      }
      if (this.#poisoned || this.#pending !== pending || !pending.propagated ||
          this.#requests.get(request) !== state || state.settled || this.#outstanding() !== 1 ||
          !this.#recoverable(pending) ||
          (state.control === `rollback-to-${pending.kind}` ? pending.phase !== 'initial' : pending.phase !== 'rolled-back')) {
        return this.#reject('Acknowledgement state changed during validation');
      }

      state.settled = true;
      if (state.control === `rollback-to-${pending.kind}`) {
        pending.phase = 'rolled-back';
      } else {
        owner.open = false;
        this.#pending = undefined;
      }
    } catch (error) {
      if (!this.#poisoned) this.#poison(error);
      throw error;
    } finally {
      this.#acknowledging = false;
    }
  }

  #hasOpenChild(frame: Frame): boolean {
    for (const state of this.#frames.values()) if (state.open && state.parent === frame) return true;
    return false;
  }

  /** Business errors are returned unchanged; cleanup acknowledgements are synthetic inputs. */
  close(frame: Frame, businessError?: unknown): { error: unknown } | undefined {
    const hasBusinessError = arguments.length > 1;
    if (hasBusinessError) this.#diagnostics.push(businessError);
    const state = this.#frame(frame);
    if (this.#poisoned || this.#pending || this.#outstanding() !== 0 || this.#hasOpenChild(frame) || state.failures.length !== 0) {
      return this.#reject('Unsafe scope closure');
    }
    if (hasBusinessError) {
      if (state.kind === 'root') {
        this.#rootBusinessError = true;
        state.open = false;
      } else {
        this.#pending = { frame, kind: state.kind, propagated: true, phase: 'initial' };
      }
      return { error: businessError };
    }
    state.open = false;
    return undefined;
  }

  canCommit(): boolean {
    return !this.#poisoned && !this.#rootBusinessError && !this.#pending && this.#outstanding() === 0 && !this.#frames.get(this.#root)!.open;
  }
}
