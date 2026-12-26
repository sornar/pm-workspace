import type {
  KpiAggregate, KpiAggregateOptions, KpiAggregation, KpiCoverage, KpiDecimal,
  KpiDirection, KpiExact, KpiObservation, KpiPeriod, KpiScore, KpiScorecard, KpiScoreInput,
} from './kpi-period-model.ts';

type Fraction = readonly [bigint, bigint];
const ZERO: Fraction = [0n, 1n];
const CAP: Fraction = [120n, 1n];
const invalid = (message: string): never => {throw new RangeError(message);};
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function fraction(numerator: bigint, denominator = 1n): Fraction {
  if (numerator < 0n || denominator <= 0n) invalid('Invalid non-negative quantity or denominator');
  let a = numerator, b = denominator;
  while (b) [a, b] = [b, a % b];
  return [numerator / a, denominator / a];
}
const add = (a: Fraction, b: Fraction): Fraction => fraction(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const multiply = (a: Fraction, b: Fraction): Fraction => fraction(a[0] * b[0], a[1] * b[1]);
const divide = (a: Fraction, b: Fraction): Fraction => fraction(a[0] * b[1], a[1] * b[0]);
const compare = (a: Fraction, b: Fraction): bigint => a[0] * b[1] - b[0] * a[1];
const exact = (value: Fraction): KpiExact => ({numerator: String(value[0]), denominator: String(value[1])});
function approximate(value: Fraction): number {
  const numerator = Number(value[0]), denominator = Number(value[1]);
  if (Number.isFinite(numerator) && Number.isFinite(denominator)) return numerator / denominator;
  // Only the number projection uses leading digits; the canonical fraction remains exact.
  const n = String(value[0]), d = String(value[1]), a = n.slice(0, 17), b = d.slice(0, 17);
  return Number(a) / Number(b) * 10 ** (n.length - a.length - d.length + b.length);
}

/** Preserve NUMERIC(20,6) inputs exactly; exponent notation and silent rounding are rejected. */
function quantity(value: unknown): Fraction {
  if (typeof value !== 'string' && typeof value !== 'number') invalid('Quantity must be a decimal number');
  const raw = String(value);
  if (!/^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/.test(raw)) invalid('Invalid quantity, decimal precision or number range');
  const [whole, decimal = ''] = raw.split('.');
  return fraction(BigInt(whole + decimal), 10n ** BigInt(decimal.length));
}
/** Shared decimal validation for the period command boundary. */
export function validateKpiQuantity(value: unknown): KpiDecimal {
  quantity(value);
  return value as KpiDecimal;
}
export function sameKpiQuantity(a: KpiDecimal, b: KpiDecimal): boolean {
  return compare(quantity(a), quantity(b)) === 0n;
}
export function kpiTimestampMilliseconds(value: unknown): number {return timestamp(value);}
function unpack(value: KpiExact): Fraction {
  if (!value || typeof value.numerator !== 'string' || typeof value.denominator !== 'string'
    || !/^\d+$/.test(value.numerator) || !/^[1-9]\d*$/.test(value.denominator)) {
    invalid('Invalid exact quantity');
  }
  return fraction(BigInt(value.numerator), BigInt(value.denominator));
}
function recorded(value: Fraction): KpiAggregate {
  const actual = approximate(value);
  if (!Number.isFinite(actual)) invalid('Aggregate number range exceeded');
  return {state: 'RECORDED', actual, exact: exact(value)};
}
function absent(state: 'MISSING' | 'NO_ACTIVITY' | 'UNAVAILABLE'): KpiAggregate {
  return {state, actual: null, exact: null};
}
function checkedDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('Invalid period date');
  const date = new Date(value as string);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid('Invalid period date');
  return value as string;
}
function timestamp(value: unknown): number {
  if (typeof value !== 'string') invalid('A timestamp with timezone is required');
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value as string);
  if (!parts) invalid('Invalid timestamp or timezone');
  checkedDate(parts![1]);
  if (Number(parts![2]) > 23 || Number(parts![3]) > 59 || Number(parts![4]) > 59) invalid('Invalid timestamp');
  if (parts![5] !== 'Z' && (Number(parts![5].slice(1, 3)) > 23 || Number(parts![5].slice(4)) > 59)) invalid('Invalid timestamp timezone');
  const result = Date.parse(value as string);
  if (!Number.isFinite(result)) invalid('Invalid timestamp');
  return result;
}
export function monthlyKpiPeriod(month: string): KpiPeriod {
  if (typeof month !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) invalid('Invalid monthly KPI period');
  const year = Number(month.slice(0, 4)), number = Number(month.slice(5));
  if (year < 1 || (year === 9999 && number === 12)) invalid('Monthly KPI period outside supported date range');
  const next = number === 12 ? `${String(year + 1).padStart(4, '0')}-01` : `${month.slice(0, 4)}-${String(number + 1).padStart(2, '0')}`;
  return {month, startDate: `${month}-01`, endDateExclusive: `${next}-01`, timeZone: 'Asia/Bangkok'};
}
function validatePeriod(period: KpiPeriod): void {
  if (!period) invalid('KPI period is required');
  const expected = monthlyKpiPeriod(period.month);
  if (period.startDate !== expected.startDate || period.endDateExclusive !== expected.endDateExclusive
    || period.timeZone !== expected.timeZone) invalid('Invalid monthly KPI period boundaries');
}
export function timestampInKpiPeriod(value: string, period: KpiPeriod): boolean {
  validatePeriod(period);
  const instant = timestamp(value);
  return instant >= Date.parse(`${period.startDate}T00:00:00+07:00`)
    && instant < Date.parse(`${period.endDateExclusive}T00:00:00+07:00`);
}
function observationKeys(rows: readonly KpiObservation[], period?: KpiPeriod): void {
  const inputKeys = new Set<string>(), sourceKeys = new Set<string>();
  const ranges: KpiCoverage[] = [];
  for (const row of rows) {
    if (!row || !nonempty(row.inputKey) || !nonempty(row.sourceKey)) invalid('Input and source keys are required');
    if (inputKeys.has(row.inputKey) || sourceKeys.has(row.sourceKey)) invalid('Duplicate input or source key');
    inputKeys.add(row.inputKey); sourceKeys.add(row.sourceKey);
    if (row.observedAt !== undefined) {
      timestamp(row.observedAt);
      if (period && !timestampInKpiPeriod(row.observedAt, period)) invalid('Observation outside KPI period');
    }
    if (row.sequence !== undefined && (!Number.isSafeInteger(row.sequence) || row.sequence < 0)) invalid('Invalid observation sequence');
    if (row.coverage !== undefined) {
      const start = checkedDate(row.coverage?.start), endExclusive = checkedDate(row.coverage?.endExclusive);
      if (start >= endExclusive || (period && (start < period.startDate || endExclusive > period.endDateExclusive))) invalid('Invalid coverage period');
      ranges.push({start, endExclusive});
    }
  }
  ranges.sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].endExclusive) invalid('Certified coverage ranges overlap');
  }
}
function shape(row: KpiObservation, allowed: readonly string[]): void {
  for (const key of ['value', 'total', 'numerator', 'denominator', 'sampleWeight'] as const) {
    if (row[key] !== undefined && !allowed.includes(key)) invalid('Invalid quantity fields for aggregation');
  }
}

/** Pure arithmetic only. Review, permissions and source attestations belong to the cycle engine. */
export function aggregateKpiMeasurements(aggregation: KpiAggregation, rows: readonly KpiObservation[], options: KpiAggregateOptions = {}): KpiAggregate {
  if (!['SUM', 'LAST', 'RATIO_OF_SUMS', 'WEIGHTED_MEAN'].includes(aggregation)) invalid('Unknown KPI aggregation');
  if (!Array.isArray(rows)) invalid('KPI observations must be an array');
  if (options.period) validatePeriod(options.period);
  if (options.unavailable !== undefined && typeof options.unavailable !== 'boolean') invalid('Invalid availability state');
  observationKeys(rows, options.period);
  if (options.unavailable) return absent('UNAVAILABLE');
  if (!rows.length) return absent('MISSING');
  if (aggregation === 'SUM') {
    return recorded(rows.reduce((sum, row) => {shape(row, ['value']); return add(sum, quantity(row.value));}, ZERO));
  }
  if (aggregation === 'LAST') {
    const snapshots = rows.map(row => {
      shape(row, ['value']);
      if (row.sequence === undefined) invalid('A stable snapshot sequence is required');
      return {instant: timestamp(row.observedAt), sequence: row.sequence!, value: quantity(row.value)};
    }).sort((a, b) => a.instant - b.instant || a.sequence - b.sequence);
    for (let i = 1; i < snapshots.length; i++) {
      if (snapshots[i].instant === snapshots[i - 1].instant && compare(snapshots[i].value, snapshots[i - 1].value) !== 0n) invalid('Conflicting snapshot timestamp');
    }
    return recorded(snapshots[snapshots.length - 1].value);
  }
  let numerator: Fraction = ZERO, denominator: Fraction = ZERO;
  for (const row of rows) {
    if (aggregation === 'RATIO_OF_SUMS') {
      shape(row, ['numerator', 'denominator']);
      const n = quantity(row.numerator), d = quantity(row.denominator);
      if (compare(n, d) > 0n) invalid('Numerator cannot exceed denominator');
      numerator = add(numerator, n); denominator = add(denominator, d);
    } else {
      shape(row, ['value', 'total', 'sampleWeight']);
      if (!Number.isSafeInteger(row.sampleWeight) || row.sampleWeight! < 0) invalid('Sample weight/count must be a non-negative integer');
      if ((row.value === undefined) === (row.total === undefined)) invalid('Choose exactly one quantity: value or certified total');
      const weight = fraction(BigInt(row.sampleWeight!));
      const value = quantity(row.total ?? row.value);
      if (weight[0] === 0n && value[0] !== 0n) invalid('Nonzero quantity with zero sample weight/count');
      numerator = add(numerator, row.total === undefined ? multiply(value, weight) : value);
      denominator = add(denominator, weight);
    }
  }
  if (denominator[0] === 0n) return absent('NO_ACTIVITY');
  const mean = divide(numerator, denominator);
  return recorded(aggregation === 'RATIO_OF_SUMS' ? multiply(mean, [100n, 1n]) : mean);
}
export function scoreKpi(aggregate: KpiAggregate, target: KpiDecimal, direction: KpiDirection): KpiScore {
  if (!['HIGHER_IS_BETTER', 'LOWER_IS_BETTER'].includes(direction)) invalid('Unknown KPI direction');
  const goal = quantity(target);
  if (!goal[0]) return {score: null, exact: null, reason: 'TARGET_ZERO_UNSUPPORTED'};
  if (aggregate.state !== 'RECORDED') {
    if (!['MISSING', 'NO_ACTIVITY', 'INVALID', 'UNAVAILABLE'].includes(aggregate.state)) invalid('Invalid aggregate state');
    return {score: null, exact: null, reason: aggregate.state};
  }
  const actual = unpack(aggregate.exact);
  const ratio = direction === 'HIGHER_IS_BETTER' ? divide(actual, goal) : actual[0] ? divide(goal, actual) : CAP;
  const uncapped = multiply(ratio, [100n, 1n]), value = compare(uncapped, CAP) > 0n ? CAP : uncapped;
  return {score: approximate(value), exact: exact(value), reason: null};
}
export function calculateKpiScorecard(rows: readonly KpiScoreInput[]): KpiScorecard {
  if (!Array.isArray(rows) || !rows.length) invalid('Scorecard requires KPI inputs and explicit weights');
  const ids = new Set<number>();
  let total = 0, excluded = 0, scored = 0, allAccepted = true, weighted: Fraction = ZERO;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.kpiId) || row.kpiId < 1 || ids.has(row.kpiId)) invalid('Invalid or duplicate KPI ID');
    ids.add(row.kpiId);
    if (!Number.isInteger(row.weightBps) || row.weightBps < 1 || row.weightBps > 10000) invalid('Weight must be positive integer basis points');
    if (typeof row.accepted !== 'boolean') invalid('Accepted state must be explicit');
    total += row.weightBps;
    const score = scoreKpi(row.aggregate, row.target, row.direction);
    if (row.exclusion !== undefined) {
      if (row.aggregate.state !== 'NO_ACTIVITY' || !row.accepted || !nonempty(row.exclusion?.reason) || !nonempty(row.exclusion?.reviewerId)) invalid('Only accepted no-activity can be excluded with reviewer and reason');
      excluded += row.weightBps;
      continue;
    }
    if (!row.accepted || !score.exact) allAccepted = false;
    if (score.exact) {
      scored += row.weightBps;
      weighted = add(weighted, multiply(unpack(score.exact), [BigInt(row.weightBps), 1n]));
    }
  }
  if (total !== 10000) invalid('Scorecard weights must total 10000 basis points');
  const effective = total - excluded;
  const value = scored ? divide(weighted, [BigInt(scored), 1n]) : null;
  const final = allAccepted && effective > 0 && scored === effective ? value : null;
  return {finalScore: final ? approximate(final) : null, finalExact: final ? exact(final) : null,
    provisionalScore: value ? approximate(value) : null, provisionalExact: value ? exact(value) : null,
    scoreCoverageBps: effective ? scored * 10000 / effective : 0,
    effectiveWeightBps: effective, excludedWeightBps: excluded};
}
/** Keep exact NUMERIC(20,6) values visible next to their target. A ratio or
 * mean can have more precision than its inputs, so mark any approximation. */
export function formatKpiActual(value: KpiExact | null): string {
  if (value === null) return '—';
  const [n, d] = unpack(value), scale = 1_000_000n, scaled = n * scale;
  if (n > 0n && scaled < d) return '<0.000001';
  const remainder = scaled % d;
  const units = scaled / d + (remainder * 2n >= d ? 1n : 0n);
  let decimals = String(units % scale).padStart(6, '0');
  while (decimals.length > 2 && decimals.endsWith('0')) decimals = decimals.slice(0, -1);
  return (remainder ? '≈' : '') + String(units / scale) + '.' + decimals;
}

/** Round scores half up without going through the approximate number projection. */
export function formatKpiNumber(value: KpiExact | null): string {
  if (value === null) return '—';
  const [n, d] = unpack(value), scaled = n * 100n;
  const cents = scaled / d + (scaled % d * 2n >= d ? 1n : 0n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}
