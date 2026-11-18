import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore, Repository} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {validateState} from '../src/domain/state-validation.ts';
import type {KpiCycleState, KpiMeasurementRevision} from '../src/domain/kpi-period-model.ts';
import {fixture} from './fixtures.ts';

// Synthetic, candidate-controlled diagnostic: neither an independent process nor
// production authentication. The session workspace is memory-backed.
const at = '2026-10-09T03:00:00Z';
const scope = 'test-scope';
const cycleId = 'acceptance-cycle';
const requestId = 'acceptance-save-001';
const teamId = 'MASTER_ORDER_ALLOCATION';
const manifest = [{kpiId: 101, definitionVersion: 1, title: 'Quality', unit: '%',
  aggregation: 'RATIO_OF_SUMS' as const, direction: 'HIGHER_IS_BETTER' as const, target: '99.5',
  weightBps: 10000, editorIds: ['alice'], slots: [{inputKey: 'monthly', required: true, sourceContract: 'certified-monthly'}]}];
const body = {requestId, cycleId, command: {type: 'SAVE_KPI_MEASUREMENT', version: 1, kpiId: 101,
  observation: {inputKey: 'monthly', sourceKey: 'synthetic-acceptance-source', numerator: '0', denominator: '100'},
  evidence: {reference: 'fixture:acceptance-quality', contentHash: 'a'.repeat(64)}, attested: true, reason: ''}};

// Independently calculated using Python json.dumps(sort_keys=True) on the
// fixed synthetic envelope, not the candidate's digest implementation.
const hash = '3822621089f18008c2a07012bab4fce4d24d70afd014761b789632782d9a4531';
const commandHash = '9581406d08c24a6e011f57ba1d2cfa3e3c3131c85e03e44b953e4f35d4b61b95';
type Request = {method:string;path:string;csrf:string;origin:string;body:unknown};
type Snapshot = {version:number;measurementCount:number;auditCount:number;requestStatus:'unfinished'|'completed';aggregateState:'MISSING'|'RECORDED';aggregateActual:number|null};
type CycleRow = {scope:string;id:string;team_id:string;period_scheme_id:string;month:string;version:number;body:KpiCycleState};
type MeasurementRow = {scope:string;cycle_id:string;kpi_id:string|number;input_key:string;revision:number;body:KpiMeasurementRevision};
type AuditRow = {scope:string;actor_id:string;request_id:string;cycle_id:string;body:{scope:string;actorId:string;requestId:string;action:string;cycleId:string;beforeVersion:number|null;afterVersion:number;at:string};created_at:Date};
type ReceiptRow = {scope:string;actor_id:string;request_id:string;body:unknown;created_at:Date};
type ObservedRows = {cycles:CycleRow[];measurements:MeasurementRow[];audit:AuditRow[];receipts:ReceiptRow[];publications:unknown[];legacy:Record<string,unknown>[];matchingReceipts:ReceiptRow[];members:unknown[];memberships:unknown[];workspaceRoles:unknown[];cutover:unknown[]};
type Scenario = (adapter:{send:(input:Request)=>Promise<{status:number}>;observe:()=>Promise<Snapshot>},fixture:{cycleId:string;kpiId:number;requestId:string;version:number})=>Promise<{status:string;releaseEvidence:boolean}>;

test('synthetic loopback period CSRF diagnostic against disposable PostgreSQL', async () => {
  const db = await postgresFixture();
  try {
    for (const [position, id, role] of [[0, 'pm', 'PM'], [1, 'alice', 'MEMBER'], [2, 'bob', 'MEMBER']] as const) {
      await db.admin.query('insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$3,$4,$5,$6,true,1,$7)',
        [scope, position, id, id + '@example.invalid', 'sub-' + id, role, at]);
      await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',
        [scope, 'membership-' + id, id, teamId, id === 'pm' ? 'TEAM_PM' : 'TEAM_MEMBER', at, 'MANUAL']);
    }
    await db.admin.query('insert into pm_workspace.pm_workspace_roles(scope,id,member_id,role,version,created_at,updated_at) values($1,$2,$3,$4,1,$5,$5)', [scope, 'bob-admin', 'bob', 'WORKSPACE_ADMIN', at]);
    await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)', [scope, 'ENFORCED', at, 'bob']);
    await db.admin.query('insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::json,$14,$15,$16::json)',
      [101, 'Quality', 'alice', 'MASTER&ORDER ALLOCATION', teamId, '', 99.5, 0, '%', '2026-01-01', '2026-12-31', '', '{}', 1, 3, '{}']);
    const service = new KpiPeriodService(new PostgresKpiPeriodStore(db.pool, scope));
    await service.execute('pm', {requestId: 'acceptance-create-001', command: {type: 'CREATE_KPI_CYCLE', id: cycleId,
      teamId, periodSchemeId: 'monthly-team', month: '2026-10', manifest}}, at);

    const state = fixture();
    state.members.forEach(item => {item.email = item.id + '@example.invalid';});
    const access = emptyAccessState();
    access.cutover = {mode: 'ENFORCED', version: 1, updatedAt: at, updatedBy: 'bob'};
    access.workspaceRoles = [{id:'bob-admin',memberId:'bob',role:'WORKSPACE_ADMIN',version:1,createdAt:at,updatedAt:at}];
    access.teamMemberships = ['pm', 'alice', 'bob'].map(id => ({id: 'membership-' + id, memberId: id, teamId,
      role: id === 'pm' ? 'TEAM_PM' as const : 'TEAM_MEMBER' as const, active: true, version: 1,
      createdAt: at, updatedAt: at, source: 'MANUAL' as const}));
    state.access = access;
    validateState(state);
    const cfg = {mode: 'demo' as const, origin: 'http://127.0.0.1', secret: 'synthetic-acceptance-session-secret-0000', googleClientId: ''};
    const handler = createApiHandler(cfg, new Repository(new MemoryStore(state)), undefined, new DemoKpiStore(), undefined, {log: () => {}}, {kpiPeriods: service});
    const server = createServer((req, res) => {void handler(req, res);});
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {server.removeListener('error', reject); resolve();});
      });
      const port = (server.address() as AddressInfo).port;
      cfg.origin = 'http://127.0.0.1:' + port;
      const memberRows = await db.admin.query<{id:string;active:boolean;googleSub:string;role:string;email:string}>(
        'select "id","active","googleSub","role","email" from pm_workspace.pm_members where scope=$1 and "id"=$2 order by position', [scope, 'alice']);
      assert.equal(memberRows.rows.length, 1);
      const expectedActor = {id:'alice', active:true, googleSub:'sub-alice', role:'MEMBER', email:'alice@example.invalid'};
      assert.deepEqual(memberRows.rows[0], expectedActor);
      const actor = state.members[1];
      assert.ok(actor);
      assert.deepEqual({id:actor.id, active:actor.active, googleSub:actor.googleSub, role:actor.role, email:actor.email}, memberRows.rows[0]);
      const session = issueSession(actor, cfg.secret);
      const statuses: number[] = [];
      const snapshots: ObservedRows[] = [];
      const trace: Array<{kind:'observe'} | {kind:'send';method:string;path:string;origin:string;csrf:string|null}> = [];
      let busy = false;

      const observe = async (): Promise<Snapshot> => {
        assert.equal(busy, false, 'overlapping adapter operations');
        busy = true;
        trace.push({kind:'observe'});
        try {
          // All observations come from the fixture admin connection, not service output.
          // Include every row in this disposable scope and the synthetic legacy row.
          const cycles = await db.admin.query<CycleRow>('select * from pm_workspace.kpi_period_cycles where scope=$1 order by id', [scope]);
          const measurements = await db.admin.query<MeasurementRow>('select * from pm_workspace.kpi_period_measurements where scope=$1 order by cycle_id,kpi_id,input_key,revision', [scope]);
          const audit = await db.admin.query<AuditRow>('select * from pm_workspace.kpi_period_audit where scope=$1 order by actor_id,request_id', [scope]);
          const receipts = await db.admin.query<ReceiptRow>('select * from pm_workspace.kpi_period_receipts where scope=$1 order by actor_id,request_id', [scope]);
          const publications = await db.admin.query('select * from pm_workspace.kpi_period_publications where scope=$1 order by cycle_id,revision', [scope]);
          const legacy = await db.admin.query<Record<string,unknown>>('select * from public.kpis where id=$1 order by id', [101]);
          const members = await db.admin.query('select * from pm_workspace.pm_members where scope=$1 order by position,"id"', [scope]);
          const memberships = await db.admin.query('select * from pm_workspace.pm_team_memberships where scope=$1 order by id', [scope]);
          const workspaceRoles = await db.admin.query('select * from pm_workspace.pm_workspace_roles where scope=$1 order by id', [scope]);
          const cutover = await db.admin.query('select * from pm_workspace.pm_access_cutover where scope=$1 order by scope', [scope]);
          const matchingReceipts = await db.admin.query<ReceiptRow>('select * from pm_workspace.kpi_period_receipts where scope=$1 and request_id=$2 order by actor_id,request_id', [scope, requestId]);
          const cycle = cycles.rows.filter(row => row.id === cycleId);
          const cycleMeasurements = measurements.rows.filter(row => row.cycle_id === cycleId);
          const cycleAudit = audit.rows.filter(row => row.cycle_id === cycleId);
          assert.equal(cycle.length, 1);
          const row = cycle[0];
          assert.ok(Number.isSafeInteger(row.version) && row.version > 0);
          assert.equal(row.body?.id, cycleId);
          assert.equal(row.body?.scope, scope);
          assert.equal(row.body?.version, row.version);
          assert.ok(matchingReceipts.rows.length <= 1);
          let requestStatus: 'unfinished' | 'completed' = 'unfinished';
          if (matchingReceipts.rows.length) {
            const receipt = matchingReceipts.rows[0];
            assert.equal(receipt.actor_id, 'alice');
            assert.equal(receipt.request_id, requestId);
            assert.deepEqual(receipt.body, {hash, action: 'SAVE_KPI_MEASUREMENT', cycleId,
              binding: {version: 1, commandHash}, result: {id: cycleId, version: 2}});
            requestStatus = 'completed';
          }
          let aggregateState: 'MISSING' | 'RECORDED' = 'MISSING';
          let aggregateActual: number | null = null;
          if (cycleMeasurements.length) {
            assert.equal(cycleMeasurements.length, 1);
            const measurement = cycleMeasurements[0];
            assert.equal(Number(measurement.kpi_id), 101);
            assert.equal(measurement.input_key, 'monthly');
            assert.equal(measurement.revision, 1);
            assert.equal(measurement.body?.kpiId, 101);
            assert.equal(measurement.body?.recordedBy, 'alice');
            assert.equal(measurement.body?.revision, 1);
            assert.equal(measurement.body?.supersedesRevision, null);
            assert.equal(measurement.body?.workingRevision, row.body.workingRevision);
            assert.deepEqual(measurement.body?.observation, body.command.observation);
            assert.deepEqual(measurement.body?.evidence, body.command.evidence);
            assert.equal(measurement.body?.attested, true);
            assert.equal(measurement.body?.reason, '');
            assert.equal(measurement.body.observation.numerator, '0');
            assert.equal(measurement.body.observation.denominator, '100');
            assert.ok(Number(measurement.body.observation.denominator) > 0);
            aggregateState = 'RECORDED';
            aggregateActual = 0;
          }
          snapshots.push(structuredClone({cycles:cycles.rows, measurements:measurements.rows, audit:audit.rows,
            receipts:receipts.rows, publications:publications.rows, legacy:legacy.rows, matchingReceipts:matchingReceipts.rows,
            members:members.rows, memberships:memberships.rows, workspaceRoles:workspaceRoles.rows, cutover:cutover.rows}));
          return {version:row.version, measurementCount:cycleMeasurements.length, auditCount:cycleAudit.length,
            requestStatus, aggregateState, aggregateActual};
        } finally {
          busy = false;
        }
      };
      const send = async (input: Request) => {
        assert.equal(busy, false, 'overlapping adapter operations');
        busy = true;
        try {
          assert.equal(input.method, 'POST');
          assert.equal(input.path, '/api/kpi-periods/commands');
          assert.ok(input.csrf === 'OMIT' || input.csrf === 'VALID');
          assert.ok(input.origin === 'SAME' || input.origin === 'FOREIGN');
          assert.deepEqual(input.body, body);
          const headers: Record<string,string> = {Cookie:'pm_session=' + session.token,
            Origin:input.origin === 'SAME' ? cfg.origin : 'https://foreign.invalid',
            'Content-Type':'application/json', Connection:'close'};
          if (input.csrf === 'VALID') headers['X-CSRF-Token'] = session.claims.csrf;
          // Record the same header object passed to node:http, not scenario labels.
          trace.push({kind:'send', method:input.method, path:input.path, origin:headers.Origin,
            csrf:headers['X-CSRF-Token'] ?? null});
          const status = await new Promise<number>((resolve, reject) => {
            const req = request({host:'127.0.0.1', port, path:input.path, method:input.method, agent:false, headers}, res => {
              res.resume(); res.on('error', reject); res.on('end', () => resolve(res.statusCode ?? 0));
            });
            req.setTimeout(5000, () => req.destroy(Error('SYNTHETIC_HTTP_TIMEOUT')));
            req.on('error', reject); req.end(JSON.stringify(input.body));
          });
          statuses.push(status);
          return {status};
        } finally {
          busy = false;
        }
      };
      const scenarioUrl = new URL('../tools/observer-local/tests/acceptance/period-csrf.mjs', import.meta.url).href;
      const {runPeriodCsrfDiagnostic} = await import(scenarioUrl) as {runPeriodCsrfDiagnostic:Scenario};
      const errors: unknown[] = [];
      const adapter = {
        send:async (input:Request) => {try {return await send(input);} catch (error) {errors.push(error); throw error;}},
        observe:async () => {try {return await observe();} catch (error) {errors.push(error); throw error;}}
      };
      const result = await runPeriodCsrfDiagnostic(adapter, {cycleId, kpiId:101, requestId, version:1});
      if (errors.length) throw errors[0];
      assert.equal(result.status, 'PASS_DIAGNOSTIC');
      assert.equal(result.releaseEvidence, false);
      assert.deepEqual(trace, [
        {kind:'observe'},
        {kind:'send',method:'POST',path:'/api/kpi-periods/commands',origin:cfg.origin,csrf:null},
        {kind:'observe'},
        {kind:'send',method:'POST',path:'/api/kpi-periods/commands',origin:'https://foreign.invalid',csrf:session.claims.csrf},
        {kind:'observe'},
        {kind:'send',method:'POST',path:'/api/kpi-periods/commands',origin:cfg.origin,csrf:session.claims.csrf},
        {kind:'observe'}
      ]);
      assert.deepEqual(statuses, [403, 403, 200]);
      assert.equal(snapshots.length, 4);
      assert.deepEqual(snapshots[1], snapshots[0]);
      assert.deepEqual(snapshots[2], snapshots[0]);
      const before = snapshots[0], after = snapshots[3];
      assert.equal(before.cycles.length, 1);
      const baselineCycle = before.cycles[0];
      assert.equal(baselineCycle.id, cycleId);
      assert.equal(baselineCycle.team_id, teamId);
      assert.equal(baselineCycle.period_scheme_id, 'monthly-team');
      assert.equal(baselineCycle.month, '2026-10');
      assert.equal(baselineCycle.version, 1);
      assert.equal(baselineCycle.body.status, 'OPEN');
      assert.equal(baselineCycle.body.teamId, teamId);
      assert.equal(baselineCycle.body.periodSchemeId, 'monthly-team');
      assert.equal(baselineCycle.body.period.month, '2026-10');
      assert.deepEqual(baselineCycle.body.manifest, manifest);
      assert.deepEqual(baselineCycle, {scope, id:cycleId, team_id:teamId, period_scheme_id:'monthly-team', month:'2026-10', version:1,
        body:{id:cycleId, scope, teamId, periodSchemeId:'monthly-team',
          period:{month:'2026-10', startDate:'2026-10-01', endDateExclusive:'2026-11-01', timeZone:'Asia/Bangkok'},
          manifest, status:'OPEN', version:1, workingRevision:1, publishedRevision:null, submission:null,
          measurements:[], reviews:[], exclusions:[], publications:[], amendments:[],
          events:[{version:1, action:'CREATE_KPI_CYCLE', actorId:'pm', at, reason:''}],
          createdBy:'pm', createdAt:at, updatedAt:at}});
      assert.equal(before.measurements.length, 0);
      assert.equal(before.matchingReceipts.length, 0);
      assert.equal(before.publications.length, 0);
      assert.equal(before.legacy.length, 1);
      const legacy = before.legacy[0];
      // PostgreSQL's bigint parser may return an id as a decimal string.
      assert.equal(Number(legacy.id), 101);
      assert.deepEqual({name:legacy.name, owner:legacy.owner, team:legacy.team, team_id:legacy.team_id, unit:legacy.unit},
        {name:'Quality', owner:'alice', team:'MASTER&ORDER ALLOCATION', team_id:teamId, unit:'%'});
      assert.ok(legacy.target !== null && legacy.target !== undefined);
      assert.ok(legacy.actual !== null && legacy.actual !== undefined);
      assert.equal(Number(legacy.target), 99.5);
      assert.equal(Number(legacy.actual), 0);
      assert.equal(before.audit.length, 1);
      const createAudit = before.audit[0];
      assert.equal(createAudit.scope, scope);
      assert.equal(createAudit.actor_id, 'pm');
      assert.equal(createAudit.request_id, 'acceptance-create-001');
      assert.equal(createAudit.cycle_id, cycleId);
      assert.equal(createAudit.body.scope, scope);
      assert.equal(createAudit.body.actorId, createAudit.actor_id);
      assert.equal(createAudit.body.requestId, createAudit.request_id);
      assert.equal(createAudit.body.action, 'CREATE_KPI_CYCLE');
      assert.equal(createAudit.body.cycleId, cycleId);
      assert.equal(createAudit.body.beforeVersion, null);
      assert.equal(createAudit.body.afterVersion, 1);
      assert.equal(createAudit.body.at, at);
      assert.ok(Number.isFinite(createAudit.created_at.getTime()));
      assert.equal(before.receipts.length, 1);
      const createReceipt = before.receipts[0];
      assert.equal(createReceipt.scope, scope);
      assert.equal(createReceipt.actor_id, 'pm');
      assert.equal(createReceipt.request_id, 'acceptance-create-001');
      assert.ok(Number.isFinite(createReceipt.created_at.getTime()));
      const createReceiptBody = createReceipt.body as {hash:unknown;action:unknown;cycleId:unknown;result:unknown};
      assert.equal(typeof createReceiptBody.hash, 'string');
      assert.match(createReceiptBody.hash as string, /^[a-f0-9]{64}$/);
      assert.equal(createReceiptBody.action, 'CREATE_KPI_CYCLE');
      assert.equal(createReceiptBody.cycleId, cycleId);
      assert.deepEqual(createReceiptBody.result, {id:cycleId, version:1});
      assert.equal(after.cycles.length, 1);
      assert.equal(after.cycles[0].version, 2);
      assert.equal(after.cycles[0].body.status, 'OPEN');
      assert.deepEqual(after.cycles[0].body.manifest, manifest);
      assert.equal(after.measurements.length, 1);
      assert.equal(after.measurements[0].cycle_id, cycleId);
      assert.equal(after.measurements[0].body.workingRevision, baselineCycle.body.workingRevision);
      const recordedAt = after.measurements[0].body.recordedAt;
      assert.equal(typeof recordedAt, 'string');
      assert.match(recordedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/);
      assert.ok(Number.isFinite(Date.parse(recordedAt)));
      const expectedMeasurement: KpiMeasurementRevision = {kpiId:101, observation:body.command.observation,
        evidence:body.command.evidence, attested:true, reason:'', revision:1, supersedesRevision:null,
        recordedBy:'alice', recordedAt, workingRevision:1};
      assert.equal(after.measurements[0].scope, scope);
      assert.deepEqual(after.measurements[0].body, expectedMeasurement);
      assert.deepEqual(after.cycles[0], {...baselineCycle, version:2, body:{...baselineCycle.body,
        version:2, updatedAt:recordedAt, measurements:[expectedMeasurement],
        events:[...baselineCycle.body.events, {version:2, action:'SAVE_KPI_MEASUREMENT', actorId:'alice', at:recordedAt, reason:''}]}});
      assert.deepEqual(after.members, before.members);
      assert.deepEqual(after.memberships, before.memberships);
      assert.deepEqual(after.workspaceRoles, before.workspaceRoles);
      assert.deepEqual(after.cutover, before.cutover);
      assert.equal(after.audit.length, before.audit.length + 1);
      const saveAudits = after.audit.filter(entry => entry.actor_id === 'alice' && entry.request_id === requestId);
      assert.equal(saveAudits.length, 1);
      const saveAudit = saveAudits[0];
      assert.equal(saveAudit.cycle_id, cycleId);
      assert.equal(saveAudit.body?.action, 'SAVE_KPI_MEASUREMENT');
      assert.equal(saveAudit.body?.cycleId, cycleId);
      assert.equal(saveAudit.body?.beforeVersion, 1);
      assert.equal(saveAudit.body?.afterVersion, 2);
      assert.equal(saveAudit.scope, scope);
      assert.equal(saveAudit.body.scope, scope);
      assert.equal(saveAudit.body.scope, saveAudit.scope);
      assert.equal(saveAudit.body.actorId, 'alice');
      assert.equal(saveAudit.body.actorId, saveAudit.actor_id);
      assert.equal(saveAudit.body.requestId, requestId);
      assert.equal(saveAudit.body.requestId, saveAudit.request_id);
      assert.equal(saveAudit.body.at, recordedAt);
      assert.ok(Number.isFinite(saveAudit.created_at.getTime()));
      assert.deepEqual(after.audit.filter(entry => !(entry.actor_id === 'alice' && entry.request_id === requestId)), before.audit);
      assert.equal(after.matchingReceipts.length, 1);
      assert.equal(after.receipts.length, before.receipts.length + 1);
      assert.deepEqual(after.receipts.filter(entry => !(entry.actor_id === 'alice' && entry.request_id === requestId)), before.receipts);
      assert.deepEqual(after.publications, before.publications);
      assert.deepEqual(after.legacy, before.legacy);
      assert.deepEqual(after.measurements[0].body.observation, body.command.observation);

      // The independently observed SQL zero must also appear in the app's
      // actual detail response; a GET must not change the recorded SQL state.
      const detail = await new Promise<{status:number;body:unknown}>((resolve, reject) => {
        const req = request({host:'127.0.0.1', port, path:'/api/kpi-periods/' + cycleId, method:'GET', agent:false,
          headers:{Cookie:'pm_session=' + session.token, Origin:cfg.origin, Connection:'close'}}, res => {
          const chunks:Buffer[] = []; let size = 0;
          res.on('data', (chunk:Buffer) => {size += chunk.length; if (size > 1_000_000) req.destroy(Error('SYNTHETIC_RESPONSE_TOO_LARGE')); else chunks.push(chunk);});
          res.on('error', reject); res.on('end', () => {try {resolve({status:res.statusCode ?? 0, body:JSON.parse(Buffer.concat(chunks).toString('utf8'))});} catch (error) {reject(error);}});
        });
        req.setTimeout(5000, () => req.destroy(Error('SYNTHETIC_HTTP_TIMEOUT'))); req.on('error', reject); req.end();
      });
      assert.equal(detail.status, 200);
      const view = detail.body as {rows:Array<{kpiId:number;aggregate:{state:string;actual:number|null;exact:{numerator:string;denominator:string}|null}}>};
      assert.ok(Array.isArray(view.rows));
      assert.equal(view.rows.length, 1);
      const visible = view.rows[0];
      assert.equal(visible.kpiId, 101);
      assert.equal(visible.aggregate.state, 'RECORDED');
      assert.equal(visible.aggregate.actual, 0);
      assert.ok(visible.aggregate.exact);
      assert.equal(typeof visible.aggregate.exact.numerator, 'string');
      assert.equal(typeof visible.aggregate.exact.denominator, 'string');
      assert.match(visible.aggregate.exact.numerator, /^0+$/);
      assert.match(visible.aggregate.exact.denominator, /^[0-9]+$/);
      assert.match(visible.aggregate.exact.denominator, /[1-9]/);
      await observe();
      assert.deepEqual(snapshots.at(-1), after);
    } finally {
      if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  } finally {
    await db.close();
  }
});
