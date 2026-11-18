export type BoundReceipt =
  | {
      status: "completed";
      actorId: string;
      workspaceId: string;
      requestId: string;
      bindingVersion: 1;
      commandHash: string;
      result: unknown;
    }
  | {
      status: "rejected";
      actorId: string;
      workspaceId: string;
      requestId: string;
      bindingVersion: 1;
      commandHash: string;
      error: { code: string; status: number };
    };

export type VerifyBoundReceiptInput<T extends { requestId: string }, R> = {
  owner: { actorId: string; workspaceId: string };
  envelope: T;
  service: string;
  receipt: unknown;
  digest: (service: string, envelope: T) => Promise<string>;
  verifyResult: (value: unknown, envelope: T) => R;
  verifyRejection: (
    code: unknown,
    status: unknown
  ) => { code: string; status: number } | null;
};

export type VerifiedBoundReceipt<R> =
  | { kind: "completed"; result: R; receipt: BoundReceipt }
  | {
      kind: "rejected";
      error: { code: string; status: number };
      receipt: BoundReceipt;
    };

function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error("Invalid receipt object");
  }

  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    throw new Error("Invalid receipt fields");
  }

  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new Error("Invalid receipt field");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function parseReceipt(value: unknown): BoundReceipt {
  if (value === null || typeof value !== "object") {
    throw new Error("Invalid receipt");
  }
  const statusDescriptor = Object.getOwnPropertyDescriptor(value, "status");
  if (!statusDescriptor || !("value" in statusDescriptor)) {
    throw new Error("Invalid receipt status");
  }
  const status = statusDescriptor.value;
  if (status !== "completed" && status !== "rejected") {
    throw new Error("Unsupported receipt status");
  }

  const data = fields(value, [
    "status",
    "actorId",
    "workspaceId",
    "requestId",
    "bindingVersion",
    "commandHash",
    status === "completed" ? "result" : "error",
  ]);
  if (
    data.status !== status ||
    typeof data.actorId !== "string" ||
    typeof data.workspaceId !== "string" ||
    typeof data.requestId !== "string" ||
    data.bindingVersion !== 1 ||
    typeof data.commandHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(data.commandHash)
  ) {
    throw new Error("Invalid receipt binding");
  }

  const binding = {
    actorId: data.actorId,
    workspaceId: data.workspaceId,
    requestId: data.requestId,
    bindingVersion: 1 as const,
    commandHash: data.commandHash,
  };
  if (status === "completed") {
    return { status, ...binding, result: data.result };
  }

  const error = fields(data.error, ["code", "status"]);
  if (typeof error.code !== "string" || typeof error.status !== "number") {
    throw new Error("Invalid rejection");
  }
  return { status, ...binding, error: { code: error.code, status: error.status } };
}

/**
 * The caller must obtain the receipt over its verified authenticated server
 * channel and maintain the owner-scoped journal and lock.
 */
export async function verifyBoundReceipt<
  T extends { requestId: string },
  R
>(input: VerifyBoundReceiptInput<T, R>): Promise<VerifiedBoundReceipt<R>> {
  if (
    !input ||
    !input.owner ||
    typeof input.owner.actorId !== "string" ||
    input.owner.actorId.trim().length === 0 ||
    typeof input.owner.workspaceId !== "string" ||
    input.owner.workspaceId.trim().length === 0 ||
    !input.envelope ||
    typeof input.envelope.requestId !== "string" || input.envelope.requestId.trim().length === 0 ||
    typeof input.service !== "string" || input.service.trim().length === 0 ||
    typeof input.digest !== "function" ||
    typeof input.verifyResult !== "function" ||
    typeof input.verifyRejection !== "function"
  ) {
    throw new Error("Missing authority input");
  }

  const { actorId, workspaceId } = input.owner;
  const { envelope, service, digest, verifyResult, verifyRejection } = input;
  const requestId = envelope.requestId;
  const original = parseReceipt(input.receipt);
  const receipt = structuredClone(input.receipt);
  const parsed = parseReceipt(receipt);

  if (
    original.status !== parsed.status ||
    original.actorId !== parsed.actorId ||
    original.workspaceId !== parsed.workspaceId ||
    original.requestId !== parsed.requestId ||
    original.commandHash !== parsed.commandHash ||
    (original.status === "rejected" &&
      parsed.status === "rejected" &&
      (!Object.is(original.error.code, parsed.error.code) ||
        !Object.is(original.error.status, parsed.error.status))) ||
    parsed.actorId !== actorId ||
    parsed.workspaceId !== workspaceId ||
    parsed.requestId !== requestId
  ) {
    throw new Error("Receipt binding mismatch");
  }

  const commandHash = await digest(service, envelope);
  if (commandHash !== parsed.commandHash) {
    throw new Error("Command digest mismatch");
  }

  if (parsed.status === "completed") {
    const workingReceipt = structuredClone(parsed);
    const result = verifyResult(workingReceipt.result, envelope);
    return { kind: "completed", result, receipt: receipt as BoundReceipt };
  }

  const verified = verifyRejection(parsed.error.code, parsed.error.status);
  if (
    verified === null ||
    typeof verified !== "object" ||
    typeof verified.code !== "string" ||
    typeof verified.status !== "number" ||
    !Object.is(verified.code, parsed.error.code) ||
    !Object.is(verified.status, parsed.error.status)
  ) {
    throw new Error("Invalid terminal rejection");
  }
  return {
    kind: "rejected",
    error: { code: verified.code, status: verified.status },
    receipt: receipt as BoundReceipt,
  };
}
