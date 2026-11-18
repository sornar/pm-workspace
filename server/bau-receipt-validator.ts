export type BauAction = "SAVE" | "STATE" | "THIS" | "SKIP" | "FUTURE" | "CONFIRM";

export type BauBinding = {
  version: 1;
  commandHash: string;
};

export type BauRejection =
  | { code: "VALIDATION"; status: 400 }
  | { code: "CONFLICT"; status: 409 };

export type BauReceipt =
  | {
      hash: string;
      action: BauAction;
      scheduleId: string;
      result: object;
      binding?: never;
      rejection?: never;
    }
  | {
      hash: string;
      action: BauAction;
      scheduleId: string;
      binding: BauBinding;
      result: object;
      rejection?: never;
    }
  | {
      hash: string;
      action: BauAction;
      scheduleId: string;
      binding: BauBinding;
      rejection: BauRejection;
      result?: never;
    };

export function eligibleBauRejection(
  code: unknown,
  status: unknown
): BauRejection | null {
  if (code === "VALIDATION" && status === 400) {
    return { code, status };
  }
  if (code === "CONFLICT" && status === 409) {
    return { code, status };
  }
  return null;
}

function fields(value: unknown, names: string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some(k => typeof k !== "string" || !names.includes(k))) {
    return null;
  }

  const result: Record<string, unknown> = Object.create(null);
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return null;
    }
    result[name] = descriptor.value;
  }
  return result;
}

function checkReceipt(value: unknown): asserts value is BauReceipt {
  const legacy = fields(value, ["hash", "action", "scheduleId", "result"]);
  const success = fields(value, ["hash", "action", "scheduleId", "binding", "result"]);
  const rejected = fields(value, ["hash", "action", "scheduleId", "binding", "rejection"]);
  const record = legacy ?? success ?? rejected;

  if (
    !record ||
    typeof record.hash !== "string" ||
    !/^[0-9a-f]{64}$/.test(record.hash) ||
    typeof record.action !== "string" ||
    !["SAVE", "STATE", "THIS", "SKIP", "FUTURE", "CONFIRM"].includes(record.action) ||
    typeof record.scheduleId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(record.scheduleId)
  ) {
    throw new Error("RECEIPT_CORRUPT");
  }

  if (success || rejected) {
    const binding = fields(record.binding, ["version", "commandHash"]);
    if (
      !binding ||
      binding.version !== 1 ||
      typeof binding.commandHash !== "string" ||
      !/^[0-9a-f]{64}$/.test(binding.commandHash)
    ) {
      throw new Error("RECEIPT_CORRUPT");
    }
  }

  if (rejected) {
    const rejection = fields(record.rejection, ["code", "status"]);
    if (!rejection || !eligibleBauRejection(rejection.code, rejection.status)) {
      throw new Error("RECEIPT_CORRUPT");
    }
  } else if (record.result === null || typeof record.result !== "object") {
    throw new Error("RECEIPT_CORRUPT");
  }
}

export function validateBauReceipt(value: unknown): BauReceipt {
  try {
    checkReceipt(value);
    const clone: unknown = structuredClone(value);
    checkReceipt(clone);
    return clone;
  } catch {
    throw new Error("RECEIPT_CORRUPT");
  }
}
