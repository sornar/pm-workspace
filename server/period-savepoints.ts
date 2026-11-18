export type SavepointResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown };

export function memorySavepoint<S>(
  read: () => S,
  restore: (snapshot: S) => void
): <T>(work: () => Promise<T>) => Promise<SavepointResult<T>> {
  let active = false;

  return async function <T>(
    work: () => Promise<T>
  ): Promise<SavepointResult<T>> {
    if (active) throw new Error("Nested savepoints are not allowed");
    active = true;

    try {
      const snapshot = structuredClone(read());
      try {
        return { ok: true, value: await work() };
      } catch (error) {
        restore(snapshot);
        return { ok: false, error };
      }
    } finally {
      active = false;
    }
  };
}

export function postgresSavepoint(
  query: (sql: string) => Promise<unknown>,
  onCleanupFailure?: (error: unknown) => void,
  name: 'period_command_work' | 'wr1_fte' | 'kpi_command_work' | 'kpi_put' = 'period_command_work'
): <T>(work: () => Promise<T>) => Promise<SavepointResult<T>> {
  if (name !== 'period_command_work' && name !== 'wr1_fte' && name !== 'kpi_command_work' && name !== 'kpi_put') throw new Error('Invalid savepoint name');
  const statements = name === 'wr1_fte'
    ? { setup: 'savepoint wr1_fte', rollback: 'rollback to savepoint wr1_fte', release: 'release savepoint wr1_fte' }
    : name === 'kpi_command_work'
    ? { setup: 'savepoint kpi_command_work', rollback: 'rollback to savepoint kpi_command_work', release: 'release savepoint kpi_command_work' }
    : name === 'kpi_put'
    ? { setup: 'savepoint kpi_put', rollback: 'rollback to savepoint kpi_put', release: 'release savepoint kpi_put' }
    : { setup: 'savepoint period_command_work', rollback: 'rollback to savepoint period_command_work', release: 'release savepoint period_command_work' };
  let active = false;
  let poisoned = false;
  let poison: unknown;

  function fail(message: string, errors: unknown[]): never {
    const failure = new Error(message);
    Object.defineProperty(failure, 'transactionErrors', { value: errors, enumerable: false });
    poisoned = true;
    poison = failure;
    try {
      onCleanupFailure?.(failure);
    } catch (signalError) {
      const combined = new Error(message);
      Object.defineProperty(combined, 'transactionErrors', { value: [failure, signalError], enumerable: false });
      poison = combined;
      throw combined;
    }
    throw failure;
  }

  return async function <T>(
    work: () => Promise<T>
  ): Promise<SavepointResult<T>> {
    if (active) throw new Error("Nested savepoints are not allowed");
    if (poisoned) throw poison;
    active = true;

    try {
      try {
        await query(statements.setup);
      } catch (error) {
        return fail("Savepoint setup failed.", [error]);
      }

      let value: T;
      try {
        value = await work();
      } catch (error) {
        try {
          await query(statements.rollback);
          await query(statements.release);
        } catch (cleanupError) {
          return fail("Savepoint rollback or release failed.", [error, cleanupError]);
        }
        return { ok: false, error };
      }

      try {
        await query(statements.release);
      } catch (error) {
        return fail("Savepoint release failed.", [error]);
      }
      return { ok: true, value };
    } finally {
      active = false;
    }
  };
}
