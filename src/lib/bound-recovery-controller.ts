type BoundPorts<T extends { requestId: string }, R> = {
  key: string;
  owns(): boolean;
  lock?<V>(key: string, work: () => Promise<V>): Promise<V>;
  parse(value: T): T;
  send(envelope: T, csrf: string): Promise<unknown>;
  outcome(envelope: T): Promise<unknown>;
  digest(envelope: T): Promise<string>;
  verify(receipt: unknown, envelope: T): Promise<
    | { kind: "completed"; result: R; receipt: unknown }
    | {
        kind: "rejected";
        error: { code: string; status: number };
        receipt: unknown;
      }
  >;
  isUnfinished(value: unknown, envelope: T): boolean;
  rejectedError(error: { code: string; status: number }): Error;
  unknownError(): Error;
  journal: {
    read(): T | null;
    adopt(): T | null;
    persist(envelope: T): void;
    settle(envelope: T, receipt: unknown): void;
    settlement(): { envelope: T; receipt: unknown; stamp: string } | null;
    confirmSettlement(stamp: string): void;
  };
};

export function createBoundRecovery<T extends { requestId: string }, R>(
  ports: BoundPorts<T, R>
) {
  const clone = <V>(value: V): V => structuredClone(value);

  function assertOwner(): void {
    if (!ports.owns()) throw new Error("Owner changed");
  }

  // Check ownership both before and after each asynchronous operation.
  function step<V>(work: () => Promise<V>): Promise<V> {
    return Promise.resolve()
      .then(() => {
        assertOwner();
        return work();
      })
      .then(
        value => {
          assertOwner();
          return value;
        },
        error => {
          assertOwner();
          throw error;
        }
      );
  }

  function locked<V>(work: () => Promise<V>): Promise<V> {
    return Promise.resolve().then(() => {
      assertOwner();
      const lock = ports.lock;
      if (!lock) throw new Error("Owner lock required");
      return step(() =>
        lock(ports.key, () => {
          assertOwner();
          return work();
        })
      );
    });
  }

  function hash(envelope: T): Promise<string> {
    return step(() => ports.digest(clone(envelope))).then(value => {
      assertOwner();
      if (!/^[0-9a-f]{64}$/.test(value)) {
        throw new Error("Invalid digest");
      }
      return value;
    });
  }

  function loadPending(): Promise<T | null> {
    assertOwner();
    const read = ports.journal.read();
    const adopted = ports.journal.adopt();
    const first = read === null ? null : clone(read);
    const second = adopted === null ? null : clone(adopted);

    if (first === null && second === null) return Promise.resolve(null);
    if (first === null || second === null || JSON.stringify(first)!==JSON.stringify(second)) {
      throw ports.unknownError();
    }

    return hash(first).then(firstHash => {
      assertOwner();
      return hash(second).then(secondHash => {
        assertOwner();
        if (firstHash !== secondHash) throw ports.unknownError();
        return second;
      });
    });
  }

  type ReviewedSettlement =
    | { envelope: T; status: "completed"; result: R }
    | { envelope: T; status: "rejected"; error: { code: string; status: number } };

  async function confirmPriorSettlement(): Promise<ReviewedSettlement | null> {
    assertOwner();
    const stored = ports.journal.settlement();
    if (stored === null) return null;

    const envelope = clone(stored.envelope);
    const stamp = stored.stamp;
    const verified=await step(()=>ports.verify(stored.receipt,clone(envelope)));
    const currentOutcome=await step(()=>ports.outcome(clone(envelope)));
    const currentVerified=await step(()=>ports.verify(currentOutcome,clone(envelope)));
    const canonical=(value:unknown)=>JSON.stringify(value,(_key,item:unknown)=>
      item&&typeof item==='object'&&!Array.isArray(item)
        ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,(item as Record<string,unknown>)[key]])):item);
    if(verified.kind!==currentVerified.kind||canonical(verified.receipt)!==canonical(currentVerified.receipt))throw ports.unknownError();
    assertOwner();
    const current = ports.journal.settlement();
    if (current === null || current.stamp !== stamp) throw ports.unknownError();
    ports.journal.confirmSettlement(stamp);
    return currentVerified.kind === "completed"
      ? { envelope: clone(envelope), status: "completed", result: clone(currentVerified.result) }
      : { envelope: clone(envelope), status: "rejected", error: clone(currentVerified.error) };
  }

  type Checked =
    | { status: "unfinished" }
    | { status: "completed"; result: R };

  function checkEnvelope(envelope: T): Promise<Checked> {
    return step(() => ports.outcome(clone(envelope)))
      .then(
        value => {
          assertOwner();
          return value;
        },
        () => {
          assertOwner();
          throw ports.unknownError();
        }
      )
      .then(value => {
        assertOwner();
        let unfinished: boolean;
        try {
          unfinished = ports.isUnfinished(value, clone(envelope));
        } catch {
          throw ports.unknownError();
        }
        assertOwner();
        if (unfinished) return { status: "unfinished" } as const;

        return step(() => ports.verify(value, clone(envelope)))
          .then(
            verified => {
              assertOwner();
              return verified;
            },
            () => {
              assertOwner();
              throw ports.unknownError();
            }
          )
          .then(verified => {
            assertOwner();
            if (verified.kind === "completed") {
              ports.journal.settle(clone(envelope), verified.receipt);
              return { status: "completed", result: verified.result } as const;
            }
            if (verified.kind === "rejected") {
              ports.journal.settle(clone(envelope), verified.receipt);
              throw ports.rejectedError(verified.error);
            }
            throw ports.unknownError();
          });
      });
  }

  function post(envelope: T, csrf: string): Promise<R> {
    let dispatched=false;
    return hash(envelope).then(() => {
      assertOwner();
      return step(() => {
        const current=ports.journal.read();
        if(current===null||JSON.stringify(current)!==JSON.stringify(envelope))throw ports.unknownError();
        const adopted=ports.journal.adopt();
        if(adopted===null||JSON.stringify(adopted)!==JSON.stringify(envelope))throw ports.unknownError();
        dispatched=true;
        return ports.send(clone(envelope), csrf);
      }).then(
        () => {
          assertOwner();
          return checkEnvelope(envelope);
        },
        error => {
          assertOwner();
          if (
            !dispatched || error === null ||
            (typeof error !== "object" && typeof error !== "function") ||
            (error as { outcome?: unknown }).outcome !== "rejected"
          ) {
            throw error;
          }
          return checkEnvelope(envelope);
        }
      );
    }).then(checked => {
      assertOwner();
      if (checked.status === "unfinished") throw ports.unknownError();
      return checked.result;
    });
  }

  return {
    pending(): T | null {
      assertOwner();
      const envelope = ports.journal.read();
      return envelope === null ? null : clone(envelope);
    },

    // A stored receipt is only a hint until current authorization and its exact
    // envelope have been checked again while holding the journal lock.
    reviewSettlement(): Promise<ReviewedSettlement | null> {
      return locked(() => {
        assertOwner();
        if (ports.journal.read() !== null) throw ports.unknownError();
        return confirmPriorSettlement();
      });
    },

    write(value: T, csrf: string): Promise<R> {
      return locked(() =>
        loadPending().then(pending => {
          assertOwner();
          if (pending !== null) throw ports.unknownError();
          return confirmPriorSettlement().then(() => {
            assertOwner();
            return loadPending().then(current => {
              assertOwner();
              if (current !== null) throw ports.unknownError();
              const envelope = clone(ports.parse(clone(value)));
              assertOwner();
              return hash(envelope).then(() => {
                assertOwner();
                ports.journal.persist(clone(envelope));
                assertOwner();
                return post(envelope, csrf);
              });
            });
          });
        })
      );
    },

    check(): Promise<Checked> {
      return locked(() =>
        loadPending().then(envelope => {
          assertOwner();
          if (envelope === null) return {status:'unfinished'} as const;
          return checkEnvelope(envelope);
        })
      );
    },

    retry(csrf: string): Promise<R> {
      return locked(() =>
        loadPending().then(envelope => {
          assertOwner();
          if (envelope === null) throw ports.unknownError();
          return checkEnvelope(envelope).then(checked => {
            assertOwner();
            if (checked.status === "completed") return checked.result;
            return post(envelope, csrf);
          });
        })
      );
    }
  };
}
