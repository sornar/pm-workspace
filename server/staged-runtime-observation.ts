import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { Client } from 'pg';
import { loadConfig } from './config.ts';
import { jsonLog, type LogSink } from './observability.ts';
import { supabaseTls } from './supabase-tls.ts';

const maxObservationWindowMs = 2 * 60 * 60 * 1000;
const probeBudgetMs = 4500;
const deploymentHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;
type ObservationRequest = Pick<IncomingMessage, 'headers' | 'method' | 'url'>;
type RuntimeEnvironment = Record<string, string | undefined>;
type TlsVersion = 'TLSv1.2' | 'TLSv1.3';
type DatabaseIdentity = {
  startupLogin: string;
  effectiveRole: string;
  database: string;
  transactionReadOnly: boolean;
};
type IdentityReader = (url: string, env: RuntimeEnvironment, signal: AbortSignal) =>
  Promise<DatabaseIdentity & { tlsVersion: TlsVersion }>;
type ObservationOptions = {
  buildSha: string;
  env?: RuntimeEnvironment;
  log?: LogSink;
  now?: () => number;
  readIdentity?: IdentityReader;
  budgetMs?: number;
};

function fingerprint(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function observationInputs(req: ObservationRequest, env: RuntimeEnvironment, now: number) {
  const { VERCEL, VERCEL_URL, VERCEL_DEPLOYMENT_ID, VERCEL_PROJECT_ID, VERCEL_ENV,
    SMARTKPI_RELEASE_OBSERVATION_CHALLENGE, SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT } = env;
  if (!SMARTKPI_RELEASE_OBSERVATION_CHALLENGE || !/^[0-9a-f]{64}$/.test(SMARTKPI_RELEASE_OBSERVATION_CHALLENGE) ||
      req.method !== 'GET' || req.url !== '/api/health' || req.headers.origin !== undefined ||
      req.headers['sec-fetch-site'] === 'cross-site' || req.headers['transfer-encoding'] ||
      (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0') ||
      VERCEL !== '1' || !VERCEL_URL || !deploymentHost.test(VERCEL_URL) || req.headers.host !== VERCEL_URL ||
      (VERCEL_ENV !== 'production' && VERCEL_ENV !== 'preview') ||
      !VERCEL_DEPLOYMENT_ID || !/^dpl_[A-Za-z0-9]+$/.test(VERCEL_DEPLOYMENT_ID) ||
      !VERCEL_PROJECT_ID || !/^prj_[A-Za-z0-9]+$/.test(VERCEL_PROJECT_ID)) return null;

  const expires = Date.parse(SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT ?? '');
  if (!Number.isFinite(expires) || expires <= now || expires - now > maxObservationWindowMs ||
      new Date(expires).toISOString() !== SMARTKPI_RELEASE_OBSERVATION_EXPIRES_AT) return null;
  return { challenge: SMARTKPI_RELEASE_OBSERVATION_CHALLENGE, expires, hostname: VERCEL_URL,
    deploymentId: VERCEL_DEPLOYMENT_ID, projectId: VERCEL_PROJECT_ID, target: VERCEL_ENV };
}

export const readDatabaseIdentity: IdentityReader = async (url, env, signal) => {
  const socket = new Socket();
  const client = new Client({
    stream: () => socket,
    connectionString: url,
    ssl: supabaseTls(env),
    connectionTimeoutMillis: 4000,
    statement_timeout: 3500,
    query_timeout: 4000,
    application_name: 'smartkpi-staged-runtime-proof',
  });
  const abort = () => socket.destroy();
  client.on('error', () => {});
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    await client.connect();
    const peer = client.connection.stream;
    const tlsVersion = peer instanceof TLSSocket && peer.authorized ? peer.getProtocol() : null;
    if (tlsVersion !== 'TLSv1.2' && tlsVersion !== 'TLSv1.3') throw new Error('Verified PostgreSQL TLS is required');

    await client.query('BEGIN READ ONLY');
    const { rows } = await client.query<DatabaseIdentity>(`select session_user::text as "startupLogin",
      current_user::text as "effectiveRole", current_database()::text as database,
      current_setting('transaction_read_only') = 'on' as "transactionReadOnly"`);
    await client.query('ROLLBACK');
    if (rows.length !== 1 || !rows[0].transactionReadOnly) throw new Error('Read-only identity was not verified');
    return { ...rows[0], tlsVersion };
  } finally {
    signal.removeEventListener('abort', abort);
    socket.destroy();
    void client.end().catch(() => {});
  }
};

/** Optional read-only observation from the existing API function, before normal HTTP handling. */
export function createStagedRuntimeObserver(options: ObservationOptions) {
  const { buildSha, env = process.env, now = Date.now, log = jsonLog,
    readIdentity = readDatabaseIdentity, budgetMs = probeBudgetMs } = options;
  let attempted = false;

  return async (req: ObservationRequest) => {
    if (attempted || !/^[0-9a-f]{40}$/.test(buildSha)) return;
    const requestedAt = now();
    const identity = observationInputs(req, env, requestedAt);
    if (!identity) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const app = loadConfig([], env);
      if (!app.vercel || app.mode !== 'google' || new URL(app.origin).host === identity.hostname ||
          !app.controlUrl || !app.kpiUrl || !app.kpiCutoverIngressUrl) return;
      attempted = true;
      const sources = { workspace: app.controlUrl, kpi: app.kpiUrl, ingress: app.kpiCutoverIngressUrl };
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Runtime proof deadline')),
          Math.min(probeBudgetMs, budgetMs, identity.expires - requestedAt));
      });
      const work = Promise.all(Object.entries(sources).map(async ([store, url]) => {
        const configured = new URL(url);
        const session = await readIdentity(url, env, controller.signal);
        const startupLogin = decodeURIComponent(configured.username).split('.')[0];
        const database = decodeURIComponent(configured.pathname.slice(1));
        if (!database || session.startupLogin !== startupLogin || session.effectiveRole !== startupLogin ||
            session.database !== database || !session.transactionReadOnly) throw new Error('Effective identity mismatch');
        return { store, session };
      }));
      const observed = await Promise.race([work, deadline]);
      const observedAt = now();
      if (observedAt >= identity.expires || observed.length !== 3 ||
          new Set(observed.map(row => row.session.startupLogin)).size !== 3 ||
          new Set(observed.map(row => row.session.database)).size !== 1) return;
      log({
        event: 'staged-runtime-binding', schema: 'smartkpi.staged-runtime-binding-observation.v1', buildSha,
        challenge: identity.challenge, deploymentId: identity.deploymentId, projectId: identity.projectId,
        hostname: identity.hostname, target: identity.target, observedAt: new Date(observedAt).toISOString(),
        workspaceScopeSha256: fingerprint(app.workspaceScopeId),
        bindings: observed.map(({ store, session }) => ({ store, tls: session.tlsVersion,
          identitySha256: fingerprint(JSON.stringify([store, session.database, session.startupLogin])) })),
      });
    } catch {
      // Optional proof failure cannot change the ordinary response or log driver errors.
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
}
