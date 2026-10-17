import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateKpiMeasurements, calculateKpiScorecard, formatKpiNumber,
  monthlyKpiPeriod, scoreKpi, timestampInKpiPeriod,
} from '../src/domain/kpi-period-calculations.ts';
import type {KpiObservation, KpiScoreInput} from '../src/domain/kpi-period-model.ts';

const input = (key: string, fields: Partial<KpiObservation> = {}): KpiObservation =>
  ({inputKey: key, sourceKey: `certified:${key}`, ...fields});
const near = (actual: number | null, expected: number) => {
  assert.notEqual(actual, null);
  assert.ok(Math.abs(actual! - expected) < 1e-9, `${actual} != ${expected}`);
};
const recorded = (value: string | number) => aggregateKpiMeasurements('SUM', [input('one', {value})]);
const scorecard = (): KpiScoreInput[] => [
  {kpiId: 1, weightBps: 4000, aggregate: recorded(99), target: '99.5', direction: 'HIGHER_IS_BETTER', accepted: true},
  {kpiId: 2, weightBps: 3500, aggregate: recorded(96), target: '98', direction: 'HIGHER_IS_BETTER', accepted: true},
  {kpiId: 3, weightBps: 2500, aggregate: recorded(5), target: '4', direction: 'LOWER_IS_BETTER', accepted: true},
];

test('KP1-A01 rate uses summed denominators rather than average percentages', () => {
  const result = aggregateKpiMeasurements('RATIO_OF_SUMS', [
    input('a', {numerator: 2, denominator: 10}), input('b', {numerator: 80, denominator: 100}),
  ]);
  assert.equal(result.state, 'RECORDED');
  near(result.actual, 8200 / 110);
  assert.equal(formatKpiNumber(result.exact), '74.55');
});

test('KP1-A02 observation weights and certified total/count both produce 4.7 hours', () => {
  for (const observations of [
    [input('a', {value: 2, sampleWeight: 10}), input('b', {value: 5, sampleWeight: 90})],
    [input('a', {total: 20, sampleWeight: 10}), input('b', {total: 450, sampleWeight: 90})],
  ]) {
    const result = aggregateKpiMeasurements('WEIGHTED_MEAN', observations);
    near(result.actual, 4.7);
    assert.equal(formatKpiNumber(result.exact), '4.70');
  }
});

test('KP1-A03 SUM retains decimal precision and LAST selects actual chronology', () => {
  assert.equal(aggregateKpiMeasurements('SUM', [input('a', {value: 10}), input('b', {value: 15})]).actual, 25);
  const decimal = aggregateKpiMeasurements('SUM', [input('a', {value: '0.1'}), input('b', {value: '0.2'})]);
  assert.deepEqual(decimal.exact, {numerator: '3', denominator: '10'});
  const last = aggregateKpiMeasurements('LAST', [
    input('new', {value: 15, observedAt: '2026-10-30T10:00:00+07:00', sequence: 2}),
    input('old', {value: 10, observedAt: '2026-10-01T00:00:00+07:00', sequence: 1}),
  ], {period: monthlyKpiPeriod('2026-10')});
  assert.equal(last.actual, 15);
});

test('KP1-A03 LAST rejects same-instant conflicting snapshots even with distinct sequences', () => {
  assert.throws(() => aggregateKpiMeasurements('LAST', [
    input('a', {value: 10, observedAt: '2026-10-01T00:00:00+07:00', sequence: 1}),
    input('b', {value: 15, observedAt: '2026-09-30T17:00:00Z', sequence: 2}),
  ]), /conflict|timestamp/i);
});

test('KP1-A04 weighted normalized scores yield 94.08 without rounding components', () => {
  const result = calculateKpiScorecard(scorecard());
  near(result.finalScore, 94.08470926058865);
  assert.equal(formatKpiNumber(result.finalExact), '94.08');
  assert.equal(result.scoreCoverageBps, 10000);
  assert.equal(result.effectiveWeightBps, 10000);
});

test('KP1-A05 missing 25 percent weight gives provisional 98.78 and no final score', () => {
  const rows = scorecard();
  rows[2].aggregate = aggregateKpiMeasurements('SUM', []);
  rows[2].accepted = false;
  const result = calculateKpiScorecard(rows);
  assert.equal(result.finalScore, null);
  assert.equal(result.scoreCoverageBps, 7500);
  assert.equal(formatKpiNumber(result.provisionalExact), '98.78');
});

test('KP1-A06 recorded zero, missing and zero denominator are not interchangeable', () => {
  const zero = recorded(0);
  assert.equal(zero.state, 'RECORDED');
  assert.equal(zero.actual, 0);
  assert.equal(scoreKpi(zero, 10, 'HIGHER_IS_BETTER').score, 0);
  assert.equal(scoreKpi(zero, 10, 'LOWER_IS_BETTER').score, 120);
  const missing = aggregateKpiMeasurements('SUM', []);
  assert.equal(missing.state, 'MISSING');
  assert.equal(missing.actual, null);
  const none = aggregateKpiMeasurements('RATIO_OF_SUMS', [input('none', {numerator: 0, denominator: 0})]);
  assert.equal(none.state, 'NO_ACTIVITY');
  assert.equal(scoreKpi(none, 10, 'HIGHER_IS_BETTER').score, null);
  assert.equal(aggregateKpiMeasurements('WEIGHTED_MEAN', [input('none', {total: 0, sampleWeight: 0})]).state, 'NO_ACTIVITY');
  assert.equal(aggregateKpiMeasurements('SUM', [], {unavailable: true}).state, 'UNAVAILABLE');
});

test('KP1-A07 zero target and invalid quantities never invent scores or infinity', () => {
  assert.deepEqual(scoreKpi(recorded(1), 0, 'HIGHER_IS_BETTER'),
    {score: null, exact: null, reason: 'TARGET_ZERO_UNSUPPORTED'});
  for (const value of [-1, NaN, Infinity, '1e3', '0.0000001', '100000000000000', '']) {
    assert.throws(() => recorded(value), /quantity|decimal|number|precision/i);
  }
  assert.throws(() => aggregateKpiMeasurements('RATIO_OF_SUMS', [input('bad', {numerator: 3, denominator: 2})]), /numerator/i);
  assert.throws(() => aggregateKpiMeasurements('WEIGHTED_MEAN', [input('bad', {total: 4, sampleWeight: 0})]), /weight|count/i);
  assert.throws(() => aggregateKpiMeasurements('WEIGHTED_MEAN', [input('bad', {value: 4, sampleWeight: 0.5})]), /weight|count/i);
});

test('weights must be explicit positive basis points totaling 10000 and KPI IDs unique', () => {
  for (const weights of [[4000, 3500, 2000], [4000, 6000, 0], [4000, 3500.5, 2499.5]]) {
    const rows = scorecard().map((row, index) => ({...row, weightBps: weights[index]}));
    assert.throws(() => calculateKpiScorecard(rows), /weight/i);
  }
  const repeated = scorecard(); repeated[1].kpiId = 1;
  assert.throws(() => calculateKpiScorecard(repeated), /duplicate|KPI/i);
  assert.throws(() => calculateKpiScorecard([]), /scorecard|KPI|weight/i);
});

test('KP1-A08 duplicate input/source keys and overlapping certified ranges are rejected', () => {
  assert.throws(() => aggregateKpiMeasurements('SUM', [input('a', {value: 10}), input('a', {value: 15})]), /duplicate/i);
  assert.throws(() => aggregateKpiMeasurements('SUM', [input('a', {value: 10}), input('b', {sourceKey: 'certified:a', value: 15})]), /duplicate/i);
  const period = monthlyKpiPeriod('2026-10');
  assert.throws(() => aggregateKpiMeasurements('SUM', [
    input('a', {value: 10, coverage: {start: '2026-10-01', endExclusive: '2026-10-20'}}),
    input('b', {value: 15, coverage: {start: '2026-10-19', endExclusive: '2026-11-01'}}),
  ], {period}), /overlap/i);
  const adjacent = aggregateKpiMeasurements('SUM', [
    input('a', {value: 10, coverage: {start: '2026-10-01', endExclusive: '2026-10-20'}}),
    input('b', {value: 15, coverage: {start: '2026-10-20', endExclusive: '2026-11-01'}}),
  ], {period});
  assert.equal(adjacent.actual, 25);
});

test('KP1-A13 monthly boundaries use Bangkok including leap February and year rollover', () => {
  const october = monthlyKpiPeriod('2026-10');
  assert.equal(october.startDate, '2026-10-01');
  assert.equal(october.endDateExclusive, '2026-11-01');
  assert.equal(timestampInKpiPeriod('2026-09-30T16:59:59.999Z', october), false);
  assert.equal(timestampInKpiPeriod('2026-09-30T17:00:00Z', october), true);
  assert.equal(timestampInKpiPeriod('2026-10-31T17:00:00Z', october), false);
  assert.equal(monthlyKpiPeriod('2028-02').endDateExclusive, '2028-03-01');
  assert.equal(monthlyKpiPeriod('2026-12').endDateExclusive, '2027-01-01');
  for (const month of ['2026-13', '2026-00', '2026-2', 'not-a-month']) assert.throws(() => monthlyKpiPeriod(month), /month|period/i);
  assert.throws(() => aggregateKpiMeasurements('LAST', [input('a', {value: 2, observedAt: '2026-11-01T00:00:00+07:00', sequence: 1})], {period: october}), /period/i);
});

test('display rounds half up once, including the full NUMERIC(20,6) range', () => {
  assert.equal(formatKpiNumber(recorded('1.005').exact), '1.01');
  assert.equal(formatKpiNumber(recorded('99999999999999.999999').exact), '100000000000000.00');
  assert.equal(formatKpiNumber(null), '—');
});

test('unaccepted observations cannot produce a final score; certified no-activity may be explicitly excluded', () => {
  const rows = scorecard(); rows[0].accepted = false;
  assert.equal(calculateKpiScorecard(rows).finalScore, null);
  const noActivity = scorecard();
  noActivity[2].aggregate = aggregateKpiMeasurements('WEIGHTED_MEAN', [input('zero', {total: 0, sampleWeight: 0})]);
  noActivity[2].exclusion = {reason: 'Certified no activity', reviewerId: 'reviewer'};
  const result = calculateKpiScorecard(noActivity);
  assert.equal(result.excludedWeightBps, 2500);
  assert.equal(result.effectiveWeightBps, 7500);
  assert.equal(result.scoreCoverageBps, 10000);
  assert.equal(formatKpiNumber(result.finalExact), '98.78');
  noActivity[2].aggregate = aggregateKpiMeasurements('SUM', []);
  assert.throws(() => calculateKpiScorecard(noActivity), /exclu|activity|missing/i);
});

test('large exact scorecard denominators do not overflow the approximate result', () => {
  const rows: KpiScoreInput[] = Array.from({length: 100}, (_, index) => ({
    kpiId: index + 1, weightBps: 100, aggregate: recorded(900000000),
    target: String(1000000007 + index * 2), direction: 'HIGHER_IS_BETTER', accepted: true,
  }));
  const result = calculateKpiScorecard(rows);
  const expected = rows.reduce((sum, row) => sum + 90000000000 / Number(row.target), 0) / rows.length;
  assert.ok(Number.isFinite(result.finalScore));
  near(result.finalScore, expected);
  assert.equal(formatKpiNumber(result.finalExact), '90.00');
});

test('invalid timestamp dates, metadata and ambiguous quantities are rejected', () => {
  const october = monthlyKpiPeriod('2026-10');
  for (const observedAt of ['2026-02-30T00:00:00Z', '2026-10-01T24:00:00Z', '2026-10-01T00:00:00']) {
    assert.throws(() => timestampInKpiPeriod(observedAt, october), /timestamp|date/i);
  }
  assert.throws(() => aggregateKpiMeasurements('SUM', [input('a', {sourceKey: '', value: 1})]), /key/i);
  assert.throws(() => aggregateKpiMeasurements('SUM', [input('a', {value: 1, total: 1})]), /quantity|field/i);
  assert.throws(() => aggregateKpiMeasurements('WEIGHTED_MEAN', [input('a', {value: 1, total: 1, sampleWeight: 1})]), /quantity/i);
  assert.throws(() => aggregateKpiMeasurements('LAST', [input('a', {value: 1, observedAt: '2026-10-01T00:00:00Z'})]), /sequence/i);
});

test('pure calculations leave caller-owned observations and scorecard unchanged', () => {
  const observations = [input('a', {value: '10.25'})];
  const before = structuredClone(observations);
  aggregateKpiMeasurements('SUM', observations);
  assert.deepEqual(observations, before);
  const rows = scorecard(), copy = structuredClone(rows);
  calculateKpiScorecard(rows);
  assert.deepEqual(rows, copy);
});
