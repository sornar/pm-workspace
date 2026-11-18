import {createHash} from 'node:crypto';
import {kpiPeriodEditor,type KpiPeriodCatalogQuery,type KpiPeriodCatalogPage} from '../src/domain/kpi-period-edit-view.ts';
import {parseKpiBackfillRequest,previewKpiBackfill} from '../src/domain/kpi-period-backfill.ts';
import {kpiPeriodCard,kpiPeriodDetail,kpiPeriodHistory,type KpiPeriodQuery,type KpiPeriodList} from '../src/domain/kpi-period-view.ts';
import {actorScope} from '../src/domain/access.ts';
import {applyKpiPeriodCommand, kpiPeriodCapabilities} from '../src/domain/kpi-period-engine.ts';
import {parseKpiPeriodEnvelope,kpiPeriodCycleId} from '../src/domain/kpi-period-envelope.ts';
import type {KpiCycleState, KpiPeriodActorContext, KpiPeriodCommand} from '../src/domain/kpi-period-model.ts';
import {DomainError,fail, identifier} from '../src/domain/validation.ts';
import {envelopeDigest} from '../src/lib/bound-envelope-digest.ts';
import type {KpiPeriodStore, KpiPeriodSource, KpiPeriodTransaction} from './kpi-period-store.ts';
import {canAuthorizePeriodTerminal} from './period-terminal-context.ts';
import {eligiblePeriodRejection,type PeriodRejection} from './period-receipt-validator.ts';

function digest(value: unknown): string {
  const sort = (item: unknown): unknown => item && typeof item === 'object'
    ? Array.isArray(item) ? item.map(sort)
      : Object.fromEntries(Object.keys(item).sort().map(key => [key, sort((item as Record<string, unknown>)[key])]))
    : item;
  return createHash('sha256').update(JSON.stringify(sort(value))).digest('hex');
}
function requestId(value: unknown): string {
  const id = identifier(value);
  if (id.length < 8 || id.length > 120) fail('VALIDATION', 'Stable request ID required.');
  return id;
}
function terminalError(rejection:PeriodRejection,message?:string):DomainError {
  const error=new DomainError(rejection.code,message??'The original KPI period request was rejected. Refresh authorized data before another request.',rejection.status);
  return Object.assign(error,{outcome:'rejected'});
}
function checkActor(ctx: KpiPeriodActorContext, expectedSubject?: string): void {
  // Subject comes only from the verified HTTP session, never the command envelope.
  if (expectedSubject !== undefined && (!expectedSubject || ctx.actor.googleSub !== expectedSubject)) {
    fail('FORBIDDEN', 'The current account no longer matches this session.', 403);
  }
  if (!ctx.actor.active || !ctx.activeMemberIds.includes(ctx.actor.id) || !ctx.scope) {
    fail('FORBIDDEN', 'No active workspace authority.', 403);
  }
  const scope = actorScope(ctx.access, ctx.actor);
  if (scope.workspaceRole !== 'WORKSPACE_ADMIN' && scope.visibleTeamIds.size === 0) fail('FORBIDDEN', 'No active Team authority.', 403);
}
function readAllowed(ctx: KpiPeriodActorContext, cycle: KpiCycleState): void {
  if (cycle.scope !== ctx.scope) fail('FORBIDDEN', 'Cycle belongs to another workspace.', 403);
  const scope = actorScope(ctx.access, ctx.actor);
  const editors = cycle.manifest.flatMap(row => row.editorIds);
  if (!kpiPeriodCapabilities(scope, cycle.teamId, editors, ctx.access?.cutover?.mode ?? 'COMPATIBILITY').read) {
    fail('FORBIDDEN', 'Cycle is outside the current Team scope.', 403);
  }
}
/** The access check and preview share the same Team-read rule. */
function requireBackfillRead(ctx:KpiPeriodActorContext,teamId:string):void {
  const scope=actorScope(ctx.access,ctx.actor),mode=ctx.access?.cutover?.mode??'COMPATIBILITY';
  if(!ctx.activeTeamIds.includes(teamId)||!kpiPeriodCapabilities(scope,teamId,[],mode).read)
    fail('FORBIDDEN','KPI backfill Team is not accessible.',403);
}
function receiptCapability(ctx: KpiPeriodActorContext, cycle: KpiCycleState, action: string): void {
  const scope = actorScope(ctx.access,ctx.actor);
  const rights = kpiPeriodCapabilities(scope,cycle.teamId,cycle.manifest.flatMap(row=>row.editorIds),
    ctx.access?.cutover?.mode ?? 'COMPATIBILITY');
  const management = new Set(['CREATE_KPI_CYCLE','REVIEW_KPI_MEASUREMENT','RETURN_KPI_CYCLE',
    'CLOSE_KPI_CYCLE','EXCLUDE_KPI_NO_ACTIVITY','DECIDE_KPI_AMENDMENT']);
  if (!(management.has(action) ? rights.manage
    : ['SAVE_KPI_MEASUREMENT','SUBMIT_KPI_CYCLE','REQUEST_KPI_AMENDMENT'].includes(action) && rights.edit)) {
    fail('FORBIDDEN','Current actor is no longer authorized for this recorded KPI action.',403);
  }
}
async function catalogMatches(tx: KpiPeriodTransaction, ctx: KpiPeriodActorContext,
  command: Extract<KpiPeriodCommand, {type:'CREATE_KPI_CYCLE'}>): Promise<void> {
  const rows = await tx.kpis(command.manifest.map(row => row.kpiId));
  if (rows.length !== command.manifest.length) fail('VALIDATION', 'Unknown KPI identity.');
  for (const definition of command.manifest) {
    const live: KpiPeriodSource | undefined = rows.find(row => row.id === definition.kpiId);
    if (!live) fail('VALIDATION', 'Unknown KPI ID.');
    if (live.teamId !== command.teamId || !ctx.activeTeamIds.includes(live.teamId)) fail('FORBIDDEN', 'KPI belongs to a hidden or inactive Team.', 403);
    if (live.definitionVersion !== definition.definitionVersion || live.title !== definition.title ||
      live.unit !== definition.unit || String(live.target) !== String(definition.sourceTarget ?? definition.target)) {
      fail('CONFLICT', 'The KPI definition changed; refresh before opening a period.', 409);
    }
  }
}
export class KpiPeriodService {
  private readonly store: KpiPeriodStore;
  constructor(store: KpiPeriodStore) {this.store = store;}
  async execute(actorId: string, envelope: unknown, now = new Date().toISOString(), expectedSubject?: string): Promise<{id: string; version: number}> {
    const parsed=parseKpiPeriodEnvelope(envelope),rid=parsed.requestId,command=parsed.command;
    const cycleId=kpiPeriodCycleId(parsed);
    const hash = digest({cycleId,command}),commandHash=await envelopeDigest('period',parsed);
    const settled=await this.store.transaction(this.store.scope, async tx => {
      const ctx = await tx.context(actorId);
      checkActor(ctx,expectedSubject);
      const previous = await tx.readCycle(cycleId);
      if (previous) readAllowed(ctx,previous);
      else if (command.type !== 'CREATE_KPI_CYCLE') fail('NOT_FOUND', 'KPI period not found.', 404);
      // Access is checked BEFORE returning a receipt, including repeated requests after revocation.
      const receipt = await tx.readReceipt(actorId, rid);
      if (receipt) {
        if (receipt.cycleId !== cycleId || receipt.hash !== hash || receipt.action!==command.type ||
          (receipt.binding&&receipt.binding.commandHash!==commandHash)) fail('IDEMPOTENCY_CONFLICT', 'Request ID reused for different data.', 409);
        if(receipt.binding){
          if(!canAuthorizePeriodTerminal(ctx,previous,command))fail('FORBIDDEN','Current actor is not authorized to recover this KPI action.',403);
        }else if(previous)receiptCapability(ctx,previous,receipt.action);
        if(receipt.rejection)return {kind:'rejected' as const,rejection:receipt.rejection};
        if(!previous)fail('RECEIPT_CORRUPT','KPI period receipt has no corresponding cycle.',503);
        return {kind:'completed' as const,result:receipt.result};
      }
      await tx.assertWritable();
      const attempted=await tx.withSavepoint(async()=>{
        if (command.type === 'CREATE_KPI_CYCLE') {
          if (previous) fail('CONFLICT', 'KPI period ID already used.', 409);
          await catalogMatches(tx, ctx, command);
        }
        const applied = applyKpiPeriodCommand(previous, ctx, command, now);
        await tx.writeCycle(applied.state);
        for (const row of applied.state.measurements.slice(previous?.measurements.length ?? 0)) await tx.appendMeasurement(row,cycleId);
        for (const row of applied.state.publications.slice(previous?.publications.length ?? 0)) await tx.appendPublication(row,cycleId);
        await tx.audit({scope:ctx.scope,cycleId,requestId:rid,actorId:ctx.actor.id,action:command.type,
          beforeVersion:previous?.version ?? null,afterVersion:applied.state.version,at:now});
        return applied.result;
      });
      const binding={version:1 as const,commandHash};
      if(!attempted.ok){
        const rejection=attempted.error instanceof DomainError?eligiblePeriodRejection(attempted.error.code,attempted.error.status):null;
        if(!rejection||!canAuthorizePeriodTerminal(ctx,previous,command))throw attempted.error;
        await tx.writeReceipt(actorId,rid,{hash,action:command.type,cycleId,binding,rejection});
        const original=attempted.error as DomainError;
        return {kind:'rejected' as const,rejection,message:original.message.replace(`${original.code}: `,'')};
      }
      await tx.writeReceipt(actorId,rid,{hash,action:command.type,cycleId,binding,result:attempted.value});
      return {kind:'completed' as const,result:attempted.value};
    });
    if(settled.kind==='rejected')throw terminalError(settled.rejection,'message' in settled?settled.message:undefined);
    return settled.result;
  }
  private async readDetail<T>(actorId:string,cycleId:string,project:(cycle:KpiCycleState,ctx:KpiPeriodActorContext)=>T,expectedSubject?:string):Promise<T> {
    return this.store.transaction(this.store.scope, async tx => {
      const ctx = await tx.context(actorId);checkActor(ctx,expectedSubject);
      const row = await tx.readCycle(identifier(cycleId));
      if (!row) fail('NOT_FOUND', 'KPI period not found.', 404);
      readAllowed(ctx,row);return project(row,ctx);
    });
  }
  /** Transaction-scoped Team-read authorization check, without accepting draft contents. */
  async backfillAccess(actorId:string,teamId:string,expectedSubject:string) {
    const checkedTeam=identifier(teamId);
    return this.store.transaction(this.store.scope,async tx=>{
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);requireBackfillRead(ctx,checkedTeam);
      return {teamId:checkedTeam,sourceState:'ready' as const};
    });
  }
  /** Transaction-scoped read-only certification preview; missing months never materialize a ledger row. */
  async previewBackfill(actorId:string,payload:unknown,expectedSubject:string,now=new Date().toISOString()) {
    const request=parseKpiBackfillRequest(payload);
    return this.store.transaction(this.store.scope,async tx=>{
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);
      requireBackfillRead(ctx,request.teamId);
      const cycles:KpiCycleState[]=[];
      const months=[...new Set(request.sources.map(row=>row.month))].sort();
      for(const month of months){
        let offset=0,total:number|null=null;
        do{
          const page=await tx.listCycles({teamId:request.teamId,month,visibleTeamIds:[request.teamId],limit:100,offset});
          if(!Number.isSafeInteger(page.total)||page.total<0||page.items.length>100)fail('STATE_DATA','Invalid KPI cycle page.',503);
          if(total!==null&&total!==page.total)fail('CONFLICT','KPI period source changed during backfill preview.',409);
          total=page.total;
          if(total>100000)fail('VALIDATION','Too many scoped KPI period matches to preview safely.');
          if(offset<total&&!page.items.length)fail('STATE_DATA','KPI period query returned an incomplete page.',503);
          for(const cycle of page.items){readAllowed(ctx,cycle);if(cycle.periodSchemeId===request.periodSchemeId)cycles.push(cycle);}
          offset+=page.items.length;
        }while(offset<(total??0));
      }
      return previewKpiBackfill(cycles,ctx,request,now);
    });
  }
  async editor(actorId:string,cycleId:string,expectedSubject:string,now=new Date().toISOString()) {
    return this.readDetail(actorId,cycleId,(cycle,ctx)=>kpiPeriodEditor(cycle,ctx,now),expectedSubject);
  }
  async catalog(actorId:string,filters:KpiPeriodCatalogQuery,expectedSubject:string):Promise<KpiPeriodCatalogPage> {
    const teamId=identifier(filters.teamId),limit=filters.limit??50,offset=filters.offset??0;
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0||offset>100000)fail('VALIDATION','Invalid catalog pagination.');
    return this.store.transaction(this.store.scope,async tx=>{
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);
      const scope=actorScope(ctx.access,ctx.actor),mode=ctx.access?.cutover?.mode??'COMPATIBILITY';
      if(!ctx.activeTeamIds.includes(teamId)||!kpiPeriodCapabilities(scope,teamId,[],mode).manage)fail('FORBIDDEN','Only the current Team manager can read creation context.',403);
      const page=await tx.catalog({teamId,limit,offset});
      if(!Number.isSafeInteger(page.total)||page.total<page.items.length||page.items.length>limit||page.items.some(row=>row.teamId!==teamId))fail('STATE_DATA','Invalid KPI catalog page.',503);
      const permitted=mode==='COMPATIBILITY'?ctx.activeMemberIds:
        [...new Set(ctx.access?.teamMemberships.filter(row=>row.teamId===teamId&&row.active&&ctx.activeMemberIds.includes(row.memberId)).map(row=>row.memberId)??[])];
      const references=await tx.memberReferences(permitted);
      if(references.some(row=>!permitted.includes(row.id)))fail('STATE_DATA','Invalid editor member scope.',503);
      const items=page.items.map(({id,teamId,title,unit,definitionVersion,target})=>({id,teamId,title,unit,definitionVersion,target}));
      return {items,total:page.total,limit,offset,members:references.map(({id,name})=>({id,name})),checkedAt:new Date().toISOString(),sourceState:'ready'};
    });
  }
  async detail(actorId: string, cycleId: string): Promise<KpiCycleState> {
    return this.readDetail(actorId,cycleId,cycle=>cycle);
  }
  async detailPage(actorId:string,cycleId:string,expectedSubject:string) {
    return this.readDetail(actorId,cycleId,kpiPeriodDetail,expectedSubject);
  }
  async history(actorId:string,cycleId:string,expectedSubject:string) {
    return this.readDetail(actorId,cycleId,kpiPeriodHistory,expectedSubject);
  }
  private async queryRows<T>(actorId:string,filters:KpiPeriodQuery,project:(cycle:KpiCycleState,ctx:KpiPeriodActorContext)=>T,expectedSubject?:string) {
    if (filters.teamId !== undefined) identifier(filters.teamId);
    if (filters.month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(filters.month)) fail('VALIDATION', 'Invalid month.');
    const limit = filters.limit ?? 50, offset = filters.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) fail('VALIDATION', 'Invalid pagination.');
    return this.store.transaction(this.store.scope, async tx => {
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);
      const scope=actorScope(ctx.access,ctx.actor);
      const page=await tx.listCycles({...filters,limit,offset,
        visibleTeamIds:scope.workspaceRole==='WORKSPACE_ADMIN'||ctx.access?.cutover?.mode!=='ENFORCED'
          ?null:[...scope.visibleTeamIds].sort()});
      if(!Number.isSafeInteger(page.total)||page.total<page.items.length||page.items.length>limit)fail('STATE_DATA','Invalid KPI period page.',503);
      for(const cycle of page.items)readAllowed(ctx,cycle);
      return {items:page.items.map(cycle=>project(cycle,ctx)),total:page.total,limit,offset};
    });
  }
  async query(actorId:string,filters:KpiPeriodQuery={}) {
    return this.queryRows(actorId,filters,cycle=>cycle);
  }
  async page(actorId:string,filters:KpiPeriodQuery,expectedSubject:string):Promise<KpiPeriodList> {
    const page=await this.queryRows(actorId,filters,kpiPeriodCard,expectedSubject);
    return {...page,checkedAt:new Date().toISOString(),sourceState:'ready'};
  }
  /** Recheck current target authority using the original command, not a stored snapshot. */
  async boundOutcome(actorId:string,envelope:unknown,expectedSubject?:string) {
    const parsed=parseKpiPeriodEnvelope(envelope),rid=parsed.requestId,command=parsed.command;
    const cycleId=kpiPeriodCycleId(parsed),hash=digest({cycleId,command}),commandHash=await envelopeDigest('period',parsed);
    return this.store.transaction(this.store.scope,async tx=>{
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);
      const cycle=await tx.readCycle(cycleId);
      if(cycle)readAllowed(ctx,cycle);
      else if(command.type!=='CREATE_KPI_CYCLE')fail('NOT_FOUND','KPI period not found.',404);
      if(!canAuthorizePeriodTerminal(ctx,cycle,command))fail('FORBIDDEN','Current actor is not authorized to recover this KPI action.',403);
      const receipt=await tx.readReceipt(actorId,rid);
      if(!receipt)return {status:'unfinished' as const,requestId:rid};
      if(receipt.hash!==hash||receipt.cycleId!==cycleId||receipt.action!==command.type||
        (receipt.binding&&receipt.binding.commandHash!==commandHash))fail('IDEMPOTENCY_CONFLICT','Request ID reused for different data.',409);
      if(!receipt.binding)return {status:'legacy_unbound' as const,requestId:rid};
      if(receipt.rejection)return {status:'rejected' as const,requestId:rid,bindingVersion:1 as const,commandHash,error:receipt.rejection};
      if(!cycle)fail('RECEIPT_CORRUPT','KPI period receipt has no corresponding cycle.',503);
      return {status:'completed' as const,requestId:rid,bindingVersion:1 as const,commandHash,result:receipt.result};
    });
  }
  async outcome(actorId: string, id: string, expectedSubject?: string): Promise<{status:'completed';result:{id:string;version:number}}|{status:'unfinished'}> {
    const rid = requestId(id);
    return this.store.transaction(this.store.scope, async tx => {
      const ctx=await tx.context(actorId);checkActor(ctx,expectedSubject);
      const receipt=await tx.readReceipt(actorId,rid);
      if (!receipt) return {status:'unfinished' as const};
      const cycle=await tx.readCycle(receipt.cycleId);
      if (!cycle) fail('NOT_FOUND', 'Receipt cycle no longer exists.', 404);
      readAllowed(ctx,cycle);
      receiptCapability(ctx,cycle,receipt.action);
      if(receipt.rejection)fail('BOUND_RECEIPT_REQUIRED','The original command is required to verify this result.',503);
      return {status:'completed' as const,result:receipt.result};
    });
  }
}
