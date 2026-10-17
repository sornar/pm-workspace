import { createClient } from 'npm:@supabase/supabase-js@2.110.1';
import '../_shared/auth-core.js';
import './validation.js';
import './handler-helpers.js';
import './operations.js';

type AnyRecord = Record<string, any>;

function readNamedKey(dictionaryName: string, legacyName: string): string {
  const dictionaryValue = String(Deno.env.get(dictionaryName) ?? '').trim();
  if (dictionaryValue) {
    try {
      const parsed = JSON.parse(dictionaryValue) as Record<string, unknown>;
      const candidate = parsed.default ?? Object.values(parsed).find(value =>
        typeof value === 'string' && value.trim().length > 0
      );
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    } catch {
      // A malformed hosted secret is a configuration error; the legacy fallback keeps local
      // development and projects still using the legacy keys operational.
    }
  }
  return String(Deno.env.get(legacyName) ?? '').trim();
}

const projectUrl = Deno.env.get('SUPABASE_URL') ?? '';
const publishableKey = readNamedKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
const serviceRoleKey = readNamedKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
const globals = globalThis as unknown as AnyRecord;
const { normalizeAdminRequest } = globals.SmartKpiAdminValidation;
const { isAllowedOrigin, extractBearerToken } = globals.SmartKpiAdminHelpers;
const { createOperations, authorizeCaller, paginateRows, OperationError } = globals.SmartKpiAdminOperations;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type StatusError = Error & { status: number };

function isStatusError(error: unknown): error is StatusError {
  return error instanceof HttpError ||
    (typeof OperationError === 'function' && error instanceof OperationError);
}

function corsHeaders(origin: string) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin'
  };
}

function json(status: number, body: AnyRecord, origin = '') {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (isAllowedOrigin(origin)) Object.assign(headers, corsHeaders(origin));
  return new Response(JSON.stringify(body), { status, headers });
}

function requireConfiguration() {
  if (!projectUrl || !publishableKey || !serviceRoleKey) {
    throw new HttpError(500, 'Service configuration is unavailable.');
  }
}

function makeClient(key: string, options: AnyRecord = {}) {
  return createClient(projectUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false }, ...options
  });
}

async function requireAdmin(req: Request) {
  const token = extractBearerToken(req.headers.get('Authorization') ?? '');
  if (!token) throw new HttpError(401, 'Authentication is required.');
  requireConfiguration();
  const callerClient = makeClient(publishableKey, {
    global: { headers: { Authorization: `Bearer ${token}` } }
  });
  return authorizeCaller(token, {
    getIdentity: async (value: string) => {
      const { data, error } = await callerClient.auth.getUser(value);
      if (error) throw error;
      return data.user;
    },
    getCallerProfile: async (userId: string) => {
      const { data, error } = await callerClient.from('app_users')
        .select('user_id,authority,is_active').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data;
    }
  });
}

function createAdapter(admin: any) {
  const PAGE_SIZE = 500;
  async function paginateTable(table: string, columns: string, order: string, tieBreaker: string) {
    return paginateRows(async (from: number, to: number) => {
      const { data, error } = await admin.from(table).select(columns).order(order)
        .order(tieBreaker).range(from, to);
      if (error) throw error;
      return data ?? [];
    }, PAGE_SIZE);
  }
  return {
    listProfiles: () => paginateTable(
      'app_users', 'user_id,username,authority,is_active,created_at', 'username', 'user_id'
    ),
    listAssignments: () => paginateTable(
      'user_team_access', 'user_id,team_name', 'user_id', 'team_name'
    ),
    listAuthUsers: async () => {
      const users: AnyRecord[] = [];
      for (let page = 1; ; page += 1) {
        const result = await admin.auth.admin.listUsers({ page, perPage: PAGE_SIZE });
        if (result.error) throw result.error;
        const values = result.data.users ?? [];
        users.push(...values);
        if (values.length < PAGE_SIZE) return users;
      }
    },
    getTargetProfile: async (userId: string) => {
      const { data, error } = await admin.from('app_users').select('user_id,username')
        .eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data;
    },
    createAuthUser: async (attributes: AnyRecord) => {
      const { data, error } = await admin.auth.admin.createUser(attributes);
      if (error || !data.user) throw error ?? new Error('Auth user creation failed');
      return data.user;
    },
    deleteAuthUser: async (userId: string) => {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
    },
    updateAuthPassword: async (userId: string, password: string) => {
      const { error } = await admin.auth.admin.updateUserById(userId, { password });
      if (error) throw error;
    },
    rpc: async (name: string, args: AnyRecord) => {
      const { data, error } = await admin.rpc(name, args);
      if (error) throw error;
      return data;
    }
  };
}

Deno.serve(async (req: Request) => {
  const startedAt = Date.now();
  const origin = req.headers.get('Origin') ?? '';
  let action = 'unknown', callerUserId = '', targetUserId = '';
  let status = 500;
  try {
    if (req.method === 'OPTIONS') {
      if (!isAllowedOrigin(origin)) {
        status = 403;
        return json(status, { ok: false, error: 'Origin is not allowed.' });
      }
      status = 204;
      return new Response(null, { status, headers: corsHeaders(origin) });
    }
    if (origin && !isAllowedOrigin(origin)) throw new HttpError(403, 'Origin is not allowed.');
    if (req.method !== 'POST') throw new HttpError(405, 'Method is not allowed.');
    callerUserId = await requireAdmin(req);
    let input: AnyRecord;
    try { input = normalizeAdminRequest(await req.json()); }
    catch { throw new HttpError(400, 'Request validation failed.'); }
    action = input.action;
    targetUserId = input.userId ?? '';
    const admin = makeClient(serviceRoleKey);
    const data = await createOperations(createAdapter(admin)).dispatch(callerUserId, input);
    status = 200;
    return json(status, { ok: true, data }, origin);
  } catch (error) {
    const publicError = isStatusError(error) ? error : null;
    status = publicError?.status ?? 500;
    const message = publicError?.message ?? 'Unexpected service error.';
    return json(status, { ok: false, error: message }, origin);
  } finally {
    console.info(JSON.stringify({ action, callerUserId, targetUserId, status,
      durationMs: Date.now() - startedAt }));
  }
});
