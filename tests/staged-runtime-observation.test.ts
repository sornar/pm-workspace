import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createStagedRuntimeObserver } from '../server/staged-runtime-observation.ts';

const buildSha = '6e6f6e1b3cc865cf8fc829a77ef54b517b07b1b9';
const now = Date.parse('2026-12-10T03:00:00.000Z');
const host = 'generated-synthetic-example.vercel.app';
const canonical = 'smartkpi.example.test';
const challenge = '7'.repeat(64);
const expires = new Date(now + 60_000).toISOString();
const scope = 'synthetic-workspace';
const database = 'synthetic-db';
const password = 'synthetic-placeholder-password';
const dsn = (actor: string) => `postgresql://${actor}.testprojectref:${password}@test.pooler.supabase.com:6543/${database}`;
const env = {
  VERCEL: '1', VERCEL_ENV: 'production', VERCEL_URL: host, VERCEL_DEPLOYMENT_ID: 'dpl_test123',
  VERCEL_PROJECT_ID: 'prj_test123', APP_MODE: 'google', APP_URL: 'https://' + canonical,
  CRON_SECRET: 'synthetic-cron', GOOGLE_CLIENT_ID: 'synthetic-google',
  SESSION_SECRET: 'a'.repeat(32), INTEGRATION_ENCRYPTION_KEY: 'b'.repeat(32), WORKSPACE_SCOPE_ID: scope,
  SMARTKPI_RELEASE_OBSERVATION_CHALLENGE: challenge, SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT: expires,
  SUPABASE_DB_URL: dsn('test_workspace'), SUPABASE_KPI_DB_URL: dsn('test_kpi'), SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL: dsn('test_ingress'),
};
const health = { method: 'GET', url: '/api/health', headers: { host } };
const opts = { buildSha, env, now: () => now };

async function databaseIdentity(url: string) {
  const configuration = new URL(url);
  const [login] = configuration.username.split('.');
  return { startupLogin: login, effectiveRole: login, database: configuration.pathname.slice(1),
    transactionReadOnly: true, tlsVersion: 'TLSv1.3' as const };
}

test('logs one redacted, deployment-bound proof on an opt-in generated-host health request', async () => {
  const logs: unknown[] = [];
  const reads: string[] = [];
  const observe = createStagedRuntimeObserver({ ...opts, log: row => logs.push(row), readIdentity(url) {
    reads.push(url);
    return databaseIdentity(url);
  } });
  await Promise.all([observe(health), observe(health), observe(health)]);
  await observe(health);
  assert.deepEqual(reads, [env.SUPABASE_DB_URL, env.SUPABASE_KPI_DB_URL, env.SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL]);
  const hash = (data: string) => createHash('sha256').update(data).digest('hex');
  assert.deepEqual(logs, [{
    event: 'staged-runtime-binding', schema: 'smartkpi.staged-runtime-binding-observation.v1', buildSha,
    challenge, deploymentId: 'dpl_test123', projectId: 'prj_test123', hostname: host, target: 'production',
    observedAt: new Date(now).toISOString(), workspaceScopeSha256: hash(scope),
    bindings: ['workspace', 'kpi', 'ingress'].map(store => ({ store, tls: 'TLSv1.3',
      identitySha256: hash(JSON.stringify([store, database, 'test_' + store])) })),
  }]);
  const output = JSON.stringify(logs);
  for (const secret of [password, scope, database, 'test_workspace', 'test_kpi', 'test_ingress', env.SESSION_SECRET]) {
    assert.equal(output.includes(secret), false);
  }
});

test('ignores requests other than direct, exact generated-host GET health', async () => {
  const noProof = [
    { ...health, method: 'HEAD' }, { ...health, method: 'POST' }, { ...health, url: '/api/ready' },
    { ...health, url: '/api/health?unexpected' },
    { ...health, headers: { host: canonical, 'x-forwarded-host': host } },
    { ...health, headers: { host: host.toUpperCase() } }, { ...health, headers: { host: host + ':443' } },
    { ...health, headers: { host, origin: 'https://example.test' } },
    { ...health, headers: { host, 'sec-fetch-site': 'cross-site' } },
    { ...health, headers: { host, 'transfer-encoding': 'chunked' } }, { ...health, headers: { host, 'content-length': '10' } },
  ];
  let reads = 0;
  const logs: unknown[] = [];
  const observe = createStagedRuntimeObserver({ ...opts, log: row => logs.push(row), readIdentity(url) {
    reads++;
    return databaseIdentity(url);
  } });
  for (const item of noProof) await observe(item);
  assert.equal(reads, 0);
  assert.deepEqual(logs, []);
  await observe(health);
  assert.equal(reads, 3);
  assert.equal(logs.length, 1);
});

test('turns off when opt-in, exact deployment metadata, Google-mode config or expiry is missing', async () => {
  const disabled = [
    { ...env, SMARTKPI_RELEASE_OBSERVATION_CHALLENGE: undefined },
    { ...env, SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT: undefined },
    { ...env, SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT: new Date(now).toISOString() },
    { ...env, SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT: new Date(now + 7200_001).toISOString() },
    { ...env, VERCEL: undefined }, { ...env, VERCEL_DEPLOYMENT_ID: undefined }, { ...env, VERCEL_PROJECT_ID: undefined },
    { ...env, APP_URL: 'https://' + host }, { ...env, APP_MODE: 'demo' },
    { ...env, VERCEL_ENV: 'development' },
    { ...env, SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL: undefined },
    { ...env, SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL: env.SUPABASE_DB_URL },
    { ...env, SUPABASE_KPI_DB_URL: env.SUPABASE_KPI_DB_URL.replace(database, 'other-db') },
    { ...env, SUPABASE_KPI_DB_URL: env.SUPABASE_KPI_DB_URL + '?sslmode=disable' },
  ];
  let reads = 0;
  let logs = 0;
  const deps = { log() { logs++; }, readIdentity(url: string) { reads++; return databaseIdentity(url); } };
  for (const variant of disabled) await createStagedRuntimeObserver({ ...opts, ...deps, env: variant })(health);
  await createStagedRuntimeObserver({ ...opts, ...deps, buildSha: 'local' })(health);
  assert.equal(reads, 0);
  assert.equal(logs, 0);
});

test('omits evidence and prevents a retry when any backend identity differs', async () => {
  const mismatches = [
    { startupLogin: 'test_kpi', effectiveRole: 'test_kpi' }, { effectiveRole: 'unexpected' },
    { database: 'unexpected' }, { transactionReadOnly: false },
  ];
  for (const mismatch of mismatches) {
    let reads = 0;
    const logs: unknown[] = [];
    const observe = createStagedRuntimeObserver({ ...opts, log: row => logs.push(row), async readIdentity(url) {
      reads++;
      const found = await databaseIdentity(url);
      return url === env.SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL ? { ...found, ...mismatch } : found;
    } });
    await observe(health);
    await observe(health);
    assert.equal(reads, 3);
    assert.deepEqual(logs, []);
  }
});

test('cancels each probe at the deadline and omits driver errors and expired evidence', async () => {
  const signals: AbortSignal[] = [];
  const logs: unknown[] = [];
  const logger = (row: unknown) => logs.push(row);
  const observe = createStagedRuntimeObserver({ ...opts, log: logger, budgetMs: 25,
    readIdentity(_url, _env, signal) {
      signals.push(signal);
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error(password)), { once: true }));
    },
  });
  await observe(health);
  await observe(health);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal.aborted));
  let clock = 0;
  await createStagedRuntimeObserver({ ...opts, now: () => now + clock++ * 60_000, log: logger, readIdentity: databaseIdentity })(health);
  assert.deepEqual(logs, []);
});
