import type {Pool, PoolClient} from 'pg';
import {readAccessState} from './access-tables.ts';
import {fail} from '../src/domain/validation.ts';
import type {Member} from '../src/domain/model.ts';
import type {KpiCycleState} from '../src/domain/kpi-period-model.ts';
import type {KpiPeriodStore, KpiPeriodTransaction} from './kpi-period-store.ts';
import {claimCutover,noteCutoverRejection,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';

/** Server-role-only KPI-period persistence, independent of the legacy aggregate state writer. */
export class PostgresKpiPeriodStore implements KpiPeriodStore {
  readonly scope: string;
  readonly cutover?:WriteCutover;
  private readonly pool: Pool;
  constructor(pool: Pool, scope: string,cutover?:WriteCutover) {
    this.scope = scope;
    this.pool = pool;
    this.cutover=cutover;
  }
  async transaction<T>(scope: string, work: (tx: KpiPeriodTransaction) => Promise<T>,cutoverIntent?:KpiWriteIntent): Promise<T> {
    if (scope !== this.scope) fail('FORBIDDEN','Wrong workspace scope.',403);
    const db: PoolClient = await this.pool.connect();
    let commitStarted=false,discard=false,rejection:unknown;
    try {
      await db.query('begin');
      await db.query("set local lock_timeout='5s'");
      await db.query("set local statement_timeout='30s'");
      // Serialize KPI snapshots with the legacy KPI writer, without mutating legacy state.
      await db.query("select pg_advisory_xact_lock(hashtextextended('pm_workspace:kpi',0))");
      const tx:KpiPeriodTransaction={
        claimWrite:this.cutover?intent=>claimCutover(db,scope,intent):undefined,
        context:async actorId=>{
          const record=(await db.query('select "id","name","email","googleSub","role","active","version","createdAt","defaultWeeklyCapacityHours" from pm_workspace.pm_members where scope=$1 and id=$2',[scope,actorId])).rows[0];
          if(!record||!record.active)fail('FORBIDDEN','Current actor is inactive or missing.',403);
          const actor:Member={id:String(record.id),name:String(record.name),email:String(record.email),
            googleSub:String(record.googleSub),role:String(record.role) as Member['role'],
            active:Boolean(record.active),version:Number(record.version),
            createdAt:new Date(record.createdAt).toISOString(),
            defaultWeeklyCapacityHours:record.defaultWeeklyCapacityHours==null?null:Number(record.defaultWeeklyCapacityHours)};
          const access=await readAccessState(db,scope);
          const [teams,members]=await Promise.all([
            db.query('select team_id from public.teams where is_active=true order by team_id'),
            db.query('select id from pm_workspace.pm_members where scope=$1 and active=true order by id',[scope])
          ]);
          return {scope,actor,access,activeTeamIds:teams.rows.map(row=>String(row.team_id)),
            activeMemberIds:members.rows.map(row=>String(row.id))};
        },
        kpis:async ids=>{
          const result=await db.query('select id,team_id as "teamId",name as title,unit,pm_revision as "definitionVersion",target::text as target from public.kpis where id=any($1::bigint[]) order by id',[ids]);
          return result.rows.map(row=>({id:Number(row.id),teamId:String(row.teamId),title:String(row.title),
            unit:String(row.unit),definitionVersion:Number(row.definitionVersion),target:String(row.target)}));
        },
        catalog:async query=>{
          const count=await db.query('select count(*)::int as total from public.kpis where team_id=$1',[query.teamId]);
          const total=Number(count.rows[0]?.total);
          if(!Number.isSafeInteger(total)||total<0)fail('STATE_DATA','KPI catalog count is unavailable.',503);
          const result=await db.query('select id,team_id as "teamId",name as title,unit,pm_revision as "definitionVersion",target::text as target from public.kpis where team_id=$1 order by id limit $2 offset $3',
            [query.teamId,query.limit,query.offset]);
          return {items:result.rows.map(row=>({id:Number(row.id),teamId:String(row.teamId),title:String(row.title),unit:String(row.unit),definitionVersion:Number(row.definitionVersion),target:String(row.target)})),total};
        },
        memberReferences:async ids=>{
          const result=await db.query('select id,name from pm_workspace.pm_members where scope=$1 and active=true and id=any($2::text[]) order by id collate "C"',[scope,ids]);
          return result.rows.map(row=>({id:String(row.id),name:String(row.name)}));
        },
        readCycle:async id=>{
          const result=await db.query('select body from pm_workspace.kpi_period_cycles where scope=$1 and id=$2',[scope,id]);
          return result.rows.length?structuredClone(result.rows[0].body) as KpiCycleState:null;
        },
        listCycles:async query=>{
          const params=[scope,query.visibleTeamIds,query.teamId??null,query.month??null];
          const predicate='scope=$1 and ($2::text[] is null or team_id=any($2::text[])) and ($3::text is null or team_id=$3) and ($4::text is null or month=$4)';
          const count=await db.query('select count(*)::int as total from pm_workspace.kpi_period_cycles where '+predicate,params);
          const total=Number(count.rows[0]?.total);
          if(!Number.isSafeInteger(total)||total<0)fail('STATE_DATA','KPI period count is unavailable.',503);
          const result=await db.query('select body from pm_workspace.kpi_period_cycles where '+predicate+' order by month desc,id collate "C" limit $5 offset $6',
            [...params,query.limit,query.offset]);
          return {items:result.rows.map(row=>structuredClone(row.body) as KpiCycleState),total};
        },
        writeCycle:async cycle=>{
          if(cycle.scope!==scope)fail('FORBIDDEN','Wrong cycle workspace.',403);
          const row=await db.query('select version from pm_workspace.kpi_period_cycles where scope=$1 and id=$2 for update',[scope,cycle.id]);
          if(!row.rows.length){
            const inserted=await db.query('insert into pm_workspace.kpi_period_cycles(scope,id,team_id,period_scheme_id,month,version,body) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning id',
              [scope,cycle.id,cycle.teamId,cycle.periodSchemeId,cycle.period.month,cycle.version,JSON.stringify(cycle)]);
            if(inserted.rowCount!==1)fail('CONFLICT','Cycle identity already exists.',409);
          }else{
            if(Number(row.rows[0].version)!==cycle.version-1)fail('CONFLICT','KPI period version changed.',409);
            const updated=await db.query('update pm_workspace.kpi_period_cycles set version=$3,body=$4 where scope=$1 and id=$2 and version=$5 returning id',
              [scope,cycle.id,cycle.version,JSON.stringify(cycle),cycle.version-1]);
            if(updated.rowCount!==1)fail('CONFLICT','KPI period changed.',409);
          }
        },
        appendMeasurement:async (row,cycleId)=>{
          await db.query('insert into pm_workspace.kpi_period_measurements(scope,cycle_id,kpi_id,input_key,revision,body) values($1,$2,$3,$4,$5,$6)',
            [scope,cycleId,row.kpiId,row.observation.inputKey,row.revision,JSON.stringify(row)]);
        },
        appendPublication:async (row,cycleId)=>{
          await db.query('insert into pm_workspace.kpi_period_publications(scope,cycle_id,revision,body) values($1,$2,$3,$4)',
            [scope,cycleId,row.revision,JSON.stringify(row)]);
        },
        readReceipt:async (actorId,requestId)=>{
          const result=await db.query('select body from pm_workspace.kpi_period_receipts where scope=$1 and actor_id=$2 and request_id=$3',[scope,actorId,requestId]);
          return result.rows[0]?structuredClone(result.rows[0].body):null;
        },
        writeReceipt:async (actorId,requestId,receipt)=>{
          await db.query('insert into pm_workspace.kpi_period_receipts(scope,actor_id,request_id,body) values($1,$2,$3,$4)',
            [scope,actorId,requestId,JSON.stringify(receipt)]);
        },
        audit:async event=>{
          await db.query('insert into pm_workspace.kpi_period_audit(scope,actor_id,request_id,cycle_id,body) values($1,$2,$3,$4,$5)',
            [scope,event.actorId,event.requestId,event.cycleId,JSON.stringify(event)]);
        },
        assertWritable:async()=>{
          const row=await db.query("select body from pm_workspace.kpi_documents where kind='system' and id='writes'");
          if(row.rows[0]?.body?.readOnly!==false)fail('READ_ONLY','KPI period writes are unavailable in maintenance.',503);
        }
      };
      const result=await work(tx);
      commitStarted=true;
      await db.query('commit');
      return result;
    }catch(error){
      const rollback=await db.query('rollback').catch(()=>null);
      discard=rollback?.command!=='ROLLBACK';
      if(!commitStarted&&!discard)rejection=error;
      throw error;
    }finally{
      db.release(discard);
      await noteCutoverRejection(this.cutover,cutoverIntent,rejection);
    }
  }
}
