import {AsyncLocalStorage} from 'node:async_hooks';
import {transactionFailure} from '../../server/postgres-failed-transaction.ts';

type Token = {childActive: boolean; queryPending: boolean};
type Scope = {
  open: boolean;
  active?: Token;
  parent?: Scope;
  parentToken?: Token;
};
type Context = {scope: Scope; token?: Token};

export class KpiTransactionLifecycle {
  private readonly storage = new AsyncLocalStorage<Context>();
  private readonly diagnostics: unknown[] = [];
  private readonly failOuter: (error: unknown) => void;
  private poison?: Error;
  private rootStarted = false;

  constructor(failOuter: (error: unknown) => void) {
    this.failOuter = failOuter;
  }

  get poisoned(): boolean { return this.poison !== undefined; }

  get error(): Error {
    if (!this.poison) throw new Error('Transaction guard is not poisoned.');
    return this.poison;
  }

  fail(...errors: unknown[]): Error {
    if (!this.poison) {
      const poison = transactionFailure('KPI transaction lifecycle failed.', this.diagnostics);
      this.poison = poison;
      for (const error of errors) if (error !== poison) this.diagnostics.push(error);
      try { this.failOuter(poison); }
      catch (error) { if (error !== poison) this.diagnostics.push(error); }
    } else {
      for (const error of errors) if (error !== this.poison) this.diagnostics.push(error);
    }
    return this.poison;
  }

  private observe<T>(promise: Promise<T>): Promise<T> {
    void promise.catch(() => {});
    return promise;
  }

  private rejected<T>(error: unknown): Promise<T> {
    return this.observe(Promise.reject<T>(error));
  }

  private usable(scope: Scope): boolean {
    if (!scope.open) return false;
    if (!scope.parent) return true;
    return !!scope.parentToken && scope.parentToken.childActive &&
      scope.parent.active === scope.parentToken && this.usable(scope.parent);
  }

  private current(): Context {
    if (this.poison) throw this.poison;
    const context = this.storage.getStore();
    if (!context || !this.usable(context.scope)) {
      throw new Error('No open KPI transaction scope.');
    }
    return context;
  }

  private scoped<T>(scope: Scope, work: () => Promise<T>): Promise<T> {
    let started: Promise<T>;
    try {
      started = Promise.resolve(this.storage.run({scope}, work));
    } catch (error) {
      started = Promise.reject(error);
    }
    const result = started.then(
      value => {
        scope.open = false;
        if (scope.active) this.fail(new Error('Scope closed with pending operation.'));
        if (this.poison) throw this.poison;
        return value;
      },
      error => {
        scope.open = false;
        if (scope.active) this.fail(new Error('Scope closed with pending operation.'), error);
        else if (this.poison) this.fail(error);
        throw error;
      }
    );
    return this.observe(result);
  }

  runRoot<T>(work: () => Promise<T>): Promise<T> {
    if (this.rootStarted) return this.rejected(new Error('Root scope already started.'));
    this.rootStarted = true;
    if (this.poison) return this.rejected(this.poison);
    return this.scoped({open: true}, work);
  }

  runChild<T>(work: () => Promise<T>): Promise<T> {
    let scope: Scope;
    let token: Token;
    try {
      const context = this.current();
      scope = context.scope;
      if (!context.token || scope.active !== context.token) {
        throw new Error('Child scope requires an active parent operation.');
      }
      token = context.token;
      if (token.childActive || token.queryPending) {
        throw this.fail(new Error('Child scope overlaps parent work.'));
      }
      token.childActive = true;
    } catch (error) {
      return this.rejected(error);
    }
    const child = this.scoped({open: true, parent: scope, parentToken: token}, work);
    const result = child.then(
      value => { token.childActive = false; return value; },
      error => { token.childActive = false; throw error; }
    );
    return this.observe(result);
  }

  operation<T>(work: () => Promise<T>): Promise<T> {
    let scope: Scope;
    try {
      const context = this.current();
      scope = context.scope;
      if (context.token && scope.active !== context.token) {
        throw this.fail(new Error('Stale operation context.'));
      }
      if (scope.active) throw this.fail(new Error('Overlapping KPI operations.'));
    } catch (error) {
      return this.rejected(error);
    }

    const token: Token = {childActive: false, queryPending: false};
    scope.active = token;
    let started: Promise<T>;
    try {
      started = Promise.resolve(this.storage.run({scope, token}, work));
    } catch (error) {
      started = Promise.reject(error);
    }
    const result = started.then(
      value => {
        if (scope.active === token) scope.active = undefined;
        if (token.childActive) this.fail(new Error('Operation settled with a pending child scope.'));
        if (token.queryPending) this.fail(new Error('Operation settled with a pending query.'));
        if (this.poison) throw this.poison;
        return value;
      },
      error => {
        if (scope.active === token) scope.active = undefined;
        if (token.childActive) this.fail(new Error('Operation settled with a pending child scope.'));
        if (token.queryPending) this.fail(new Error('Operation settled with a pending query.'));
        if (this.poison) this.fail(error);
        throw error;
      }
    );
    return this.observe(result);
  }

  query<T>(work: () => Promise<T>): Promise<T> {
    let token: Token;
    try {
      const context = this.current();
      if (!context.token || context.scope.active !== context.token) {
        throw new Error('Query requires an active tracked operation.');
      }
      token = context.token;
      if (token.childActive) throw this.fail(new Error('Parent query overlaps a child scope.'));
      if (token.queryPending) throw this.fail(new Error('Overlapping KPI queries.'));
      token.queryPending = true;
    } catch (error) {
      return this.rejected(error);
    }

    let started: Promise<T>;
    try { started = Promise.resolve(work()); }
    catch (error) { started = Promise.reject(error); }
    const result = started.then(
      value => {
        token.queryPending = false;
        if (this.poison) throw this.poison;
        return value;
      },
      error => {
        token.queryPending = false;
        if (error instanceof Error && error.message === 'Query read timeout') this.fail(error);
        else if (this.poison) this.fail(error);
        throw error;
      }
    );
    return this.observe(result);
  }
}
