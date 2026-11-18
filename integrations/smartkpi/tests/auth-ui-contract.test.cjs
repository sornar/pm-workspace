const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function extractFunction(source, name) {
  let start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  if (source.slice(start - 6, start) === 'async ') start -= 6;
  const paramsStart = source.indexOf('(', start);
  let paramsDepth = 0;
  let paramsEnd = paramsStart;
  for (; paramsEnd < source.length; paramsEnd += 1) {
    if (source[paramsEnd] === '(') paramsDepth += 1;
    if (source[paramsEnd] === ')') paramsDepth -= 1;
    if (paramsDepth === 0) break;
  }
  const bodyStart = source.indexOf('{', paramsEnd);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`unterminated ${name}`);
}

test('PM session gate replaces the standalone login and protects initial rendering', () => {
 const html=read('index.html');
 assert.match(html,/id="authGate"/);assert.match(html,/id="authenticatedApp"[^>]+hidden[^>]+inert/);
 assert.doesNotMatch(html,/id="loginForm"|id="signOutBtn"|src="supabase.js"|src="auth-client.js"/);
 assert.ok(html.indexOf('src="pm-auth.js"') < html.indexOf('src="script.js"'));
});
test('KPI transport uses the PM CSRF token with no browser Supabase credential', () => {
 const script=read('script.js');const auth=read('pm-auth.js');
 assert.match(script,/SmartKpiAuth.getHeaders/);assert.match(auth,/X-CSRF-Token/);
 assert.doesNotMatch(script,/getAccessToken|SUPABASE_PUBLISHABLE_KEY|Authorization:|ensureSupabaseConfigured/);
 assert.doesNotMatch(auth,/createClient|localStorage|sessionStorage/);
 assert.doesNotMatch(script,/saveKpiData\(seedKpis\)/);
});

test('protected transport aborts and generation-guards stale work', () => {
  const script = read('script.js');
  assert.match(script, /protectedRequestControllers/);
  assert.match(script, /function abortProtectedRequests/);
  assert.match(script, /new AbortController\(\)/);
  assert.match(script, /SmartKpiAuth\.getGeneration\(\)/);
  assert.match(script, /assertAuthGeneration/);
  assert.match(script, /expectedGeneration/);
});

test('trusted auth headers override request-specific headers and raw backend errors stay private', () => {
  const script = read('script.js');
  assert.match(script, /\.\.\.options\.headers,[\s\S]*\.\.\.authHeaders/);
  assert.doesNotMatch(script, /responseData\.message/);
  assert.doesNotMatch(script, /message \|\| responseData\.hint/);
  assert.doesNotMatch(script, /localStorage\.setItem/);
});

test('PM access failure clears protected state', () => {
 const script=read('script.js');assert.match(script,/PM Workspace access unavailable/);assert.match(script,/SmartKpiAuth.invalidate/);
});

test('admin A response cannot commit after signout and viewer B activation even when abort is ignored', async () => {
  const source = read('script.js');
  const functionNames = [
    'assertAuthGeneration',
    'getSupabaseHeaders',
    'supabaseRequest',
    'fetchRemoteKpis',
    'loadKpiData'
  ];
  const oldResponse = {};
  oldResponse.promise = new Promise(resolve => { oldResponse.resolve = resolve; });
  const state = {
    generation: 1,
    context: { active: true, username: 'admin.a' },
    token: 'admin-token',
    cache: [],
    fetchMode: 'slow'
  };
  const sandbox = {
    AbortController,
    URL,
    protectedRequestControllers: new Set(),
    SUPABASE_ANON_KEY: 'publishable-key',
    SmartKpiAuth: {
      getGeneration: () => state.generation,
      getContext: () => state.context,
      getHeaders: () => ({'X-CSRF-Token':state.token})
    },
    ensureSupabaseConfigured() {},
    buildSupabaseTableUrl: () => 'https://example.invalid/rest/v1/kpis',
    mapSupabaseRowToKpi: row => row,
    setKpiCache: rows => { state.cache = rows; },
    fetch: async () => state.fetchMode === 'slow'
      ? oldResponse.promise
      : ({ ok: true, text: async () => JSON.stringify([{ id: 'viewer-row' }]) })
  };
  vm.createContext(sandbox);
  vm.runInContext(functionNames.map(name => extractFunction(source, name)).join('\n'), sandbox);

  const oldLoad = sandbox.loadKpiData(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  state.generation = 2;
  state.context = null;
  state.token = null;
  state.generation = 3;
  state.context = { active: true, username: 'viewer.b' };
  state.token = 'viewer-token';
  state.fetchMode = 'viewer';
  oldResponse.resolve({ ok: true, text: async () => JSON.stringify([{ id: 'admin-row' }]) });

  await assert.rejects(oldLoad, /STALE_AUTH_OPERATION/);
  assert.deepEqual(state.cache, []);
  await sandbox.loadKpiData(3);
  assert.equal(JSON.stringify(state.cache), JSON.stringify([{ id: 'viewer-row' }]));
});

test('same auth generation cannot clear, abort, reload, or duplicate dashboard handlers', () => {
  const script = read('script.js');
  const activate = extractFunction(script, 'activateAuthenticatedSession');
  const bind = extractFunction(script, 'bindDashboardHandlers');
  const calls = {clear: 0, show: 0, bind: 0, load: 0};
  let generation = 1;
  const sandbox = {lastActivatedGeneration: -1, SmartKpiAuth: {getGeneration: () => generation},
    clearProtectedState() { calls.clear++; sandbox.lastActivatedGeneration = -1; },
    showAuthenticatedApp() { calls.show++; }, bindDashboardHandlers() { calls.bind++; }, initializeApp() { calls.load++; }};
  vm.runInNewContext(activate, sandbox);
  sandbox.activateAuthenticatedSession({active: true}, 1);
  sandbox.activateAuthenticatedSession({active: true}, 1);
  assert.deepEqual(calls, {clear: 0, show: 1, bind: 1, load: 1});
  generation = 2;
  sandbox.activateAuthenticatedSession({active: true}, 2);
  sandbox.activateAuthenticatedSession({active: true}, 2);
  assert.deepEqual(calls, {clear: 1, show: 2, bind: 2, load: 2});
  assert.match(bind, /if \(dashboardInitialized\) return;/);
});
