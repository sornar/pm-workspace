export type PeriodAction =
  | "CREATE_KPI_CYCLE"
  | "SAVE_KPI_MEASUREMENT"
  | "SUBMIT_KPI_CYCLE"
  | "REVIEW_KPI_MEASUREMENT"
  | "RETURN_KPI_CYCLE"
  | "EXCLUDE_KPI_NO_ACTIVITY"
  | "CLOSE_KPI_CYCLE"
  | "REQUEST_KPI_AMENDMENT"
  | "DECIDE_KPI_AMENDMENT";

export type PeriodResult = { id: string; version: number };
export type PeriodBinding = { version: 1; commandHash: string };
export type PeriodRejection =
  | { code: "VALIDATION"; status: 400 }
  | { code: "CONFLICT"; status: 409 }
  | { code: "INVALID_STATE"; status: 409 };

type ReceiptBase = {
  hash: string;
  action: PeriodAction;
  cycleId: string;
};

export type PeriodReceipt = ReceiptBase &
  (
    | { result: PeriodResult; binding?: never; rejection?: never }
    | { result: PeriodResult; binding: PeriodBinding; rejection?: never }
    | { binding: PeriodBinding; rejection: PeriodRejection; result?: never }
  );

export function eligiblePeriodRejection(
  code: unknown,
  status: unknown
): PeriodRejection | null {
  if (code === "VALIDATION" && status === 400)
    return { code: "VALIDATION", status: 400 };
  if (code === "CONFLICT" && status === 409)
    return { code: "CONFLICT", status: 409 };
  if (code === "INVALID_STATE" && status === 409)
    return { code: "INVALID_STATE", status: 409 };
  return null;
}

const actions = new Set<string>([
  "CREATE_KPI_CYCLE",
  "SAVE_KPI_MEASUREMENT",
  "SUBMIT_KPI_CYCLE",
  "REVIEW_KPI_MEASUREMENT",
  "RETURN_KPI_CYCLE",
  "EXCLUDE_KPI_NO_ACTIVITY",
  "CLOSE_KPI_CYCLE",
  "REQUEST_KPI_AMENDMENT",
  "DECIDE_KPI_AMENDMENT",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}(?![\s\S])/.test(value);
}

function isBinding(value: unknown): value is PeriodBinding {
  return (
    isRecord(value) &&
    hasKeys(value, ["version", "commandHash"]) &&
    value.version === 1 &&
    isHash(value.commandHash)
  );
}

function isResult(value: unknown, cycleId: string): value is PeriodResult {
  return (
    isRecord(value) &&
    hasKeys(value, ["id", "version"]) &&
    value.id === cycleId &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 0
  );
}

function isRejection(value: unknown): value is PeriodRejection {
  return (
    isRecord(value) &&
    hasKeys(value, ["code", "status"]) &&
    eligiblePeriodRejection(value.code, value.status) !== null
  );
}

function isReceipt(value: unknown): value is PeriodReceipt {
  if (
    !isRecord(value) ||
    !isHash(value.hash) ||
    typeof value.action !== "string" ||
    !actions.has(value.action) ||
    typeof value.cycleId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(value.cycleId)
  ) {
    return false;
  }

  if (hasKeys(value, ["hash", "action", "cycleId", "result"])) {
    return isResult(value.result, value.cycleId);
  }
  if (hasKeys(value, ["hash", "action", "cycleId", "binding", "result"])) {
    return isBinding(value.binding) && isResult(value.result, value.cycleId);
  }
  if (hasKeys(value, ["hash", "action", "cycleId", "binding", "rejection"])) {
    return isBinding(value.binding) && isRejection(value.rejection);
  }
  return false;
}

export function validatePeriodReceipt(value: unknown): PeriodReceipt {
  try {
    if (!isReceipt(value)) throw new Error();
    const copy: unknown = structuredClone(value);
    if (!isReceipt(copy)) throw new Error();
    return copy;
  } catch {
    throw new Error("RECEIPT_CORRUPT");
  }
}
