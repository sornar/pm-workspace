export interface RecoveryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function createBoundJournal<T extends { requestId: string }>(
  storage: RecoveryStorage,
  key: string,
  parse: (value: unknown) => T,
): {
  read(): T | null;
  persist(value: T): void;
  adopt(): T | null;
  settle(expected: T, receipt: unknown): void;
  settlement(): {envelope:T;receipt:unknown;stamp:string}|null;
  confirmSettlement(stamp:string):void;
} {
  const sideKey = "pm-journal-sidecar:v2:" + encodeURIComponent(key);
  let confirmedSettlement:string|null=null;

  type ObjectValue = Record<string, unknown>;
  type Snapshot =
    | { kind: "empty" }
    | { kind: "settled"; value:T; receipt:unknown; side:string }
    | {
        kind: "pending";
        legacy: boolean;
        envelopeJSON: string;
        value: T;
        primary: string | null;
        side: string | null;
      };

  function object(value: unknown): value is ObjectValue {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function fields(value: ObjectValue, expected: string[]): boolean {
    const actual = Object.keys(value).sort();
    const wanted = [...expected].sort();
    return actual.length === wanted.length && actual.every((k, i) => k === wanted[i]);
  }

  function decode(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error("Malformed journal JSON");
    }
  }

  function encode(value: unknown): string {
    let raw: string | undefined;
    try {
      raw = JSON.stringify(value);
    } catch {
      throw new Error("Journal value cannot be serialized");
    }
    if (raw === undefined) throw new Error("Journal value cannot be serialized");
    return raw;
  }

  // Reject values whose JSON representation would silently change the original.
  function jsonValue(value: unknown, ancestors = new Set<object>()): void {
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error("Non-JSON value");
      return;
    }
    if (typeof value !== "object") throw new Error("Non-JSON value");
    if (ancestors.has(value)) throw new Error("Cyclic journal value");
    ancestors.add(value);

    if (Array.isArray(value)) {
      const keys = Reflect.ownKeys(value);
      if (keys.length !== value.length + 1 || !keys.includes("length")) {
        throw new Error("Non-JSON array");
      }
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
          throw new Error("Non-JSON array");
        }
        jsonValue(descriptor.value, ancestors);
      }
    } else {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error("Non-JSON object");
      }
      for (const name of Reflect.ownKeys(value)) {
        if (typeof name !== "string") throw new Error("Non-JSON object");
        const descriptor = Object.getOwnPropertyDescriptor(value, name)!;
        if (!descriptor.enumerable || !("value" in descriptor)) {
          throw new Error("Non-JSON object");
        }
        jsonValue(descriptor.value, ancestors);
      }
    }
    ancestors.delete(value);
  }

  function envelope(raw: string): T {
    const original = decode(raw);
    if (!object(original) || typeof original.requestId !== "string") {
      throw new Error("Invalid journal envelope");
    }
    // The callback receives a separate copy; its result is not used as the
    // stored representation, even if the callback normalizes its input.
    parse(decode(raw));
    return original as T;
  }

  function serializeEnvelope(value: T): string {
    jsonValue(value);
    const raw = encode(value);
    envelope(raw);
    return raw;
  }

  function receiptObject(value: unknown, requestId: string): asserts value is ObjectValue {
    if (
      !object(value) ||
      value.requestId !== requestId ||
      (value.status !== "completed" && value.status !== "rejected") ||
      typeof value.actorId !== "string" ||
      value.actorId.length === 0 ||
      typeof value.workspaceId !== "string" ||
      value.workspaceId.length === 0 ||
      typeof value.commandHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.commandHash)
    ) {
      throw new Error("Invalid journal receipt");
    }
  }

  function writeVerified(target: string, raw: string): void {
    storage.setItem(target, raw);
    if (storage.getItem(target) !== raw) throw new Error("Journal write not verified");
  }

  function pendingSide(raw: string): string {
    return encode({ version: 3, state: "pending", envelopeJSON: raw });
  }

  function inspect(): Snapshot {
    const primary = storage.getItem(key);
    const side = storage.getItem(sideKey);
    const primaryValue = primary === null ? null : envelope(primary);

    if (side === null) {
      return primary === null
        ? { kind: "empty" }
        : { kind: "pending", legacy: true, envelopeJSON: primary, value: primaryValue!, primary, side };
    }

    const record = decode(side);
    if (!object(record)) throw new Error("Invalid sidecar");

    if (record.version === 2) {
      if (
        (record.state === "shape-acknowledged" || record.state === "first-rejected") &&
        fields(record, ["version", "state", "requestId"]) &&
        typeof record.requestId === "string"
      ) {
        throw new Error("Unresolved legacy marker");
      }
      if (
        record.state !== "pending" ||
        !fields(record, ["version", "state", "envelope"]) ||
        !object(record.envelope)
      ) {
        throw new Error("Invalid legacy sidecar");
      }
      const sideEnvelope = encode(record.envelope);
      const sideValue = envelope(sideEnvelope);
      if (primary !== null && encode(decode(primary)) !== encode(record.envelope)) {
        throw new Error("Legacy journal copies disagree");
      }
      return {
        kind: "pending",
        legacy: true,
        envelopeJSON: primary ?? sideEnvelope,
        value: primaryValue ?? sideValue,
        primary,
        side,
      };
    }

    if (record.version !== 3 || typeof record.envelopeJSON !== "string") {
      throw new Error("Invalid sidecar");
    }
    const value = envelope(record.envelopeJSON);
    if (record.state === "pending" && fields(record, ["version", "state", "envelopeJSON"])) {
      if (primary !== null && primary !== record.envelopeJSON) {
        throw new Error("Journal copies disagree");
      }
      return {
        kind: "pending",
        legacy: false,
        envelopeJSON: record.envelopeJSON,
        value,
        primary,
        side,
      };
    }
    if (record.state === "settled" && fields(record, ["version", "state", "envelopeJSON", "receipt"])) {
      receiptObject(record.receipt, value.requestId);
      if (primary !== null) throw new Error("Settled sidecar with primary");
      return { kind: "settled", value, receipt:record.receipt, side };
    }
    throw new Error("Invalid sidecar");
  }

  function read(): T | null {
    const snapshot = inspect();
    return snapshot.kind === "pending" ? snapshot.value : null;
  }

  function adopt(): T | null {
    const snapshot = inspect();
    if (snapshot.kind !== "pending") return null;

    if (snapshot.legacy) {
      writeVerified(sideKey, pendingSide(snapshot.envelopeJSON));
    }
    if (storage.getItem(key) !== snapshot.primary) throw new Error("Primary changed during adoption");
    if (snapshot.primary === null) {
      writeVerified(key, snapshot.envelopeJSON);
    }
    const verified = inspect();
    if (
      verified.kind !== "pending" ||
      verified.legacy ||
      verified.primary !== snapshot.envelopeJSON ||
      verified.envelopeJSON !== snapshot.envelopeJSON
    ) {
      throw new Error("Journal adoption not verified");
    }
    return verified.value;
  }

  function persist(value: T): void {
    const snapshot = inspect();
    const raw = serializeEnvelope(value);
    if(snapshot.kind === "settled" && snapshot.side !== confirmedSettlement) {
      throw new Error("Stored settlement requires verification before a new request");
    }
    if (snapshot.kind === "pending") {
      if (encode(decode(snapshot.envelopeJSON)) !== encode(decode(raw))) {
        throw new Error("A different request is pending");
      }
      if (snapshot.legacy) throw new Error("Adopt the legacy request first");
    }
    // Preserve an existing exact representation, including legacy whitespace.
    const pending = snapshot.kind === "pending" ? snapshot.envelopeJSON : raw;
    writeVerified(sideKey, pendingSide(pending));
    const expectedPrimary = snapshot.kind === "pending" ? snapshot.primary : null;
    if (storage.getItem(key) !== expectedPrimary) throw new Error("Primary changed during persistence");
    writeVerified(key, pending);
    const verified = inspect();
    if (verified.kind !== "pending" || verified.legacy || verified.primary !== pending) {
      throw new Error("Journal persistence not verified");
    }
  }

  function settle(expected: T, receipt: unknown): void {
    const snapshot = inspect();
    const expectedJSON = serializeEnvelope(expected);
    if (
      snapshot.kind !== "pending" ||
      snapshot.legacy ||
      snapshot.primary === null ||
      snapshot.side === null ||
      encode(decode(expectedJSON)) !== encode(decode(snapshot.envelopeJSON))
    ) {
      throw new Error("Expected pending journal copies are unavailable");
    }

    receiptObject(receipt, snapshot.value.requestId);
    jsonValue(receipt);
    const receiptCopy = decode(encode(receipt));
    receiptObject(receiptCopy, snapshot.value.requestId);
    const settled = encode({
      version: 3,
      state: "settled",
      envelopeJSON: snapshot.envelopeJSON,
      receipt: receiptCopy,
    });

    // Verify both exact copies immediately before deleting the primary.
    if (
      storage.getItem(sideKey) !== snapshot.side ||
      storage.getItem(key) !== snapshot.envelopeJSON
    ) {
      throw new Error("Journal copies changed");
    }
    storage.removeItem(key);
    if (storage.getItem(key) !== null) throw new Error("Primary deletion not verified");
    if (storage.getItem(sideKey) !== snapshot.side) throw new Error("Pending sidecar changed");
    writeVerified(sideKey, settled);
    if (inspect().kind !== "settled") throw new Error("Settlement not verified");
    confirmedSettlement=settled;
  }

  function settlement():{envelope:T;receipt:unknown;stamp:string}|null {
    const snapshot=inspect();
    return snapshot.kind==='settled'?{envelope:structuredClone(snapshot.value),receipt:structuredClone(snapshot.receipt),stamp:snapshot.side}:null;
  }
  function confirmSettlement(stamp:string):void {
    const snapshot=inspect();
    if(snapshot.kind!=='settled'||snapshot.side!==stamp)throw new Error('Stored settlement changed');
    confirmedSettlement=stamp;
  }

  return { read, persist, adopt, settle, settlement, confirmSettlement };
}

/*
 * The caller must hold an owner-scoped Web Lock and verify receipt authority,
 * actor, workspace, request ID, command digest, and result before settlement.
 * Storage and Web Locks do not protect against eviction, non-cooperating
 * contexts, malicious storage writers, or failures that destroy the pending copy.
 */
