import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope, emptyAccessState} from '../src/domain/access.ts';
import {member} from './fixtures.ts';
import {
  applyKpiPeriodCommand, kpiCycleSummary, kpiPeriodCapabilities, parseKpiPeriodCommand,
} from '../src/domain/kpi-period-engine.ts';
import type {
  KpiCycleDefinition, KpiCycleState, KpiMeasurementInput, KpiPeriodActorContext, KpiPeriodCommand,
} from '../src/domain/kpi-period-model.ts';

const BEFORE = '2026-10-20T03:00:00Z', AFTER = '2026-10-31T17:00:00Z';
function context(id = 'alice', mode: 'ENFORCED' | 'COMPATIBILITY' = 'ENFORCED'): KpiPeriodActorContext {
  const access = emptyAccessState();
  access.cutover = {mode, version: 1, updatedAt: BEFORE, updatedBy: 'admin'};
  access.workspaceRoles.push({id: 'admin-role', memberId: 'admin', role: 'WORKSPACE_ADMIN', version: 1, createdAt: BEFORE, updatedAt: BEFORE});
  for (const [name, teamId, role] of [
    ['alice', 'TEAM_A', 'TEAM_MEMBER'], ['bob', 'TEAM_B', 'TEAM_MEMBER'],
    ['pm', 'TEAM_A', 'TEAM_PM'], ['reviewer', 'TEAM_A', 'TEAM_PM'],
  ] as const) access.teamMemberships.push({id: `membership-${name}`, memberId: name, teamId, role,
    active: true, version: 1, createdAt: BEFORE, updatedAt: BEFORE, source: 'MANUAL'});
  return {scope: 'fixture-workspace', actor: member(id, id === 'legacy-pm' ? 'PM' : 'MEMBER'), access,
    activeTeamIds: ['TEAM_A', 'TEAM_B'], activeMemberIds: ['alice', 'bob', 'pm', 'reviewer', 'admin', 'legacy-pm']};
}
function manifest(): KpiCycleDefinition[] {
  return [{kpiId: 101, definitionVersion: 1, title: 'Illustrative quality', unit: '%',
    aggregation: 'RATIO_OF_SUMS', direction: 'HIGHER_IS_BETTER', target: '99.5', weightBps: 10000,
    editorIds: ['alice'], slots: [{inputKey: 'summary', required: true,
      coverage: {start: '2026-10-01', endExclusive: '2026-11-01'}, sourceContract: 'certified-monthly-summary'}]}];
}
const observation = (numerator = '99', reason = ''): KpiMeasurementInput => ({kpiId: 101,
  observation: {inputKey: 'summary', sourceKey: 'quality-2026-10', numerator, denominator: '100',
    coverage: {start: '2026-10-01', endExclusive: '2026-11-01'}},
  evidence: {reference: 'fixture:quality-report', contentHash: 'a'.repeat(64)}, attested: true, reason});
function create(definitions = manifest(), actor = 'pm'): KpiCycleState {
  return applyKpiPeriodCommand(null, context(actor), {type: 'CREATE_KPI_CYCLE', id: 'cycle-2026-10',
    teamId: 'TEAM_A', periodSchemeId: 'monthly-team', month: '2026-10', manifest: definitions}, BEFORE).state;
}
type WithoutVersion<T> = T extends unknown ? Omit<T, 'version'> : never;
type Change = WithoutVersion<Exclude<KpiPeriodCommand, {type: 'CREATE_KPI_CYCLE'}>>;
const change = (state: KpiCycleState, command: Change, actor = 'alice', now = AFTER) =>
  applyKpiPeriodCommand(state, context(actor), {...command, version: state.version}, now).state;
function submitted() {
  const saved = change(create(), {type: 'SAVE_KPI_MEASUREMENT', ...observation()});
  return change(saved, {type: 'SUBMIT_KPI_CYCLE'});
}
function reviewed() {
  return change(submitted(), {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 1}, 'pm');
}
function closed() {return change(reviewed(), {type: 'CLOSE_KPI_CYCLE'}, 'pm');}

test('KP1 creates a frozen manifest and grants no new legacy capabilities', () => {
  const definitions = manifest(), state = create(definitions);
  definitions[0].target = '1'; definitions[0].editorIds.push('bob');
  assert.equal(state.manifest[0].target, '99.5');
  assert.deepEqual(state.manifest[0].editorIds, ['alice']);
  assert.equal(state.status, 'OPEN'); assert.equal(state.version, 1);
  assert.equal(state.publishedRevision, null);
  const ctx = context(); const scope = actorScope(ctx.access, ctx.actor);
  const capabilitiesBefore = [...scope.capabilities];
  const capabilities = kpiPeriodCapabilities(scope, 'TEAM_A', ['alice'], 'ENFORCED');
  assert.equal(capabilities.edit, true); assert.equal(capabilities.manage, false);
  assert.deepEqual([...scope.capabilities], capabilitiesBefore);
  assert.equal(scope.capabilities.has('workspace.admin'), false);
});

test('Member, hidden Team, inactive actor and wrong workspace cannot manage or edit a cycle', () => {
  assert.throws(() => create(manifest(), 'alice'), /FORBIDDEN/);
  assert.throws(() => create(manifest(), 'bob'), /FORBIDDEN/);
  const state = create(), command: KpiPeriodCommand = {type: 'SAVE_KPI_MEASUREMENT', version: state.version, ...observation()};
  for (const ctx of [context('bob'), {...context(), scope: 'another-workspace'}, {...context(), actor: {...context().actor, active: false}}]) {
    assert.throws(() => applyKpiPeriodCommand(state, ctx, command, AFTER), /FORBIDDEN/);
  }
  const revoked = context(); revoked.access!.teamMemberships = [];
  assert.throws(() => applyKpiPeriodCommand(state, revoked, command, AFTER), /FORBIDDEN/);
  assert.equal(state.measurements.length, 0);
});

test('ENFORCED legacy PM gets no automatic admin; COMPATIBILITY follows existing actorScope mapping', () => {
  assert.throws(() => create(manifest(), 'legacy-pm'), /FORBIDDEN/);
  const c = context('legacy-pm', 'COMPATIBILITY');
  assert.equal(kpiPeriodCapabilities(actorScope(c.access, c.actor), 'TEAM_A', [], c.access!.cutover!.mode).manage, true);
  c.access!.workspaceRoles.push({id: 'explicit-user', memberId: 'legacy-pm', role: 'USER', version: 1, createdAt: BEFORE, updatedAt: BEFORE});
  assert.equal(kpiPeriodCapabilities(actorScope(c.access, c.actor), 'TEAM_A', [], 'COMPATIBILITY').manage, false);
});

test('Save appends revisions and requires a reason instead of replacing history', () => {
  const initial = create();
  const saved = change(initial, {type: 'SAVE_KPI_MEASUREMENT', ...observation()});
  const before = structuredClone(saved.measurements[0]);
  assert.throws(() => change(saved, {type: 'SAVE_KPI_MEASUREMENT', ...observation('98')}), /reason/i);
  const amended = change(saved, {type: 'SAVE_KPI_MEASUREMENT', ...observation('98', 'Corrected certified source')});
  assert.equal(initial.measurements.length, 0);
  assert.equal(amended.measurements.length, 2);
  assert.deepEqual(amended.measurements[0], before);
  assert.equal(amended.measurements[1].revision, 2);
  assert.equal(amended.measurements[1].supersedesRevision, 1);
  assert.equal(kpiCycleSummary(amended).rows[0].aggregate.actual, 98);
  assert.equal(saved.measurements.length, 1);
});

test('required missing or unattested inputs block submission; optional missing slots do not', () => {
  const defs = manifest(); defs[0].slots.push({inputKey: 'optional', required: false, sourceContract: 'optional-note'});
  const state = create(defs);
  assert.throws(() => change(state, {type: 'SUBMIT_KPI_CYCLE'}), /missing|complete/i);
  const unattested = change(state, {type: 'SAVE_KPI_MEASUREMENT', ...observation(), attested: false});
  assert.throws(() => change(unattested, {type: 'SUBMIT_KPI_CYCLE'}), /attest|complete/i);
  const saved = change(unattested, {type: 'SAVE_KPI_MEASUREMENT', ...observation('99', 'Attest month-end completeness')});
  const submitted = change(saved, {type: 'SUBMIT_KPI_CYCLE'});
  assert.equal(submitted.status, 'IN_REVIEW');
  assert.equal(kpiCycleSummary(submitted).requiredSlots, 1);
  assert.equal(kpiCycleSummary(submitted).acceptedRequiredSlots, 0);
  assert.throws(() => change(submitted, {type: 'SAVE_KPI_MEASUREMENT', ...observation('98', 'Correction')}), /review|state/i);
});

test('KP1-A09 close requires reviewed complete data and the exact Bangkok period end', () => {
  assert.throws(() => change(create(), {type: 'CLOSE_KPI_CYCLE'}, 'pm'), /state|review/i);
  assert.throws(() => change(submitted(), {type: 'CLOSE_KPI_CYCLE'}, 'pm'), /review|complete/i);
  assert.throws(() => change(reviewed(), {type: 'CLOSE_KPI_CYCLE'}, 'pm', '2026-10-31T16:59:59.999Z'), /period|end/i);
  const final = closed();
  assert.equal(final.status, 'CLOSED'); assert.equal(final.publishedRevision, 1);
  assert.equal(final.publications.length, 1);
  assert.equal(final.publications[0].measurementRefs[0].revision, 1);
  assert.equal(final.publications[0].publishedBy, 'pm');
  assert.equal(final.publications[0].summary.acceptedRequiredSlots, 1);
  assert.throws(() => change(final, {type: 'SAVE_KPI_MEASUREMENT', ...observation('97', 'Correction')}), /closed|state/i);
});

test('review and close cannot self-approve even for a Workspace Admin', () => {
  let state = change(create(), {type: 'SAVE_KPI_MEASUREMENT', ...observation()}, 'admin');
  state = change(state, {type: 'SUBMIT_KPI_CYCLE'}, 'admin');
  assert.throws(() => change(state, {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 1}, 'admin'), /self|author|submit/i);
  state = change(state, {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 1}, 'pm');
  assert.throws(() => change(state, {type: 'CLOSE_KPI_CYCLE'}, 'admin'), /self|author|submit/i);
  assert.equal(change(state, {type: 'CLOSE_KPI_CYCLE'}, 'pm').status, 'CLOSED');
});

test('return preserves review history while new values require fresh acceptance', () => {
  const base = reviewed(), oldReview = structuredClone(base.reviews[0]);
  assert.throws(() => change(base, {type: 'RETURN_KPI_CYCLE', reason: ''}, 'pm'), /reason/i);
  let state = change(base, {type: 'RETURN_KPI_CYCLE', reason: 'Please verify revised source'}, 'pm');
  state = change(state, {type: 'SAVE_KPI_MEASUREMENT', ...observation('98', 'Certified correction')});
  state = change(state, {type: 'SUBMIT_KPI_CYCLE'});
  assert.deepEqual(state.reviews[0], oldReview);
  assert.equal(kpiCycleSummary(state).acceptedRequiredSlots, 0);
  assert.throws(() => change(state, {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 1}, 'pm'), /CONFLICT/);
  assert.throws(() => change(state, {type: 'CLOSE_KPI_CYCLE'}, 'pm'), /review|complete/i);
});

test('stale cycle version fails without mutation', () => {
  const initial = create(), saved = change(initial, {type: 'SAVE_KPI_MEASUREMENT', ...observation()});
  const before = structuredClone(saved);
  assert.throws(() => applyKpiPeriodCommand(saved, context(), {type: 'SAVE_KPI_MEASUREMENT', version: initial.version, ...observation('98', 'Correction')}, AFTER), /CONFLICT/);
  assert.deepEqual(saved, before);
});

test('manifest slots and source coverage cannot be widened or duplicated during Save', () => {
  const defs = manifest();
  defs[0].slots[0].coverage = {start: '2026-10-01', endExclusive: '2026-10-16'};
  defs[0].slots.push({inputKey: 'second', required: true, sourceContract: 'certified-second-half', coverage: {start: '2026-10-16', endExclusive: '2026-11-01'}});
  const state = create(defs);
  assert.throws(() => change(state, {type: 'SAVE_KPI_MEASUREMENT', ...observation()}), /coverage/);
  const first = observation(); first.observation.coverage = defs[0].slots[0].coverage;
  const saved = change(state, {type: 'SAVE_KPI_MEASUREMENT', ...first});
  const second = observation(); second.observation.inputKey = 'second'; second.observation.coverage = defs[0].slots[1].coverage;
  assert.throws(() => change(saved, {type: 'SAVE_KPI_MEASUREMENT', ...second}), /duplicate/i);
  second.observation.sourceKey = 'quality-second-half';
  assert.doesNotThrow(() => change(saved, {type: 'SAVE_KPI_MEASUREMENT', ...second}));
  const unknown = observation(); unknown.observation.inputKey = 'unplanned';
  assert.throws(() => change(state, {type: 'SAVE_KPI_MEASUREMENT', ...unknown}), /slot|input/i);
});

test('no activity can be excluded only after independent review and with an explicit reason', () => {
  const noActivity = observation('0'); noActivity.observation.denominator = '0';
  let state = change(create(), {type: 'SAVE_KPI_MEASUREMENT', ...noActivity});
  state = change(state, {type: 'SUBMIT_KPI_CYCLE'});
  assert.throws(() => change(state, {type: 'EXCLUDE_KPI_NO_ACTIVITY', kpiId: 101, reason: 'No items this month'}, 'pm'), /review/i);
  state = change(state, {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 1}, 'pm');
  assert.throws(() => change(state, {type: 'CLOSE_KPI_CYCLE'}, 'pm'), /activity|score|complete/i);
  state = change(state, {type: 'EXCLUDE_KPI_NO_ACTIVITY', kpiId: 101, reason: 'Certified no items this month'}, 'pm');
  const final = change(state, {type: 'CLOSE_KPI_CYCLE'}, 'pm');
  assert.equal(final.publications[0].summary.scorecard.finalScore, null);
  assert.equal(final.publications[0].summary.scorecard.excludedWeightBps, 10000);
  assert.throws(() => change(reviewed(), {type: 'EXCLUDE_KPI_NO_ACTIVITY', kpiId: 101, reason: 'Hide poor score'}, 'pm'), /activity/i);
});

test('KP1-A10 pending and accepted amendments preserve the earlier publication until republish', () => {
  let state = closed(); const publication = structuredClone(state.publications[0]);
  state = change(state, {type: 'REQUEST_KPI_AMENDMENT', reason: 'Source restatement', changes: [observation('98', 'Source correction')]});
  assert.equal(state.status, 'CLOSED'); assert.equal(state.publishedRevision, 1);
  assert.deepEqual(state.publications[0], publication);
  const amendmentId = state.amendments[0].id;
  assert.throws(() => change(state, {type: 'DECIDE_KPI_AMENDMENT', amendmentId, approved: true, reason: 'Approved'}, 'alice'), /FORBIDDEN/);
  state = change(state, {type: 'DECIDE_KPI_AMENDMENT', amendmentId, approved: true, reason: 'New source accepted'}, 'pm');
  assert.equal(state.status, 'OPEN'); assert.equal(state.workingRevision, 2);
  assert.equal(state.measurements.at(-1)?.recordedBy, 'alice');
  assert.equal(state.publishedRevision, 1); assert.deepEqual(state.publications[0], publication);
  state = change(state, {type: 'SUBMIT_KPI_CYCLE'});
  state = change(state, {type: 'REVIEW_KPI_MEASUREMENT', kpiId: 101, inputKey: 'summary', measurementRevision: 2}, 'pm');
  state = change(state, {type: 'CLOSE_KPI_CYCLE'}, 'pm');
  assert.equal(state.publishedRevision, 2); assert.equal(state.publications.length, 2);
  assert.deepEqual(state.publications[0], publication);
  assert.equal(state.publications[1].summary.rows[0].aggregate.actual, 98);
});

test('rejected amendment leaves the closed data intact and manager cannot self-accept their request', () => {
  let state = change(closed(), {type: 'REQUEST_KPI_AMENDMENT', reason: 'Check source', changes: [observation('98', 'Correction')]}, 'admin');
  const before = structuredClone(state.measurements), amendmentId = state.amendments[0].id;
  assert.throws(() => change(state, {type: 'DECIDE_KPI_AMENDMENT', amendmentId, approved: true, reason: 'Approve'}, 'admin'), /self|request/i);
  state = change(state, {type: 'DECIDE_KPI_AMENDMENT', amendmentId, approved: false, reason: 'Evidence insufficient'}, 'pm');
  assert.equal(state.status, 'CLOSED'); assert.equal(state.publishedRevision, 1);
  assert.deepEqual(state.measurements, before);
  assert.equal(state.amendments[0].status, 'REJECTED');
});

test('explicit manager-only term restatement preserves old targets and weights in publications', () => {
  let state = closed();
  const command: Change = {type: 'REQUEST_KPI_AMENDMENT', reason: 'Approved target correction', changes: [], terms: [{kpiId: 101, target: '99', weightBps: 10000}]};
  assert.throws(() => change(state, command), /FORBIDDEN/);
  state = change(state, command, 'pm');
  state = change(state, {type: 'DECIDE_KPI_AMENDMENT', amendmentId: state.amendments[0].id, approved: true, reason: 'Target restatement reviewed'}, 'admin');
  assert.equal(state.manifest[0].target, '99');
  assert.equal(state.publications[0].manifest[0].target, '99.5');
});

test('ENFORCED cycle creation cannot assign a hidden-Team member as its editor', () => {
  const defs = manifest(); defs[0].editorIds = ['bob'];
  assert.throws(() => create(defs), /editor|Team|FORBIDDEN/i);
});

test('invalid enum objects receive VALIDATION rather than a runtime TypeError', () => {
  const defs = manifest();
  const command = {type: 'CREATE_KPI_CYCLE', id: 'cycle-new', teamId: 'TEAM_A',
    periodSchemeId: 'monthly-team', month: '2026-10', manifest: [{...defs[0], aggregation: {toString: null}}]};
  assert.throws(() => parseKpiPeriodCommand(command), /VALIDATION/);
});

test('command parser rejects forged identity/status, unknown keys, malformed decimals and absent versions', () => {
  const command = {type: 'SAVE_KPI_MEASUREMENT', version: 1, ...observation()};
  assert.deepEqual(parseKpiPeriodCommand(command), command);
  for (const bad of [{...command, actorId: 'admin'}, {...command, version: undefined}, {...command, status: 'CLOSED'},
    {...command, observation: {...command.observation, numerator: '1e3'}},
    {...command, evidence: {...command.evidence, contentHash: 'not-a-hash'}}]) {
    assert.throws(() => parseKpiPeriodCommand(bad), /VALIDATION/);
  }
});
