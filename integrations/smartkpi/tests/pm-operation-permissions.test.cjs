const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');

function harness() {
  let authListener, context, generation = 0, request = async () => [];
  const stored = new Map(), events = {};
  const element = tag => {
    const node = {tag, dataset: {}, children: [], textContent: '', disabled: false, parent: null, handlers: {},
      classList: {contains: () => false, toggle: () => {}, add: () => {}},
      append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } },
      prepend(child) { child.parent = this; this.children.unshift(child); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      addEventListener(name, fn) { this.handlers[name] = fn; },
      setAttribute() {}, showModal() {}, close() {},
      remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; },
      click() { if (!this.disabled) return this.handlers.click?.(); }};
    return node;
  };
  const body = element('body'), status = element('div'), open = element('button');
  status.id = 'kpiRecoveryStatus'; open.id = 'kpiRecoveryBtn'; body.append(status, open);
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  const document = {body, createElement: element, createTextNode: text => Object.assign(element('#text'), {textContent: text}),
    getElementById: id => descendants(body).find(node => node.id === id) ?? null,
    querySelector: () => body,
    querySelectorAll: selector => selector.includes('data-kpi-write-action') ? descendants(body).filter(node => Object.hasOwn(node.dataset, 'kpiWriteAction')) : [],
    addEventListener(name, fn) { events[name] = fn; }};
  const auth = {onChange: fn => { authListener = fn; }, getContext: () => context, getGeneration: () => generation,
    request: (...args) => request(...args)};
  const sandbox = {document, SmartKpiAuth: auth, location: {origin: 'http://local'},
    localStorage: {getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k)},
    navigator: {onLine: true, locks: {request: (_key, fn) => fn()}}, window: {addEventListener() {}},
    crypto: {randomUUID: () => 'synthetic-request-01', subtle: webcrypto.subtle}, TextEncoder,
    loadKpiData: async () => {}, refreshUi() {}, structuredClone, Blob, URL, setTimeout, console};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pm-operations.js'), 'utf8'), sandbox);
  events.DOMContentLoaded();
  const setActor = (id, flags = {}) => {
    context = id ? {id, workspaceId: 'fixture', canCreateKpis: true, canReadKpiRecovery: true, canManageKpiRecovery: true, ...flags} : null;
    generation++; authListener({context, generation});
  };
  setActor('alice');
  return {api: sandbox.SmartKpiOperations, setActor, setRequest: fn => { request = fn; },
    open: () => open.click(), dialog: () => document.getElementById('pmOperationDialog'),
    find: text => descendants(body).find(node => node.tag === 'button' && node.textContent === text)};
}

const imports = [{id: 'synthetic-import-01', createdAt: '2026-01-01', rows: [{line: 2, status: 'ready', before: {name: 'private synthetic record'}}]}];
const archives = [{id: 1, row: {name: 'private synthetic archive'}, expiresAt: '2026-12-01'}];

test('open recovery data disappears immediately when permissions or account change', async () => {
  for (const next of [h => h.setActor('alice', {canCreateKpis: false, canReadKpiRecovery: false, canManageKpiRecovery: false}), h => h.setActor('bob'), h => h.setActor(null)]) {
    const h = harness(); h.setRequest(async url => url.endsWith('/imports') ? imports : archives);
    await h.open(); assert.ok(h.dialog());
    next(h);
    assert.equal(h.dialog(), null);
  }
});

test('an open import preview is removed when its owner changes', async () => {
  const h = harness(); h.setRequest(async url => url.endsWith('/imports') ? imports : archives);
  await h.open(); h.find('Preview / resume').click();
  assert.ok(h.find('Import valid rows'));
  h.setActor('bob');
  assert.equal(h.dialog(), null);
});

test('recovery write buttons are disabled while an outcome is being checked', async () => {
  const h = harness(); let entered;
  const reached = new Promise(resolve => { entered = resolve; });
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  h.setRequest(async url => {
    if (url.endsWith('/imports')) return imports;
    if (url.endsWith('/archives')) return archives;
    if (url.endsWith('/commands')) { entered(); await blocked; throw Error('synthetic network outage'); }
    throw Error('synthetic outcome unavailable');
  });
  await h.open(); h.find('Preview / resume').click();
  const write = h.find('Import valid rows'); assert.equal(write.disabled, false);
  const work = h.api.command({type: 'delete', ids: [1]});
  try { await reached; assert.equal(write.disabled, true); }
  finally { release(); await assert.rejects(work); }
  assert.equal(write.disabled, true);
});

test('an import response arriving after an account switch cannot reopen the old preview', async () => {
  const h = harness(); let entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  h.setRequest(async url => {
    if (url.endsWith('/imports')) return structuredClone(imports);
    if (url.endsWith('/archives')) return archives;
    if (url.endsWith('/commands')) { entered(); await blocked; return {ok: true}; }
    throw Error('synthetic outcome unavailable');
  });
  await h.open(); h.find('Preview / resume').click();
  const work = h.find('Import valid rows').click();
  await reached; h.setActor('bob'); release(); await work;
  assert.equal(h.dialog(), null);
});
