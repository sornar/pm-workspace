import {AsyncLocalStorage} from 'node:async_hooks';
import {transactionFailure} from './postgres-failed-transaction.ts';

type SettlementResult = {ok: true} | {ok: false; error: unknown};
type Settlement = {promise: Promise<SettlementResult>; resolve: (result: SettlementResult) => void};
type Child = {settlement: Settlement};
type Token = {settlement: Settlement; closing: boolean; child?: Child};
type Scope = {open: boolean; active?: Token; parent?: Scope; parentToken?: Token; parentChild?: Child};
type Context = {scope: Scope; token?: Token};

function settlement(): Settlement {
 let resolve!: (result: SettlementResult) => void;
 const promise = new Promise<SettlementResult>(r => { resolve = r; });
 return {promise, resolve};
}

const notificationFailures = new WeakMap<PostgresKpiTransactionScope, unknown>();

export class PostgresKpiTransactionScope {
 private readonly storage = new AsyncLocalStorage<Context>();
 private poison?: Error;
 private rootStarted = false;

 private readonly onPoison: (error: Error) => void;
 constructor(onPoison: (error: Error) => void) { this.onPoison = onPoison; }

 get poisoned(): boolean { return this.poison !== undefined; }
 get notificationFailed(): boolean { return notificationFailures.has(this); }
 get notificationError(): unknown { return notificationFailures.get(this); }
 get error(): Error {
  if (!this.poison) throw new Error('Postgres KPI scope is not poisoned.');
  return this.poison;
 }

 private fail(message: string): Error {
  if (!this.poison) {
   this.poison = transactionFailure('Postgres KPI transaction scope failed.', [new Error(message)]);
   try { this.onPoison(this.poison); }
   catch (error) { notificationFailures.set(this, error); }
  }
  return this.poison;
 }

 private observe<T>(promise: Promise<T>): Promise<T> {
  void promise.then(() => {}, () => {});
  return promise;
 }

 private rejected<T>(error: unknown): Promise<T> {
  return this.observe(Promise.reject<T>(error));
 }

 private invoke<T>(context: Context, work: () => Promise<T>, onThrow: () => void): Promise<T> {
  try { return Promise.resolve(this.storage.run(context, work)); }
  catch (error) { onThrow(); return Promise.reject(error); }
 }

 private usable(scope: Scope): boolean {
  if (!scope.open) return false;
  if (!scope.parent) return true;
  const token = scope.parentToken;
  return !!token && !token.closing && scope.parent.active === token &&
   token.child === scope.parentChild && this.usable(scope.parent);
 }

 private current(): Context {
  if (this.poison) throw this.poison;
  const context = this.storage.getStore();
  if (!context || !this.usable(context.scope)) throw new Error('Postgres KPI scope is closed.');
  return context;
 }

 private active(context: Context): Token {
  const token = context.token;
  if (!token || token.closing || context.scope.active !== token)
   throw new Error('Postgres KPI operation context is not active.');
  return token;
 }

 assertActive(): void {
  const token = this.active(this.current());
  if (token.child) throw this.fail('Parent operation overlaps an active child scope.');
 }

 private withPoison(error: unknown): unknown {
  if (!this.poison || Object.is(error, this.poison)) return error;
  // Never attach an existing error to the poison or mutate either error.
  return transactionFailure('Postgres KPI work and scope failed.', [error, this.poison]);
 }

 private scoped<T>(scope: Scope, work: () => Promise<T>): Promise<T> {
  const started = this.invoke({scope}, work, () => {
   scope.open = false;
   if (scope.active) this.fail('Scope closed with an active operation.');
  });
  const close = async (ok: boolean, value: T | unknown): Promise<T> => {
   scope.open = false;
   const pending = scope.active;
   let drained: SettlementResult | undefined;
   if (pending) {
    this.fail('Scope closed with an active operation.');
    drained = await pending.settlement.promise;
   }
   if (!ok) {
    const combined = drained && !drained.ok && !Object.is(value,drained.error)
     ? transactionFailure('Postgres KPI work and drained operation failed.',[value,drained.error]) : value;
    throw this.withPoison(combined);
   }
   if (drained && !drained.ok) throw this.withPoison(drained.error);
   if (this.poison) throw this.poison;
   return value as T;
  };
  return this.observe(started.then(value => close(true, value), error => close(false, error)));
 }

 runRoot<T>(work: () => Promise<T>): Promise<T> {
  if (this.rootStarted) return this.rejected(new Error('Postgres KPI root scope already started.'));
  this.rootStarted = true;
  if (this.poison) return this.rejected(this.poison);
  return this.scoped({open: true}, work);
 }

 runChild<T>(work: () => Promise<T>): Promise<T> {
  let parent: Scope;
  let token: Token;
  try {
   const context = this.current();
   parent = context.scope;
   token = this.active(context);
   if (token.child) throw this.fail('Concurrent child scopes are not allowed.');
  } catch (error) { return this.rejected(error); }

  const child: Child = {settlement: settlement()};
  token.child = child;
  const scope: Scope = {open: true, parent, parentToken: token, parentChild: child};
  const started = this.scoped(scope, work);
  const result = started.then(
   value => {
    if (token.child === child) token.child = undefined;
    child.settlement.resolve({ok: true});
    return value;
   },
   error => {
    if (token.child === child) token.child = undefined;
    child.settlement.resolve({ok: false, error});
    throw error;
   }
  );
  return this.observe(result);
 }

 operation<T>(work: () => Promise<T>): Promise<T> {
  let scope: Scope;
  try {
   const context = this.current();
   scope = context.scope;
   if (context.token) this.active(context);
   if (scope.active) throw this.fail('Concurrent operations are not allowed.');
  } catch (error) { return this.rejected(error); }

  const token: Token = {settlement: settlement(), closing: false};
  scope.active = token;
  const started = this.invoke({scope, token}, work, () => {
   token.closing = true;
   if (token.child) this.fail('Operation closed with an active child scope.');
  });
  const finish = async (ok: boolean, value: T | unknown): Promise<T> => {
   token.closing = true;
   let settled: SettlementResult = {ok: true};
   try {
    const child = token.child;
    let drained: SettlementResult | undefined;
    if (child) {
     this.fail('Operation closed with an active child scope.');
     drained = await child.settlement.promise;
    }
    if (!ok) {
     const combined = drained && !drained.ok && !Object.is(value,drained.error)
      ? transactionFailure('Postgres KPI operation and drained child failed.',[value,drained.error]) : value;
     throw this.withPoison(combined);
    }
    if (drained && !drained.ok) throw this.withPoison(drained.error);
    if (this.poison) throw this.poison;
    return value as T;
   } catch (error) {
    settled = {ok: false, error};
    throw error;
   } finally {
    if (scope.active === token) scope.active = undefined;
    token.settlement.resolve(settled);
   }
  };
  return this.observe(started.then(value => finish(true, value), error => finish(false, error)));
 }
}
