import {actorScope, type AccessCutoverMode, type ActorScope} from './access.ts';
import {dateOnly, fail, identifier, record, text} from './validation.ts';
import {
  aggregateKpiMeasurements, calculateKpiScorecard, kpiTimestampMilliseconds,
  monthlyKpiPeriod, validateKpiQuantity,
} from './kpi-period-calculations.ts';
import type {
  KpiAggregate, KpiCoverage, KpiCycleDefinition, KpiCycleState, KpiCycleSummary,
  KpiCycleTerms, KpiInputSlot, KpiMeasurementInput, KpiMeasurementRevision,
  KpiObservation, KpiPeriod, KpiPeriodActorContext, KpiPeriodCommand,
} from './kpi-period-model.ts';

const missing = (): KpiAggregate => ({state: 'MISSING', actual: null, exact: null});
const key = (kpiId: number, inputKey: string) => JSON.stringify([kpiId, inputKey]);
function integer(value: unknown, label: string, min = 1, max = Number.MAX_SAFE_INTEGER - 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail('VALIDATION', `Invalid ${label}.`);
  return value;
}
function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') fail('VALIDATION', 'A boolean is required.');
  return value;
}
function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  const result = record(value);
  if (Object.keys(result).some(name => !allowed.includes(name))) fail('VALIDATION', 'Unknown KPI period field.');
  return result;
}
function list(value: unknown, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail('VALIDATION', 'Invalid KPI collection size.');
  return value;
}
function unique(values: readonly (string | number)[], label: string): void {
  if (new Set(values).size !== values.length) fail('VALIDATION', `Duplicate ${label}.`);
}
function checkedCoverage(value: unknown): KpiCoverage {
  const row = object(value, ['start', 'endExclusive']);
  const start = dateOnly(row.start), endExclusive = dateOnly(row.endExclusive);
  if (!start || !endExclusive || start >= endExclusive) fail('VALIDATION', 'Invalid coverage period.');
  return {start, endExclusive};
}
function parseObservation(value: unknown): KpiObservation {
  const row = object(value, ['inputKey', 'sourceKey', 'value', 'numerator', 'denominator', 'total', 'sampleWeight', 'observedAt', 'sequence', 'coverage']);
  const result: KpiObservation = {inputKey: text(row.inputKey, 'input key', 250), sourceKey: text(row.sourceKey, 'source key', 500)};
  for (const field of ['value', 'numerator', 'denominator', 'total'] as const) {
    if (Object.hasOwn(row, field)) result[field] = validateKpiQuantity(row[field]);
  }
  if (Object.hasOwn(row, 'sampleWeight')) result.sampleWeight = integer(row.sampleWeight, 'sample count', 0);
  if (Object.hasOwn(row, 'sequence')) result.sequence = integer(row.sequence, 'sequence', 0);
  if (Object.hasOwn(row, 'observedAt')) {
    const observedAt = text(row.observedAt, 'observation timestamp', 40);
    kpiTimestampMilliseconds(observedAt); result.observedAt = observedAt;
  }
  if (Object.hasOwn(row, 'coverage')) result.coverage = checkedCoverage(row.coverage);
  return result;
}
const measurementFields = ['kpiId', 'observation', 'evidence', 'attested', 'reason'] as const;
function parseMeasurement(value: unknown): KpiMeasurementInput {
  const row = object(value, measurementFields), evidence = object(row.evidence, ['reference', 'contentHash']);
  const contentHash = text(evidence.contentHash, 'source content hash', 64);
  if (!/^[a-f0-9]{64}$/i.test(contentHash)) fail('VALIDATION', 'Invalid source content hash.');
  return {kpiId: integer(row.kpiId, 'KPI ID'), observation: parseObservation(row.observation),
    evidence: {reference: text(evidence.reference, 'source reference', 2000), contentHash},
    attested: boolean(row.attested), reason: text(row.reason, 'correction reason', 2000, true)};
}
function parseDefinition(value: unknown): KpiCycleDefinition {
  const row = object(value, ['kpiId', 'definitionVersion', 'title', 'unit', 'aggregation', 'direction', 'target', 'sourceTarget', 'weightBps', 'editorIds', 'slots']);
  if (typeof row.aggregation !== 'string' || !['RATIO_OF_SUMS', 'WEIGHTED_MEAN', 'SUM', 'LAST'].includes(row.aggregation)) fail('VALIDATION', 'Unknown KPI aggregation.');
  if (typeof row.direction !== 'string' || !['HIGHER_IS_BETTER', 'LOWER_IS_BETTER'].includes(row.direction)) fail('VALIDATION', 'Unknown KPI direction.');
  const editorIds = list(row.editorIds, 100, 1).map(identifier);
  unique(editorIds, 'editor');
  const slots = list(row.slots, 1000, 1).map((value): KpiInputSlot => {
    const slot = object(value, ['inputKey', 'required', 'coverage', 'sourceContract']);
    return {inputKey: text(slot.inputKey, 'input key', 250), required: boolean(slot.required),
      sourceContract: text(slot.sourceContract, 'source contract', 500),
      ...(Object.hasOwn(slot, 'coverage') ? {coverage: checkedCoverage(slot.coverage)} : {})};
  });
  unique(slots.map(slot => slot.inputKey), 'input slot');
  if (!slots.some(slot => slot.required)) fail('VALIDATION', 'Each KPI needs an explicit required source input.');
  return {kpiId: integer(row.kpiId, 'KPI ID'), definitionVersion: integer(row.definitionVersion, 'definition version'),
    title: text(row.title, 'KPI title', 500), unit: text(row.unit, 'KPI unit', 100),
    aggregation: row.aggregation as KpiCycleDefinition['aggregation'], direction: row.direction as KpiCycleDefinition['direction'],
    target: validateKpiQuantity(row.target),
    ...(Object.hasOwn(row,'sourceTarget')?{sourceTarget:validateKpiQuantity(row.sourceTarget)}:{}),
    weightBps: integer(row.weightBps, 'weight basis points', 1, 10000), editorIds, slots};
}
function parseTerms(value: unknown): KpiCycleTerms[] {
  const result = list(value, 100, 1).map(value => {
    const term = object(value, ['kpiId', 'target', 'weightBps']);
    return {kpiId: integer(term.kpiId, 'KPI ID'), target: validateKpiQuantity(term.target), weightBps: integer(term.weightBps, 'weight basis points', 1, 10000)};
  });
  unique(result.map(term => term.kpiId), 'restated KPI');
  return result;
}
/** No caller-supplied actor, review result, publication or scope is part of a command. */
export function parseKpiPeriodCommand(input: unknown): KpiPeriodCommand {
  try {
    const raw = record(input), type = raw.type;
    if (type === 'CREATE_KPI_CYCLE') {
      const row = object(raw, ['type', 'id', 'teamId', 'periodSchemeId', 'month', 'manifest']);
      const month = text(row.month, 'monthly period', 7); monthlyKpiPeriod(month);
      return {type, id: identifier(row.id), teamId: identifier(row.teamId), periodSchemeId: identifier(row.periodSchemeId),
        month, manifest: list(row.manifest, 100, 1).map(parseDefinition)};
    }
    const version = integer(raw.version, 'cycle version');
    if (type === 'SAVE_KPI_MEASUREMENT') {
      const row = object(raw, ['type', 'version', ...measurementFields]);
      return {type, version, ...parseMeasurement(Object.fromEntries(measurementFields.map(field => [field, row[field]])))};
    }
    if (type === 'SUBMIT_KPI_CYCLE' || type === 'CLOSE_KPI_CYCLE') {
      object(raw, ['type', 'version']); return {type, version};
    }
    if (type === 'REVIEW_KPI_MEASUREMENT') {
      const row = object(raw, ['type', 'version', 'kpiId', 'inputKey', 'measurementRevision']);
      return {type, version, kpiId: integer(row.kpiId, 'KPI ID'), inputKey: text(row.inputKey, 'input key', 250), measurementRevision: integer(row.measurementRevision, 'measurement revision')};
    }
    if (type === 'RETURN_KPI_CYCLE') {
      const row = object(raw, ['type', 'version', 'reason']);
      return {type, version, reason: text(row.reason, 'return reason', 2000)};
    }
    if (type === 'EXCLUDE_KPI_NO_ACTIVITY') {
      const row = object(raw, ['type', 'version', 'kpiId', 'reason']);
      return {type, version, kpiId: integer(row.kpiId, 'KPI ID'), reason: text(row.reason, 'exclusion reason', 2000)};
    }
    if (type === 'REQUEST_KPI_AMENDMENT') {
      const row = object(raw, ['type', 'version', 'reason', 'changes', 'terms']);
      const changes = list(row.changes, 1000).map(parseMeasurement);
      const terms = Object.hasOwn(row, 'terms') ? parseTerms(row.terms) : undefined;
      if (!changes.length && !terms?.length) fail('VALIDATION', 'An amendment needs explicit changes.');
      unique(changes.map(change => key(change.kpiId, change.observation.inputKey)), 'amendment input');
      return {type, version, reason: text(row.reason, 'amendment reason', 2000), changes, ...(terms ? {terms} : {})};
    }
    if (type === 'DECIDE_KPI_AMENDMENT') {
      const row = object(raw, ['type', 'version', 'amendmentId', 'approved', 'reason']);
      return {type, version, amendmentId: identifier(row.amendmentId), approved: boolean(row.approved), reason: text(row.reason, 'decision reason', 2000)};
    }
    return fail('VALIDATION', 'Unknown KPI period command.');
  } catch (error) {
    if (error instanceof RangeError) fail('VALIDATION', error.message);
    throw error;
  }
}

export function kpiPeriodCapabilities(scope: ActorScope, teamId: string, editorIds: readonly string[], mode: AccessCutoverMode) {
  const admin = scope.workspaceRole === 'WORKSPACE_ADMIN';
  const read = admin || mode === 'COMPATIBILITY' || scope.visibleTeamIds.has(teamId);
  const manage = admin || (scope.visibleTeamIds.has(teamId) && scope.teamRoles.get(teamId) === 'TEAM_PM');
  return {read, manage, edit: manage || (read && editorIds.includes(scope.memberId))};
}
export function latestMeasurements(state: KpiCycleState): KpiMeasurementRevision[] {
  const latest = new Map<string, KpiMeasurementRevision>();
  for (const row of state.measurements) {
    const id = key(row.kpiId, row.observation.inputKey);
    if (!latest.has(id) || latest.get(id)!.revision < row.revision) latest.set(id, row);
  }
  return [...latest.values()].sort((a, b) => a.kpiId - b.kpiId || a.observation.inputKey.localeCompare(b.observation.inputKey));
}
function accepted(state: KpiCycleState, row: KpiMeasurementRevision): boolean {
  return row.attested && !!state.submission && state.reviews.some(review => review.kpiId === row.kpiId
    && review.inputKey === row.observation.inputKey && review.revision === row.revision
    && review.workingRevision === state.workingRevision && review.submissionVersion === state.submission!.version
    && review.reviewerId !== row.recordedBy && review.reviewerId !== state.submission!.actorId);
}
export function kpiCycleSummary(state: KpiCycleState): KpiCycleSummary {
  const latest = latestMeasurements(state);
  let requiredSlots = 0, acceptedRequiredSlots = 0;
  const rows = state.manifest.map(definition => {
    const measurements = latest.filter(row => row.kpiId === definition.kpiId);
    const missingInputKeys: string[] = [], unattestedInputKeys: string[] = [], unreviewedInputKeys: string[] = [];
    for (const slot of definition.slots) {
      const row = measurements.find(row => row.observation.inputKey === slot.inputKey);
      if (slot.required) {requiredSlots++; if (row && accepted(state, row)) acceptedRequiredSlots++;}
      if (!row) {if (slot.required) missingInputKeys.push(slot.inputKey); continue;}
      if (!row.attested) unattestedInputKeys.push(slot.inputKey);
      if (!accepted(state, row)) unreviewedInputKeys.push(slot.inputKey);
    }
    let aggregate: KpiAggregate;
    try {aggregate = aggregateKpiMeasurements(definition.aggregation, measurements.map(row => row.observation), {period: state.period});}
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      aggregate = {state: 'INVALID', actual: null, exact: null};
    }
    const allAccepted = !missingInputKeys.length && !unattestedInputKeys.length && !unreviewedInputKeys.length && measurements.length > 0;
    const exclusion = [...state.exclusions].reverse().find(row => row.kpiId === definition.kpiId
      && row.workingRevision === state.workingRevision && row.submissionVersion === state.submission?.version);
    return {kpiId: definition.kpiId, aggregate, accepted: allAccepted, missingInputKeys, unattestedInputKeys, unreviewedInputKeys,
      ...(exclusion && allAccepted && aggregate.state === 'NO_ACTIVITY' ? {exclusion: {reason: exclusion.reason, reviewerId: exclusion.reviewerId}} : {})};
  });
  const scorecard = calculateKpiScorecard(rows.map((row, index) => ({...row, target: state.manifest[index].target,
    direction: state.manifest[index].direction, weightBps: state.manifest[index].weightBps})));
  return {rows, requiredSlots, acceptedRequiredSlots, scorecard};
}
function validateManifest(manifest: KpiCycleDefinition[], period: KpiPeriod): void {
  calculateKpiScorecard(manifest.map(definition => ({...definition, aggregate: missing(), accepted: false})));
  for (const definition of manifest) {
    const ranges = definition.slots.flatMap(slot => slot.coverage ? [slot.coverage] : []).sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 0; i < ranges.length; i++) {
      if (ranges[i].start < period.startDate || ranges[i].endExclusive > period.endDateExclusive) fail('VALIDATION', 'Input coverage outside the KPI period.');
      if (i > 0 && ranges[i].start < ranges[i - 1].endExclusive) fail('VALIDATION', 'Manifest coverage ranges overlap.');
    }
  }
}
function appendMeasurement(state: KpiCycleState, input: KpiMeasurementInput, recordedBy: string, now: string): void {
  const definition = state.manifest.find(row => row.kpiId === input.kpiId);
  const slot = definition?.slots.find(row => row.inputKey === input.observation.inputKey);
  if (!definition || !slot) fail('VALIDATION', 'Measurement must match an existing manifest input slot.');
  if (slot.coverage && (input.observation.coverage?.start !== slot.coverage.start || input.observation.coverage?.endExclusive !== slot.coverage.endExclusive)) fail('VALIDATION', 'Measurement coverage must match its frozen slot.');
  const identity = key(input.kpiId, input.observation.inputKey);
  const latest = latestMeasurements(state), previous = latest.find(row => key(row.kpiId, row.observation.inputKey) === identity);
  if (previous && !input.reason.trim()) fail('VALIDATION', 'A correction reason is required.');
  if (state.measurements.some(row => row.observation.sourceKey === input.observation.sourceKey && key(row.kpiId, row.observation.inputKey) !== identity)) fail('VALIDATION', 'Duplicate source key belongs to another input.');
  const next = [...latest.filter(row => row.kpiId === input.kpiId && key(row.kpiId, row.observation.inputKey) !== identity).map(row => row.observation), input.observation];
  aggregateKpiMeasurements(definition.aggregation, next, {period: state.period});
  state.measurements.push({...structuredClone(input), revision: (previous?.revision ?? 0) + 1,
    supersedesRevision: previous?.revision ?? null, recordedBy, recordedAt: now, workingRevision: state.workingRevision});
}
function restateTerms(state: KpiCycleState, terms: KpiCycleTerms[]): void {
  for (const term of terms) {
    const definition = state.manifest.find(row => row.kpiId === term.kpiId);
    if (!definition) fail('VALIDATION', 'Restatement cannot add a KPI to a frozen manifest.');
    definition.target = term.target; definition.weightBps = term.weightBps;
  }
  validateManifest(state.manifest, state.period);
}
function requireComplete(state: KpiCycleState, review: boolean): KpiCycleSummary {
  const summary = kpiCycleSummary(state);
  if (summary.rows.some(row => row.missingInputKeys.length || row.unattestedInputKeys.length || row.aggregate.state === 'INVALID')) fail('VALIDATION', 'Required inputs or source attestations are missing; complete the cycle.');
  if (review && summary.rows.some(row => !row.accepted)) fail('VALIDATION', 'Independent review must be complete.');
  return summary;
}

/** Pure transition. A storage service must bind fresh context and commit state/audit/receipt atomically. */
export function applyKpiPeriodCommand(current: KpiCycleState | null, context: KpiPeriodActorContext, input: unknown, now: string): {state: KpiCycleState; result: {id: string; version: number}} {
  try {
    const command = parseKpiPeriodCommand(input), instant = kpiTimestampMilliseconds(now);
    if (!context.actor.active || !context.activeMemberIds.includes(context.actor.id) || !context.scope) fail('FORBIDDEN', 'Current actor has no workspace access.', 403);
    const scope = actorScope(context.access, context.actor), mode = context.access?.cutover?.mode ?? 'COMPATIBILITY';
    const teamId = command.type === 'CREATE_KPI_CYCLE' ? command.teamId : current?.teamId;
    if (!teamId || !context.activeTeamIds.includes(teamId) || (current && current.scope !== context.scope)) fail('FORBIDDEN', 'KPI cycle is outside the current active workspace/Team.', 403);
    const capabilities = (editorIds: readonly string[] = []) => kpiPeriodCapabilities(scope, teamId, editorIds, mode);
    const manage = () => {if (!capabilities().manage) fail('FORBIDDEN', 'Only the assigned Team PM or Workspace Admin may manage this period.', 403);};
    const edit = (definition: KpiCycleDefinition | undefined) => {
      if (!definition || !capabilities(definition.editorIds).edit) fail('FORBIDDEN', 'Only assigned editors may change this KPI.', 403);
    };
    if (!capabilities().read) fail('FORBIDDEN', 'This KPI Team is not visible.', 403);
    if (command.type === 'CREATE_KPI_CYCLE') {
      manage(); if (current) fail('CONFLICT', 'Cycle already exists.', 409);
      const period = monthlyKpiPeriod(command.month);
      validateManifest(command.manifest, period);
      // Context must contain fresh memberships for the proposed editors as well as the caller.
      const editorInTeam = (id: string) => mode === 'COMPATIBILITY'
        || context.access?.workspaceRoles.some(row => row.memberId === id && row.role === 'WORKSPACE_ADMIN')
        || context.access?.teamMemberships.some(row => row.memberId === id && row.teamId === teamId && row.active);
      if (command.manifest.some(definition => definition.editorIds.some(id => !context.activeMemberIds.includes(id) || !editorInTeam(id)))) fail('VALIDATION', 'Every editor must be active and authorized in the current Team.');
      const state: KpiCycleState = {id: command.id, scope: context.scope, teamId, periodSchemeId: command.periodSchemeId,
        period, manifest: structuredClone(command.manifest), status: 'OPEN', version: 1, workingRevision: 1,
        publishedRevision: null, submission: null, measurements: [], reviews: [], exclusions: [], publications: [], amendments: [],
        events: [{version: 1, action: command.type, actorId: context.actor.id, at: now, reason: ''}],
        createdBy: context.actor.id, createdAt: now, updatedAt: now};
      return {state, result: {id: state.id, version: state.version}};
    }
    if (!current) fail('NOT_FOUND', 'KPI cycle not found.', 404);
    if (current.version !== command.version) fail('CONFLICT', 'KPI cycle changed. Reload while preserving the draft.', 409);
    const state = structuredClone(current);
    const requireState = (expected: KpiCycleState['status']) => {
      if (state.status !== expected) fail('INVALID_STATE', `KPI cycle must be ${expected}; current state is ${state.status}.`, 409);
    };
    const noSelf = (authors: readonly string[]) => {
      if (authors.includes(context.actor.id)) fail('FORBIDDEN', 'Self-review of authored, submitted or requested data is not allowed.', 403);
    };
    switch (command.type) {
      case 'SAVE_KPI_MEASUREMENT': {
        requireState('OPEN'); edit(state.manifest.find(row => row.kpiId === command.kpiId));
        appendMeasurement(state, {kpiId: command.kpiId, observation: command.observation, evidence: command.evidence, attested: command.attested, reason: command.reason}, context.actor.id, now);
        break;
      }
      case 'SUBMIT_KPI_CYCLE': {
        requireState('OPEN');
        if (!state.manifest.some(definition => capabilities(definition.editorIds).edit)) fail('FORBIDDEN', 'No assigned KPI to submit.', 403);
        requireComplete(state, false); state.status = 'IN_REVIEW';
        state.submission = {version: state.version + 1, actorId: context.actor.id, at: now};
        break;
      }
      case 'REVIEW_KPI_MEASUREMENT': {
        requireState('IN_REVIEW'); manage();
        const measurement = latestMeasurements(state).find(row => row.kpiId === command.kpiId && row.observation.inputKey === command.inputKey);
        if (!measurement || measurement.revision !== command.measurementRevision) fail('CONFLICT', 'Measurement revision changed.', 409);
        noSelf([measurement.recordedBy, state.submission!.actorId]);
        if (!measurement.attested) fail('VALIDATION', 'Source attestation is required before review.');
        if (accepted(state, measurement)) fail('CONFLICT', 'This submitted measurement is already reviewed.', 409);
        state.reviews.push({kpiId: command.kpiId, inputKey: command.inputKey, revision: command.measurementRevision,
          workingRevision: state.workingRevision, submissionVersion: state.submission!.version, reviewerId: context.actor.id, reviewedAt: now});
        break;
      }
      case 'RETURN_KPI_CYCLE': {
        requireState('IN_REVIEW'); manage(); state.status = 'OPEN'; state.submission = null; break;
      }
      case 'EXCLUDE_KPI_NO_ACTIVITY': {
        requireState('IN_REVIEW'); manage();
        const row = kpiCycleSummary(state).rows.find(row => row.kpiId === command.kpiId);
        if (!row?.accepted) fail('VALIDATION', 'Independent review is required before exclusion.');
        if (row.aggregate.state !== 'NO_ACTIVITY') fail('VALIDATION', 'Only certified no-activity may be excluded.');
        noSelf([state.submission!.actorId, ...latestMeasurements(state).filter(row => row.kpiId === command.kpiId).map(row => row.recordedBy)]);
        if (row.exclusion) fail('CONFLICT', 'No-activity exclusion already recorded.', 409);
        state.exclusions.push({kpiId: command.kpiId, workingRevision: state.workingRevision, submissionVersion: state.submission!.version,
          reason: command.reason, reviewerId: context.actor.id, createdAt: now});
        break;
      }
      case 'CLOSE_KPI_CYCLE': {
        requireState('IN_REVIEW'); manage();
        if (instant < Date.parse(`${state.period.endDateExclusive}T00:00:00+07:00`)) fail('VALIDATION', 'The KPI period has not ended.');
        if (state.amendments.some(row => row.status === 'PENDING')) fail('CONFLICT', 'A pending amendment must be resolved.', 409);
        const latest = latestMeasurements(state);
        noSelf([state.submission!.actorId, ...latest.map(row => row.recordedBy)]);
        const summary = requireComplete(state, true);
        if (summary.scorecard.effectiveWeightBps > 0 && summary.scorecard.finalScore === null) fail('VALIDATION', 'Score completeness or a no-activity exclusion is unresolved.');
        state.publications.push({revision: state.workingRevision, manifest: structuredClone(state.manifest),
          measurementRefs: latest.map(row => ({kpiId: row.kpiId, inputKey: row.observation.inputKey, revision: row.revision})),
          summary, formulaVersion: 'kp1-v1', publishedBy: context.actor.id, publishedAt: now});
        state.publishedRevision = state.workingRevision; state.status = 'CLOSED';
        break;
      }
      case 'REQUEST_KPI_AMENDMENT': {
        requireState('CLOSED');
        if (state.amendments.some(row => row.status === 'PENDING')) fail('CONFLICT', 'Resolve the existing pending amendment first.', 409);
        if (command.terms) manage();
        const candidate = structuredClone(state);
        for (const change of command.changes) {
          edit(state.manifest.find(row => row.kpiId === change.kpiId));
          appendMeasurement(candidate, change, context.actor.id, now);
        }
        if (command.terms) restateTerms(candidate, command.terms);
        state.amendments.push({id: `amendment-${state.version + 1}`, originalPublishedRevision: state.publishedRevision!,
          changes: structuredClone(command.changes), ...(command.terms ? {terms: structuredClone(command.terms)} : {}),
          reason: command.reason, status: 'PENDING', requestedBy: context.actor.id, requestedAt: now,
          decidedBy: null, decidedAt: null, decisionReason: null});
        break;
      }
      case 'DECIDE_KPI_AMENDMENT': {
        requireState('CLOSED'); manage();
        const request = state.amendments.find(row => row.id === command.amendmentId);
        if (!request || request.status !== 'PENDING' || request.originalPublishedRevision !== state.publishedRevision) fail('CONFLICT', 'Amendment or its published baseline changed.', 409);
        noSelf([request.requestedBy]);
        if (command.approved) {
          if (!context.activeMemberIds.includes(request.requestedBy)) fail('VALIDATION', 'Amendment requester is no longer active.');
          state.workingRevision++; state.status = 'OPEN'; state.submission = null;
          for (const change of request.changes) appendMeasurement(state, change, request.requestedBy, request.requestedAt);
          if (request.terms) restateTerms(state, request.terms);
        }
        request.status = command.approved ? 'ACCEPTED' : 'REJECTED';
        request.decidedBy = context.actor.id; request.decidedAt = now; request.decisionReason = command.reason;
        break;
      }
    }
    state.version++; state.updatedAt = now;
    state.events.push({version: state.version, action: command.type, actorId: context.actor.id, at: now, reason: 'reason' in command ? command.reason : ''});
    return {state, result: {id: state.id, version: state.version}};
  } catch (error) {
    if (error instanceof RangeError) fail('VALIDATION', error.message);
    throw error;
  }
}
