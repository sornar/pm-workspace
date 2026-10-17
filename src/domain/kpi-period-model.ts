import type {AccessState} from './access.ts';
import type {Member} from './model.ts';

/** KP1 period contracts are separate from legacy current-KPI rows and ratings. */
export type KpiDecimal = string | number;
export type KpiAggregation = 'RATIO_OF_SUMS' | 'WEIGHTED_MEAN' | 'SUM' | 'LAST';
export type KpiDirection = 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER';

/** JSON-safe rational result; display conversion must not round intermediate values. */
export interface KpiExact {numerator: string; denominator: string;}
export interface KpiPeriod {
  month: string;
  startDate: string;
  endDateExclusive: string;
  timeZone: 'Asia/Bangkok';
}
export interface KpiCoverage {start: string; endExclusive: string;}
export interface KpiObservation {
  inputKey: string;
  sourceKey: string;
  value?: KpiDecimal;
  numerator?: KpiDecimal;
  denominator?: KpiDecimal;
  total?: KpiDecimal;
  sampleWeight?: number;
  observedAt?: string;
  sequence?: number;
  coverage?: KpiCoverage;
}
export type KpiAggregate =
  | {state: 'RECORDED'; actual: number; exact: KpiExact}
  | {state: 'MISSING' | 'NO_ACTIVITY' | 'INVALID' | 'UNAVAILABLE'; actual: null; exact: null};
export interface KpiAggregateOptions {period?: KpiPeriod; unavailable?: boolean;}
export interface KpiScore {score: number | null; exact: KpiExact | null; reason: string | null;}
export interface KpiScoreInput {
  kpiId: number;
  weightBps: number;
  aggregate: KpiAggregate;
  target: KpiDecimal;
  direction: KpiDirection;
  accepted: boolean;
  exclusion?: {reason: string; reviewerId: string};
}
export interface KpiScorecard {
  finalScore: number | null;
  finalExact: KpiExact | null;
  provisionalScore: number | null;
  provisionalExact: KpiExact | null;
  scoreCoverageBps: number;
  effectiveWeightBps: number;
  excludedWeightBps: number;
}

export interface KpiInputSlot {
  inputKey: string;
  required: boolean;
  coverage?: KpiCoverage;
  sourceContract: string;
}
export interface KpiCycleDefinition {
  kpiId: number;
  definitionVersion: number;
  title: string;
  unit: string;
  aggregation: KpiAggregation;
  direction: KpiDirection;
  target: KpiDecimal;
  /** Optional immutable current-source target; does not change the legacy KPI. */
  sourceTarget?: KpiDecimal;
  weightBps: number;
  editorIds: string[];
  slots: KpiInputSlot[];
}
/** Trusted server context, refreshed at each command; never accepted from a client envelope. */
export interface KpiPeriodActorContext {
  scope: string;
  actor: Member;
  access?: AccessState;
  activeTeamIds: readonly string[];
  activeMemberIds: readonly string[];
}
export interface KpiMeasurementInput {
  kpiId: number;
  observation: KpiObservation;
  evidence: {reference: string; contentHash: string};
  attested: boolean;
  reason: string;
}
export interface KpiMeasurementRef {kpiId: number; inputKey: string; revision: number;}
export interface KpiMeasurementRevision extends KpiMeasurementInput {
  revision: number;
  supersedesRevision: number | null;
  recordedBy: string;
  recordedAt: string;
  workingRevision: number;
}
export interface KpiMeasurementReview extends KpiMeasurementRef {
  workingRevision: number;
  submissionVersion: number;
  reviewerId: string;
  reviewedAt: string;
}
export interface KpiCycleExclusion {
  kpiId: number;
  workingRevision: number;
  submissionVersion: number;
  reason: string;
  reviewerId: string;
  createdAt: string;
}
export interface KpiCycleSummaryRow {
  kpiId: number;
  aggregate: KpiAggregate;
  accepted: boolean;
  missingInputKeys: string[];
  unattestedInputKeys: string[];
  unreviewedInputKeys: string[];
  exclusion?: {reason: string; reviewerId: string};
}
export interface KpiCycleSummary {
  rows: KpiCycleSummaryRow[];
  requiredSlots: number;
  acceptedRequiredSlots: number;
  scorecard: KpiScorecard;
}
export interface KpiCyclePublication {
  revision: number;
  manifest: KpiCycleDefinition[];
  measurementRefs: KpiMeasurementRef[];
  summary: KpiCycleSummary;
  formulaVersion: 'kp1-v1';
  publishedBy: string;
  publishedAt: string;
}
export interface KpiCycleTerms {kpiId: number; target: KpiDecimal; weightBps: number;}
export interface KpiAmendment {
  id: string;
  originalPublishedRevision: number;
  changes: KpiMeasurementInput[];
  terms?: KpiCycleTerms[];
  reason: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
}
export interface KpiCycleState {
  id: string;
  scope: string;
  teamId: string;
  periodSchemeId: string;
  period: KpiPeriod;
  manifest: KpiCycleDefinition[];
  status: 'OPEN' | 'IN_REVIEW' | 'CLOSED';
  version: number;
  workingRevision: number;
  publishedRevision: number | null;
  submission: {version: number; actorId: string; at: string} | null;
  measurements: KpiMeasurementRevision[];
  reviews: KpiMeasurementReview[];
  exclusions: KpiCycleExclusion[];
  publications: KpiCyclePublication[];
  amendments: KpiAmendment[];
  events: {version: number; action: string; actorId: string; at: string; reason: string}[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
export type KpiPeriodCommand =
  | {type: 'CREATE_KPI_CYCLE'; id: string; teamId: string; periodSchemeId: string; month: string; manifest: KpiCycleDefinition[]}
  | ({type: 'SAVE_KPI_MEASUREMENT'; version: number} & KpiMeasurementInput)
  | {type: 'SUBMIT_KPI_CYCLE'; version: number}
  | {type: 'REVIEW_KPI_MEASUREMENT'; version: number; kpiId: number; inputKey: string; measurementRevision: number}
  | {type: 'RETURN_KPI_CYCLE'; version: number; reason: string}
  | {type: 'CLOSE_KPI_CYCLE'; version: number}
  | {type: 'EXCLUDE_KPI_NO_ACTIVITY'; version: number; kpiId: number; reason: string}
  | {type: 'REQUEST_KPI_AMENDMENT'; version: number; reason: string; changes: KpiMeasurementInput[]; terms?: KpiCycleTerms[]}
  | {type: 'DECIDE_KPI_AMENDMENT'; version: number; amendmentId: string; approved: boolean; reason: string};
