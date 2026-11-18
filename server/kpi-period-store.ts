import type {Member} from '../src/domain/model.ts';
import type {AccessState} from '../src/domain/access.ts';
import type {KpiCycleState, KpiMeasurementRevision, KpiCyclePublication, KpiPeriodActorContext} from '../src/domain/kpi-period-model.ts';
import {fail} from '../src/domain/validation.ts';
import {memorySavepoint,type SavepointResult} from './period-savepoints.ts';
import {validatePeriodReceipt,type PeriodReceipt} from './period-receipt-validator.ts';

export interface KpiPeriodSource {
  id: number;
  teamId: string;
  title: string;
  unit: string;
  definitionVersion: number;
  target: string | number;
}
export type KpiPeriodReceipt=PeriodReceipt;
export function requirePeriodReceipt(value:unknown):KpiPeriodReceipt {
  try{return validatePeriodReceipt(value);}catch{return fail('RECEIPT_CORRUPT','KPI period receipt cannot be verified.',503);}
}
export interface KpiPeriodAudit {
  scope: string; cycleId: string; requestId: string; actorId: string;
  action: string; beforeVersion: number | null; afterVersion: number; at: string;
}
export interface KpiPeriodReadQuery {
  visibleTeamIds: readonly string[] | null;
  teamId?: string; month?: string; limit: number; offset: number;
}
export interface KpiPeriodCyclePage {items: KpiCycleState[]; total: number;}
export function pageKpiPeriodCycles(scope:string,cycles:readonly KpiCycleState[],query:KpiPeriodReadQuery):KpiPeriodCyclePage {
  const rows=cycles.filter(row=>row.scope===scope && (query.visibleTeamIds===null||query.visibleTeamIds.includes(row.teamId))
    && (!query.teamId||row.teamId===query.teamId) && (!query.month||row.period.month===query.month))
    .sort((a,b)=>b.period.month.localeCompare(a.period.month)||Buffer.compare(Buffer.from(a.id),Buffer.from(b.id)));
  return {items:structuredClone(rows.slice(query.offset,query.offset+query.limit)),total:rows.length};
}
export interface KpiPeriodTransaction {
  withSavepoint<T>(work:()=>Promise<T>):Promise<SavepointResult<T>>;
  context(actorId: string): Promise<KpiPeriodActorContext>;
  kpis(ids: number[]): Promise<KpiPeriodSource[]>;
  catalog(query: {teamId:string;limit:number;offset:number}): Promise<{items:KpiPeriodSource[];total:number}>;
  memberReferences(ids: readonly string[]): Promise<{id:string;name:string}[]>;
  readCycle(id: string): Promise<KpiCycleState | null>;
  listCycles(query: KpiPeriodReadQuery): Promise<KpiPeriodCyclePage>;
  writeCycle(cycle: KpiCycleState): Promise<void>;
  appendMeasurement(row: KpiMeasurementRevision, cycleId: string): Promise<void>;
  appendPublication(row: KpiCyclePublication, cycleId: string): Promise<void>;
  readReceipt(actorId: string, requestId: string): Promise<KpiPeriodReceipt | null>;
  writeReceipt(actorId: string, requestId: string, receipt: KpiPeriodReceipt): Promise<void>;
  audit(event: KpiPeriodAudit): Promise<void>;
  assertWritable(): Promise<void>;
}
export interface KpiPeriodStore {
  readonly scope: string;
  transaction<T>(scope: string, work: (tx: KpiPeriodTransaction) => Promise<T>): Promise<T>;
}
export interface MemoryKpiPeriodInit {
  scope: string; members: Member[]; access: AccessState; activeTeamIds: string[]; kpis: KpiPeriodSource[];
}
interface MemoryLedger {
  cycles: Record<string, KpiCycleState>;
  receipts: Record<string, KpiPeriodReceipt>;
  audit: KpiPeriodAudit[];
  measurements: Array<{cycleId: string; row: KpiMeasurementRevision}>;
  publications: Array<{cycleId: string; row: KpiCyclePublication}>;
}
/** Strictly isolated KP1 sidecar. Mutations only publish after the entire callback succeeds. */
export class MemoryKpiPeriodStore implements KpiPeriodStore {
  readonly scope: string;
  private catalog: MemoryKpiPeriodInit;
  private state: MemoryLedger = {cycles: {}, receipts: {}, audit: [], measurements: [], publications: []};
  private pending: Promise<unknown> = Promise.resolve();
  private failAudit = false;
  private readOnly = false;
  private contextVersion = 0;
  constructor(input: MemoryKpiPeriodInit) {
    this.scope = input.scope;
    this.catalog = structuredClone(input);
  }
  updateAccess(edit: (access: AccessState) => void): void {this.contextVersion++;edit(this.catalog.access);}
  updateKpis(edit: (kpis: KpiPeriodSource[]) => void): void {this.contextVersion++;edit(this.catalog.kpis);}
  failNextAudit(): void {this.failAudit = true;}
  setReadOnly(value: boolean): void {if(this.readOnly!==value)this.contextVersion++;this.readOnly = value;}
  auditEvents(): KpiPeriodAudit[] {return structuredClone(this.state.audit);}
  measurementHistory(): MemoryLedger['measurements'] {return structuredClone(this.state.measurements);}
  publicationHistory(): MemoryLedger['publications'] {return structuredClone(this.state.publications);}
  transaction<T>(scope: string, work: (tx: KpiPeriodTransaction) => Promise<T>): Promise<T> {
    const op = this.pending.then(async () => {
      if (scope !== this.scope) fail('FORBIDDEN', 'Unknown KPI workspace.', 403);
      let next = structuredClone(this.state);
      const source = structuredClone(this.catalog),contextVersion=this.contextVersion;
      const tx: KpiPeriodTransaction = {
        withSavepoint:memorySavepoint(()=>next,snapshot=>{next=snapshot;}),
        context: async actorId => {
          const actor = source.members.find(row => row.id === actorId && row.active);
          if (!actor) fail('FORBIDDEN', 'Actor is inactive or missing.', 403);
          return {scope: source.scope, actor, access: source.access, activeTeamIds: source.activeTeamIds,
            activeMemberIds: source.members.filter(row => row.active).map(row => row.id)};
        },
        kpis: async ids => structuredClone(source.kpis.filter(row => ids.includes(row.id))),
        catalog: async query => {
          const rows=source.kpis.filter(row=>row.teamId===query.teamId).sort((a,b)=>a.id-b.id);
          return {items:structuredClone(rows.slice(query.offset,query.offset+query.limit)),total:rows.length};
        },
        memberReferences: async ids => source.members.filter(row=>row.active&&ids.includes(row.id))
          .sort((a,b)=>Buffer.compare(Buffer.from(a.id),Buffer.from(b.id))).map(({id,name})=>({id,name})),
        readCycle: async id => structuredClone(next.cycles[id] ?? null),
        listCycles: async query => pageKpiPeriodCycles(source.scope,Object.values(next.cycles),query),
        writeCycle: async cycle => {
          if (cycle.scope !== source.scope) fail('FORBIDDEN', 'Wrong KPI scope.', 403);
          if (!next.cycles[cycle.id]) {
            if (Object.values(next.cycles).some(row => row.teamId === cycle.teamId
              && row.periodSchemeId === cycle.periodSchemeId && row.period.month === cycle.period.month)) {
              fail('CONFLICT', 'An active cycle already exists for this Team and month.', 409);
            }
          }
          next.cycles[cycle.id] = structuredClone(cycle);
        },
        appendMeasurement: async (row, cycleId) => {
          if (next.measurements.some(item => item.cycleId === cycleId && item.row.kpiId === row.kpiId
            && item.row.observation.inputKey === row.observation.inputKey && item.row.revision === row.revision)) {
            fail('CONFLICT', 'Measurement revision already exists.', 409);
          }
          next.measurements.push({cycleId, row: structuredClone(row)});
        },
        appendPublication: async (row, cycleId) => {
          if (next.publications.some(item => item.cycleId === cycleId && item.row.revision === row.revision)) {
            fail('CONFLICT', 'Publication revision already exists.', 409);
          }
          next.publications.push({cycleId, row: structuredClone(row)});
        },
        readReceipt: async (actorId, id) => {
          const key=JSON.stringify([actorId,id]);
          return Object.hasOwn(next.receipts,key)?requirePeriodReceipt(next.receipts[key]):null;
        },
        writeReceipt: async (actorId, id, receipt) => {
          const key = JSON.stringify([actorId, id]);
          if (Object.hasOwn(next.receipts,key)) fail('CONFLICT', 'KPI request receipt already exists.', 409);
          next.receipts[key] = requirePeriodReceipt(receipt);
        },
        audit: async event => {
          if (this.failAudit) {this.failAudit = false; throw new Error('TEST_AUDIT_FAILURE');}
          next.audit.push(structuredClone(event));
        },
        assertWritable: async () => {if (this.readOnly) fail('READ_ONLY', 'Workspace is read-only.', 503);},
      };
      const result = await work(tx);
      if(this.contextVersion!==contextVersion)fail('AUTHORITY_CHANGED','KPI context changed during the transaction.',503);
      this.state = next;
      return structuredClone(result);
    });
    this.pending = op.catch(() => {});
    return op;
  }
}
