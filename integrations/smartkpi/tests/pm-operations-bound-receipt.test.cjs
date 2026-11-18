const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createHash, webcrypto} = require('node:crypto');

const command = {type: 'delete', ids: [1]};
const commandHash = createHash('sha256').update('{"ids":[1],"type":"delete"}').digest('hex');
const requestId = 'request-0001';
const complete = overrides => ({status: 'completed', actorId: 'alice', workspaceId: 'workspace', requestId, commandHash, result: {ok: true}, ...overrides});
function digestCommand(value) {
  const stable = item => item && typeof item === 'object' ? (Array.isArray(item) ? item.map(stable) : Object.fromEntries(Object.keys(item).sort().map(key => [key, stable(item[key])]))) : item;
  return createHash('sha256').update(JSON.stringify(stable(JSON.parse(JSON.stringify(value))))).digest('hex');
}

function harness(sharedMap) {
  const map = sharedMap ?? new Map(), calls = [], events = {};
  let listener, context, generation = 0, handler = async () => { throw Error('unexpected request'); }, lock = async (_key, fn) => fn(), readOnly = false, readFails = false, removeMode = '', failPendingWrite = false;
  const element = () => ({dataset: {}, textContent: '', children: [], classList: {contains: () => false, toggle: () => {}, add: () => {}}, append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = nodes; }, setAttribute: () => {}, addEventListener: () => {}, remove: () => {}, close: () => {}, showModal: () => {}, style: {setProperty: () => {}, removeProperty: () => {}}});
  const status = element(), body = element();
  body.classList.toggle = (name, value) => { if (name === 'kpi-readonly') readOnly = value; };
  const document = {body, createElement: element, getElementById: id => id === 'kpiRecoveryStatus' ? status : null, querySelector: () => element(), querySelectorAll: () => [], addEventListener: () => {}};
  const localStorage = {getItem: key => { if (readFails) throw Error('synthetic storage read failure'); return map.get(key) ?? null; }, setItem: (key, value) => { if (failPendingWrite && key.startsWith('pm-journal-sidecar:v2:') && JSON.parse(value).state === 'pending') { failPendingWrite = false; throw Error('synthetic sidecar write failure'); } map.set(key, value); }, removeItem: key => { if (removeMode === 'throw') throw Error('synthetic removal failure'); if (removeMode !== 'ignore') map.delete(key); if (removeMode === 'readUntilReset') readFails = true; }};
  const auth = {onChange: fn => { listener = fn; }, getContext: () => context, getGeneration: () => generation, request: async (url, options) => { calls.push({url, options}); return handler(url, options); }};
  const sandbox = {document, localStorage, location: {origin: 'http://local'}, navigator: {onLine: true, locks: {request: (...args) => lock(...args)}}, SmartKpiAuth: auth,
    crypto: {randomUUID: () => requestId, subtle: webcrypto.subtle}, TextEncoder, window: {addEventListener: (name, fn) => { events[name] = fn; }},
    loadKpiData: async () => {}, refreshUi: () => {}, closeModal: () => {}, closeDeleteModal: () => {}, structuredClone, Blob, URL, setTimeout, console};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pm-operations.js'), 'utf8'), sandbox);
  const setActor = (id, capabilities = {}) => { context = id ? {id, workspaceId: 'workspace', canCreateKpis: true, canReadKpiRecovery: true, canManageKpiRecovery: true, ...capabilities} : null; generation++; listener({context, generation}); };
  const key = id => `pm:kpi:pending:http://local:workspace:${id}`;
  setActor('alice');
  return {api: sandbox.SmartKpiOperations, map, calls, key, setActor, readOnly: () => readOnly, status: () => status.children.map(child => child.textContent), setHandler: fn => { handler = fn; }, setLock: fn => { lock = fn; },
    emitStorage: key => events.storage({key}), setReadFails: value => { readFails = value; }, setRemoveMode: value => { removeMode = value; }, failNextPending: () => { failPendingWrite = true; }, setGlobals: values => Object.assign(sandbox, values), disableCrypto: () => { sandbox.crypto.subtle = undefined; }};
}

test('a successful POST clears its journal only after a matching bound outcome', async () => {
  const h = harness();
  h.setHandler(async url => url.includes('/commands') ? {ok: true} : complete());
  assert.deepEqual(JSON.parse(JSON.stringify(await h.api.command(command))), {ok: true});
  assert.equal(h.calls.length, 2);
  assert.match(h.calls[1].url, /outcome.*request-0001/);
  assert.equal(h.map.has(h.key('alice')), false);
});

test('a mismatched bound outcome never clears or replays the original request', async () => {
  for (const outcome of [complete({requestId: 'another-request'}), complete({commandHash: '0'.repeat(64)}), {status: 'completed', requestId, result: {ok: true}}]) {
    const h = harness();
    h.setHandler(async url => url.includes('/commands') ? {ok: true} : outcome);
    await assert.rejects(h.api.command(command));
    assert.equal(JSON.parse(h.map.get(h.key('alice'))).requestId, requestId);
    assert.equal(h.calls.length, 2);
    assert.equal(h.readOnly(), true);
  }
});

test('an unknown outcome does not resend a stored request', async () => {
  const h = harness();
  h.map.set(h.key('alice'), JSON.stringify({requestId, command}));
  h.setActor('alice');
  h.setHandler(async () => ({status: 'unknown', requestId}));
  await h.api.recover();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /outcome/);
  assert.ok(h.map.has(h.key('alice')));
  assert.equal(h.readOnly(), true);
});

test('unfinished recovery only checks; a later bound completion settles without a repost', async () => {
  const h = harness(), entry = {requestId, command};
  let closed = 0, refreshed = 0, entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const first = new Promise(resolve => { release = resolve; });
  h.setGlobals({closeDeleteModal: () => { closed++; }, refreshUi: () => { refreshed++; }});
  h.map.set(h.key('alice'), JSON.stringify(entry));
  h.setActor('alice');
  const unfinished = {status: 'unfinished', actorId: 'alice', workspaceId: 'workspace', requestId};
  let lookups = 0;
  h.setHandler(async url => { assert.match(url, /outcome/); lookups++; if (lookups === 1) { entered(); return first; } return lookups === 2 ? unfinished : complete(); });
  const checking = h.api.recover(); await reached;
  const during = h.status();
  release(unfinished); await checking;
  assert.equal(h.calls.length, 1, 'unfinished recovery must not repost');
  assert.match(during[0], /checking outcome/i);
  assert.equal(during.includes('Check outcome'), false);
  assert.match(h.status()[0], /not confirmed/i);
  assert.equal(h.status().includes('Check outcome'), true);
  await h.api.recover();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), entry);
  assert.equal(h.readOnly(), true);
  assert.equal(closed, 0); assert.equal(refreshed, 0);
  await h.api.recover();
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls.every(call => call.url.includes('/outcome')), true);
  assert.equal(h.map.has(h.key('alice')), false);
  assert.equal(h.readOnly(), false);
  assert.equal(closed, 1); assert.equal(refreshed, 1);
});

test('an unbound 4xx followed by unfinished outcome keeps the request', async () => {
  const h = harness();
  h.setHandler(async url => {
    if (url.includes('/commands')) { const error = Error('synthetic rejection'); error.status = 409; throw error; }
    return {status: 'unfinished', actorId: 'alice', workspaceId: 'workspace', requestId};
  });
  await assert.rejects(h.api.command(command));
  assert.equal(h.calls.length, 2);
  assert.ok(h.map.has(h.key('alice')));
  assert.equal(h.readOnly(), true);
});

test('an unknown 503 and unfinished outcome keep the original request without reposting', async () => {
  const h = harness();
  h.setHandler(async url => {
    if (url.includes('/commands')) { const error = Error('synthetic unknown'); error.status = 503; error.outcome = 'unknown'; throw error; }
    return {status: 'unfinished', actorId: 'alice', workspaceId: 'workspace', requestId};
  });
  await assert.rejects(h.api.command(command), error => error.status === 503 && error.outcome === 'unknown');
  await h.api.recover();
  assert.equal(h.calls.filter(call => call.url.includes('/commands')).length, 1);
  assert.equal(h.calls.filter(call => call.url.includes('/outcome')).length, 2);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), {requestId, command});
  assert.equal(h.readOnly(), true);
});

test('unfinished recovery followed by a bound rejection reports it without a repost', async () => {
  const h = harness(), entry = {requestId, command};
  h.map.set(h.key('alice'), JSON.stringify(entry)); h.setActor('alice');
  let count = 0;
  h.setHandler(async url => {
    assert.match(url, /outcome/);
    return ++count === 1
      ? {status: 'unfinished', actorId: 'alice', workspaceId: 'workspace', requestId}
      : {status: 'rejected', actorId: 'alice', workspaceId: 'workspace', requestId, commandHash, error: {code: 'VALIDATION', status: 400}};
  });
  await h.api.recover();
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), entry);
  assert.equal(h.readOnly(), true);
  await h.api.recover();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls.every(call => call.url.includes('/outcome')), true);
  assert.equal(h.map.has(h.key('alice')), false);
  assert.equal(h.readOnly(), false);
  assert.match(h.status()[0], /request was rejected/i);
});

test('a bound terminal rejection settles the journal and returns its error', async () => {
  const h = harness();
  h.setHandler(async url => {
    if (url.includes('/commands')) { const error = Error('synthetic rejection'); error.status = 400; error.outcome = 'rejected'; throw error; }
    return {status: 'rejected', actorId: 'alice', workspaceId: 'workspace', requestId, commandHash, error: {code: 'VALIDATION', status: 400}};
  });
  await assert.rejects(h.api.command(command), error => error.code === 'VALIDATION' && error.outcome === 'rejected');
  assert.equal(h.calls.length, 2);
  assert.equal(h.map.has(h.key('alice')), false);
  assert.equal(h.readOnly(), false);
});

test('a conflict journal remains if the draft cannot be restored before settlement', async () => {
  const h = harness(), conflict = {type: 'save', rows: [{id: 1, name: 'Synthetic draft'}], expected: {1: 'a'.repeat(64)}};
  h.setGlobals({getKpiById: () => ({id: 1, revision: 'b'.repeat(64)}), mapKpiToSupabaseRow: row => row,
    restoreKpiConflictDraft: () => { throw Error('synthetic draft restoration failure'); }});
  h.setHandler(async url => url.includes('/commands') ? {ok: false} : {
    status: 'rejected', actorId: 'alice', workspaceId: 'workspace', requestId, commandHash: digestCommand(conflict), error: {code: 'KPI_CONFLICT', status: 409, conflictId: 1}
  });
  await assert.rejects(h.api.command(conflict), /draft restoration failure/);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), {requestId, command: conflict});
  assert.equal(h.readOnly(), true);
});

test('same-ID journal replacement with different command survives an older response', async () => {
  const h = harness();
  let started, release;
  const reached = new Promise(resolve => { started = resolve; }), gate = new Promise(resolve => { release = resolve; });
  h.setHandler(async url => { if (url.includes('/commands')) { started(); return gate; } return complete(); });
  const work = h.api.command(command);
  await reached;
  const replacement = {requestId, command: {type: 'delete', ids: [2]}}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
  h.map.set(h.key('alice'), JSON.stringify(replacement));
  h.map.set(side, JSON.stringify({version: 3, state: 'pending', envelope: replacement}));
  release({ok: true});
  await assert.rejects(work);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), replacement);
  assert.equal(h.readOnly(), true);
  assert.equal(h.calls.length, 1);
});

test('an account switch while waiting for a lock never posts under the new actor', async () => {
  const h = harness();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  h.setLock(async (_key, fn) => { await gate; return fn(); });
  const work = h.api.command(command);
  h.setActor('bob');
  release();
  await assert.rejects(work);
  assert.equal(h.calls.length, 0);
  assert.equal(h.map.size, 0);
});

test('an account switch during outcome lookup leaves both actors journals intact', async () => {
  const h = harness();
  let started, release;
  const reached = new Promise(resolve => { started = resolve; }), gate = new Promise(resolve => { release = resolve; });
  h.setHandler(async url => { if (url.includes('/commands')) return {ok: true}; started(); return gate; });
  const work = h.api.command(command);
  await reached;
  const bob = {requestId: 'bob-request-01', command: {type: 'delete', ids: [2]}};
  h.map.set(h.key('bob'), JSON.stringify(bob));
  h.setActor('bob');
  release(complete());
  await assert.rejects(work);
  assert.equal(JSON.parse(h.map.get(h.key('alice'))).requestId, requestId);
  assert.deepEqual(JSON.parse(h.map.get(h.key('bob'))), bob);
  assert.equal(h.readOnly(), true);
});

test('an account switch while the POST is in flight keeps the original owner journal', async () => {
  const h = harness(); let release, entered;
  const reached = new Promise(resolve => { entered = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  h.setHandler(async url => { assert.match(url, /commands/); entered(); return response; });
  const work = h.api.command(command); await reached;
  const bob = {requestId: 'bob-request-01', command: {type: 'delete', ids: [2]}};
  h.map.set(h.key('bob'), JSON.stringify(bob)); h.setActor('bob'); release({ok: true});
  await assert.rejects(work);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), {requestId, command});
  assert.deepEqual(JSON.parse(h.map.get(h.key('bob'))), bob);
  assert.equal(h.calls.length, 1);
});

test('silent and throwing storage removal failures retain the pending request', async () => {
  for (const mode of ['ignore', 'throw']) {
    const h = harness(); h.setRemoveMode(mode);
    h.setHandler(async url => url.includes('/commands') ? {ok: true} : complete());
    await assert.rejects(h.api.command(command));
    assert.equal(JSON.parse(h.map.get(h.key('alice'))).requestId, requestId);
    assert.equal(h.readOnly(), true);
  }
});

test('a corrupt sidecar blocks dispatch rather than silently clearing it', async () => {
  const h = harness(), side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
  h.map.set(side, '{broken'); h.setActor('alice');
  await assert.rejects(h.api.command(command));
  assert.equal(h.calls.length, 0);
  assert.equal(h.map.get(side), '{broken');
  assert.equal(h.readOnly(), true);
});

test('an envelope-free legacy marker cannot establish a bound terminal outcome', async () => {
  for (const state of ['shape-acknowledged', 'first-rejected']) {
    const h = harness(), side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
    const marker = {version: 2, state, requestId};
    h.map.set(side, JSON.stringify(marker)); h.setActor('alice');
    assert.equal(h.readOnly(), true);
    await assert.rejects(h.api.command(command));
    assert.deepEqual(JSON.parse(h.map.get(side)), marker);
    assert.equal(h.calls.length, 0);
  }
});

test('a legacy pending envelope is adopted for read-only checks, or held on storage failure', async () => {
  for (const blocked of [false, true]) {
    const h = harness(), entry = {requestId, command}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
    h.map.set(h.key('alice'), JSON.stringify(entry)); h.setActor('alice');
    if (blocked) h.failNextPending();
    h.setHandler(async url => {
      assert.match(url, /outcome/);
      assert.deepEqual(JSON.parse(h.map.get(side)), {version: 3, state: 'pending', envelope: entry});
      return {status: 'unfinished', actorId: 'alice', workspaceId: 'workspace', requestId};
    });
    if (blocked) await assert.rejects(h.api.recover(), /sidecar write failure/); else await h.api.recover();
    assert.equal(h.calls.filter(call => call.url.includes('/commands')).length, 0);
    assert.equal(h.calls.length, blocked ? 0 : 1);
    assert.equal(h.readOnly(), true);
    assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), entry);
  }
});

test('revoking recovery access during lookup keeps the original request locked', async () => {
  const h = harness(), entry = {requestId, command};
  let entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  h.map.set(h.key('alice'), JSON.stringify(entry)); h.setActor('alice');
  h.setHandler(async url => { assert.match(url, /outcome/); entered(); return response; });
  const work = h.api.recover(); await reached;
  h.setActor('alice', {canReadKpiRecovery: false}); release(complete()); await work;
  assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), entry);
  assert.equal(h.readOnly(), true);
  assert.match(h.status()[0], /recovery access/i);
  h.setActor('alice'); h.setHandler(async url => { assert.match(url, /outcome/); return complete(); });
  await h.api.recover();
  assert.equal(h.calls.length, 2); assert.equal(h.map.has(h.key('alice')), false);
  assert.equal(h.readOnly(), false);
});

test('a failed readback after primary removal is recoverable after reload without reposting', async () => {
  const shared = new Map(), first = harness(shared); first.setRemoveMode('readUntilReset');
  first.setHandler(async url => url.includes('/commands') ? {ok: true} : complete());
  await assert.rejects(first.api.command(command)); assert.equal(first.readOnly(), true);
  assert.equal(shared.has(first.key('alice')), false);
  const reloaded = harness(shared); reloaded.setHandler(async () => complete());
  assert.equal(reloaded.readOnly(), true); await reloaded.api.recover();
  assert.equal(reloaded.calls.length, 1); assert.match(reloaded.calls[0].url, /outcome/);
  assert.equal(reloaded.readOnly(), false);
});

test('a different cross-tab marker cannot replace an observed pending command', async () => {
  for (const replacement of [
    {version: 3, state: 'settled', requestId: 'different-0001', commandHash},
    {version: 2, state: 'pending', envelope: {requestId: 'different-0001', command}}
  ]) {
    const h = harness(), entry = {requestId, command}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
    h.map.set(h.key('alice'), JSON.stringify(entry)); h.map.set(side, JSON.stringify({version: 2, state: 'pending', envelope: entry})); h.setActor('alice');
    h.map.delete(h.key('alice')); h.map.set(side, JSON.stringify(replacement)); h.emitStorage(side);
    await assert.rejects(h.api.command(command)); assert.equal(h.calls.length, 0); assert.equal(h.readOnly(), true);
    assert.deepEqual(JSON.parse(h.map.get(side)), replacement);
  }
});

test('an unreadable storage event retains its owner pending request across account switches', async () => {
  const h = harness(), entry = {requestId, command}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
  h.map.set(h.key('alice'), JSON.stringify(entry)); h.map.set(side, JSON.stringify({version: 2, state: 'pending', envelope: entry})); h.setActor('alice');
  h.map.clear(); h.setReadFails(true); h.emitStorage(null); assert.equal(h.readOnly(), true);
  h.setActor('bob'); h.setReadFails(false); h.setActor('alice'); assert.equal(h.readOnly(), true);
  h.setHandler(async () => complete()); await h.api.recover();
  assert.equal(h.calls.length, 1); assert.match(h.calls[0].url, /outcome/); assert.equal(h.readOnly(), false);
});

test('a malformed pending envelope blocks dispatch without being erased', async () => {
  for (const raw of ['{broken', JSON.stringify({requestId, command: null}), JSON.stringify({requestId: 'bad', command})]) {
    const h = harness(); h.map.set(h.key('alice'), raw); h.setActor('alice');
    await assert.rejects(h.api.command(command));
    assert.equal(h.calls.length, 0); assert.equal(h.map.get(h.key('alice')), raw); assert.equal(h.readOnly(), true);
  }
});

test('client Web Crypto matches server digest after JSON wire normalization', async () => {
  const {digest} = require('../../../server/kpi-protocol.ts');
  const vectors = [
    {type: 'delete', ids: [1], '10': 'ten', '2': 'two', nested: {z: 'ไทย\u0000😀', a: [{b: 3, a: 2}]}},
    {type: 'delete', ids: [1], nested: [null, -0, 1e-7, 1e21, true, '', {undef: undefined, number: NaN}]},
    {type: 'delete', ids: [1], text: 'combining e\u0301 and é', nested: {'01': 'x', '1': 'y'}}
  ];
  for (const value of vectors) {
    const h = harness(), wire = JSON.parse(JSON.stringify(value)), hash = digest(wire);
    h.setHandler(async url => url.includes('/commands') ? {ok: true} : complete({commandHash: hash}));
    await h.api.command(value); assert.equal(h.map.has(h.key('alice')), false);
  }
});

test('an observed request survives another tab deleting its storage', async () => {
  const h = harness(), envelope = {requestId, command}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
  h.map.set(h.key('alice'), JSON.stringify(envelope));
  h.map.set(side, JSON.stringify({version: 3, state: 'pending', envelope}));
  h.setActor('alice');
  h.map.clear(); h.emitStorage(null);
  assert.equal(h.readOnly(), true);
  h.setHandler(async () => complete());
  await h.api.recover();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /outcome/);
  assert.equal(h.readOnly(), false);
});

test('a second tab settling a request still requires a bound outcome before clearing the observed copy', async () => {
  const h = harness(), envelope = {requestId, command}, side = 'pm-journal-sidecar:v2:' + encodeURIComponent(h.key('alice'));
  h.map.set(h.key('alice'), JSON.stringify(envelope));
  h.map.set(side, JSON.stringify({version: 3, state: 'pending', envelope}));
  h.setActor('alice');
  h.map.delete(h.key('alice'));
  h.map.set(side, JSON.stringify({version: 3, state: 'settled', requestId, commandHash}));
  h.emitStorage(side);
  assert.equal(h.readOnly(), true);
  h.setHandler(async () => complete());
  await h.api.recover();
  assert.equal(h.calls.length, 1);
  assert.equal(h.readOnly(), false);
});

test('missing Web Crypto blocks sending before a journal is created', async () => {
  const h = harness(); h.disableCrypto();
  await assert.rejects(h.api.command(command), /verification is unavailable/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.map.size, 0);
});

test('a pending request remains on the device if recovery access is revoked', async () => {
  const h = harness(), envelope = {requestId, command};
  h.map.set(h.key('alice'), JSON.stringify(envelope));
  h.setActor('alice', {canCreateKpis: false, canReadKpiRecovery: false, canManageKpiRecovery: false});
  await h.api.recover();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), envelope);
  assert.equal(h.readOnly(), true);
});

test('an unavailable outcome does not discard or replay a pending request', async () => {
  const h = harness(), envelope = {requestId, command};
  h.map.set(h.key('alice'), JSON.stringify(envelope)); h.setActor('alice');
  h.setHandler(async () => { const error = Error('synthetic forbidden'); error.status = 403; throw error; });
  await h.api.recover();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(JSON.parse(h.map.get(h.key('alice'))), envelope);
  assert.equal(h.readOnly(), true);
});

test('a storage read failure prevents dispatch', async () => {
  const h = harness(); h.setReadFails(true);
  await assert.rejects(h.api.command(command), /storage read failure/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.readOnly(), true);
});

const revision = 'a'.repeat(64);
const resultCases = [
  {name: 'save', command: {type: 'save', rows: [{id: 2}, {id: 1}]}, valid: [{id: 1, revision}, {id: 2, revision}], invalid: [{id: 1, revision}, {id: 3, revision}]},
  {name: 'delete', command: {type: 'delete', ids: [1]}, valid: {ok: true}, invalid: {ok: false}},
  {name: 'restore', command: {type: 'restore', id: 1}, valid: {id: 1, revision}, invalid: {id: 2, revision}},
  {name: 'previewImport', command: {type: 'previewImport', rows: [{}, {}]}, valid: {id: requestId, actorId: 'alice', rows: [{status: 'invalid'}, {status: 'ready'}]}, invalid: {id: 'another-request', actorId: 'alice', rows: [{}, {}]}},
  {name: 'previewUndo', command: {type: 'previewUndo', importId: 'import-0001'}, valid: {id: 'import-0001', rows: []}, invalid: {id: 'wrong', rows: []}},
  {name: 'applyImportRow', command: {type: 'applyImportRow', importId: 'import-0001', index: 1}, valid: {line: 3, status: 'skipped'}, invalid: {line: 2, status: 'skipped'}},
  {name: 'undoImportRow', command: {type: 'undoImportRow', importId: 'import-0001', index: 0}, valid: {line: 2, undone: true}, invalid: {line: 3, undone: true}}
];
for (const item of resultCases) {
  test(`${item.name} accepts only the expected bound result shape`, async () => {
    for (const [result, accepted] of [[item.valid, true], [item.invalid, false]]) {
      const h = harness(), hash = digestCommand(item.command);
      h.setHandler(async url => url.includes('/commands') ? result : {status: 'completed', actorId: 'alice', workspaceId: 'workspace', requestId, commandHash: hash, result});
      if (accepted) assert.deepEqual(JSON.parse(JSON.stringify(await h.api.command(item.command))), item.valid);
      else await assert.rejects(h.api.command(item.command));
      assert.equal(h.map.has(h.key('alice')), !accepted);
      assert.equal(h.calls.length, 2);
    }
  });
}

test('outcome owner and workspace must match the journal before it is cleared', async () => {
  for (const outcome of [complete({actorId: 'bob'}), complete({workspaceId: 'another-workspace'}), complete({actorId: undefined}), complete({workspaceId: undefined})]) {
    const h = harness();
    h.setHandler(async url => url.includes('/commands') ? {ok: true} : outcome);
    await assert.rejects(h.api.command(command));
    assert.equal(JSON.parse(h.map.get(h.key('alice'))).requestId, requestId);
    assert.equal(h.readOnly(), true);
  }
});
