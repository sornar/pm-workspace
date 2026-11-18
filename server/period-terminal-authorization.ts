export type Command =
  | { kind: "CREATE" | "SUBMIT" | "RETURN" | "CLOSE" }
  | { kind: "SAVE" | "EXCLUDE"; kpiId: number }
  | { kind: "REVIEW"; kpiId: number; inputKey: string }
  | { kind: "REQUEST_AMENDMENT"; kpiIds: number[]; hasTerms: boolean }
  | { kind: "DECIDE_AMENDMENT"; amendmentId: string };

export type View = {
  actorId: string;
  activeTeam: boolean;
  read: boolean;
  manage: boolean;
  currentKpiIds: number[] | null;
  editableKpiIds: number[];
  submissionActorId: string | null;
  latestMeasurements: {
    kpiId: number;
    inputKey: string;
    recordedBy: string;
  }[] | null;
  amendments: { id: string; requestedBy: string }[] | null;
};

const validStringId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

// Conservatively accept only positive safe integer KPI IDs.
const validKpiId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function validKpiIds(value: unknown): value is number[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<number>();
  for (const id of value) {
    if (!validKpiId(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function validMeasurements(value: unknown): boolean {
  if (value === null) return true;
  if (!Array.isArray(value)) return false;
  const seen = new Map<number, Set<string>>();
  for (const measurement of value) {
    if (
      measurement === null ||
      typeof measurement !== "object" ||
      !validKpiId(measurement.kpiId) ||
      !validStringId(measurement.inputKey) ||
      !validStringId(measurement.recordedBy)
    ) return false;

    let keys = seen.get(measurement.kpiId);
    if (!keys) {
      keys = new Set<string>();
      seen.set(measurement.kpiId, keys);
    }
    if (keys.has(measurement.inputKey)) return false;
    keys.add(measurement.inputKey);
  }
  return true;
}

function validAmendments(value: unknown): boolean {
  if (value === null) return true;
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const amendment of value) {
    if (
      amendment === null ||
      typeof amendment !== "object" ||
      !validStringId(amendment.id) ||
      !validStringId(amendment.requestedBy) ||
      seen.has(amendment.id)
    ) return false;
    seen.add(amendment.id);
  }
  return true;
}

export function terminalAuthorized(command: Command, view: View): boolean {
  try {
    if (
      command === null || typeof command !== "object" ||
      view === null || typeof view !== "object" ||
      !validStringId(view.actorId) ||
      typeof view.activeTeam !== "boolean" ||
      typeof view.read !== "boolean" ||
      typeof view.manage !== "boolean" ||
      (view.currentKpiIds !== null && !validKpiIds(view.currentKpiIds)) ||
      !validKpiIds(view.editableKpiIds) ||
      (view.submissionActorId !== null && !validStringId(view.submissionActorId)) ||
      !validMeasurements(view.latestMeasurements) ||
      !validAmendments(view.amendments) ||
      !view.activeTeam || !view.read
    ) return false;

    // A missing cycle or an edit grant for a nonexistent definition cannot
    // establish current authorization for an existing-cycle command.
    if (command.kind !== "CREATE" &&
      (view.currentKpiIds === null ||
       !view.editableKpiIds.every(id => view.currentKpiIds!.includes(id)))) return false;

    const independentSubmission =
      view.submissionActorId !== null &&
      view.submissionActorId !== view.actorId;

    switch (command.kind) {
      case "CREATE":
      case "RETURN":
        return view.manage;

      case "SAVE":
        return validKpiId(command.kpiId) &&
          view.currentKpiIds !== null &&
          view.currentKpiIds.includes(command.kpiId) &&
          view.editableKpiIds.includes(command.kpiId);

      case "SUBMIT":
        return view.editableKpiIds.length > 0;

      case "REVIEW": {
        if (
          !validKpiId(command.kpiId) ||
          !validStringId(command.inputKey) ||
          !view.manage || !independentSubmission ||
          view.currentKpiIds === null ||
          !view.currentKpiIds.includes(command.kpiId) ||
          view.latestMeasurements === null
        ) return false;
        const matches = view.latestMeasurements.filter(
          m => m.kpiId === command.kpiId && m.inputKey === command.inputKey
        );
        return matches.length === 1 && matches[0].recordedBy !== view.actorId;
      }

      case "EXCLUDE":
        return validKpiId(command.kpiId) &&
          view.manage && independentSubmission &&
          view.currentKpiIds !== null &&
          view.currentKpiIds.includes(command.kpiId) &&
          view.latestMeasurements !== null &&
          !view.latestMeasurements.some(
            m => m.kpiId === command.kpiId && m.recordedBy === view.actorId
          );

      case "CLOSE":
        return view.manage && independentSubmission &&
          view.latestMeasurements !== null &&
          !view.latestMeasurements.some(m => m.recordedBy === view.actorId);

      case "REQUEST_AMENDMENT":
        return validKpiIds(command.kpiIds) &&
          typeof command.hasTerms === "boolean" &&
          (command.hasTerms ? view.manage : command.kpiIds.length > 0) &&
          command.kpiIds.every(id => view.editableKpiIds.includes(id));

      case "DECIDE_AMENDMENT": {
        if (
          !validStringId(command.amendmentId) ||
          !view.manage || view.amendments === null
        ) return false;
        const matches = view.amendments.filter(
          a => a.id === command.amendmentId
        );
        return matches.length === 1 && matches[0].requestedBy !== view.actorId;
      }

      default:
        return false;
    }
  } catch {
    return false;
  }
}
