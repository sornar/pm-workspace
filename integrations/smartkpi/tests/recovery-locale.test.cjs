const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash, webcrypto} = require('node:crypto');

const controller = fs.readFileSync(require.resolve('../pm-operations.js'), 'utf8');
const bridge = fs.readFileSync(require.resolve('../pm-bridge.js'), 'utf8');
const requestId = 'locale-request-0001', command = {type: 'delete', ids: [1]};
const commandHash = createHash('sha256').update('{"ids":[1],"type":"delete"}').digest('hex');

function harness({bridgeFirst = false, recovery = true} = {}) {
  const map = new Map(), calls = [], handlers = {};
  let actor, authListener, generation = 0, request = async () => { throw Error('unexpected request'); }, storageError;
  const element = tag => ({tag, dataset: {}, textContent: '', children: [], handlers: {}, hidden: false,
    classList: {toggle() {}, add() {}, contains() { return false; }}, style: {setProperty() {}},
    append(...children) { this.children.push(...children); }, prepend(...children) { this.children.unshift(...children); },
    replaceChildren(...children) { this.children = children; }, setAttribute() {},
    addEventListener(name, handler) { this.handlers[name] = handler; },
    querySelectorAll(selector) { return selector === '[data-kpi-recovery-i18n]' ? this.children.filter(child => child.dataset.kpiRecoveryI18n) : []; },
    getBoundingClientRect() { return {bottom: 100}; }, remove() {}, close() {}, showModal() {},
    click() { return this.handlers.click?.(); }});
  const body = element('body'), status = element('div'), container = element('main'), gate = element('div'), root = element('html');
  const document = {body, documentElement: root, createElement: element,
    getElementById(id) { return id === 'kpiRecoveryStatus' ? status : id === 'authGate' ? gate : null; },
    querySelector(selector) { return selector === '.container' ? container : null; }, querySelectorAll() { return []; }, addEventListener() {}};
  const key = 'pm:kpi:pending:https://pm.test:fixture:alice';
  if (recovery) map.set(key, JSON.stringify({requestId, command}));
  const sandbox = {document, location: {origin: 'https://pm.test'}, parent: {postMessage() {}},
    navigator: {onLine: true, locks: {request: async (_key, fn) => fn()}},
    localStorage: {getItem: key => map.get(key) ?? null, setItem: (key, value) => { if (storageError) throw Error(storageError); map.set(key, value); }, removeItem: key => map.delete(key)},
    SmartKpiAuth: {onChange(fn) { authListener = fn; }, getContext() { return actor; }, getGeneration() { return generation; },
      request(url, options) { calls.push({url, options}); return request(url, options); }},
    crypto: {randomUUID: () => requestId, subtle: webcrypto.subtle}, TextEncoder, structuredClone, Blob, URL, setTimeout, console,
    ResizeObserver: class { observe() {} }, requestAnimationFrame() {}, scrollY: 0,
    loadKpiData: async () => {}, refreshUi() {}, closeModal() {}, closeDeleteModal() {},
    addEventListener(name, fn) { (handlers[name] ??= []).push(fn); }};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const setActor = (overrides = {}) => {
    actor = {id: 'alice', workspaceId: 'fixture', canCreateKpis: true, canReadKpiRecovery: true, canManageKpiRecovery: true, ...overrides};
    generation++; authListener({context: actor, generation});
  };
  if (bridgeFirst) { vm.runInContext(bridge, sandbox); sandbox.PmKpiLocale.apply('th'); }
  vm.runInContext(controller, sandbox); setActor();
  if (!bridgeFirst) vm.runInContext(bridge, sandbox);
  return {sandbox, map, calls, status, key, setActor, setRequest(fn) { request = fn; }, failStorage(message) { storageError = message; }};
}

test('both script orders translate existing recovery nodes without changing the journal', () => {
  for (const bridgeFirst of [false, true]) {
    const h = harness({bridgeFirst}), initial = JSON.stringify([...h.map]);
    h.sandbox.PmKpiLocale.apply('en');
    const [message, button] = h.status.children;
    assert.match(message.textContent, /outcome is not confirmed/);
    assert.equal(button.textContent, 'Check outcome');
    h.sandbox.PmKpiLocale.apply('th');
    assert.strictEqual(h.status.children[0], message); assert.strictEqual(h.status.children[1], button);
    assert.match(message.textContent, /ยังยืนยันผลคำขอไม่ได้/); assert.equal(button.textContent, 'ตรวจสอบผล');
    h.sandbox.PmKpiLocale.apply('en');
    assert.equal(button.textContent, 'Check outcome'); assert.equal(JSON.stringify([...h.map]), initial);
    assert.equal(h.calls.length, 0);
  }
});

test('locale changes during a pending read do not trigger a second request or clear the journal', async () => {
  const h = harness(); let entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const result = new Promise(resolve => { release = resolve; });
  h.setRequest(async url => { assert.match(url, /outcome/); entered(); return result; });
  const work = h.sandbox.SmartKpiOperations.recover(); await reached;
  const snapshot = JSON.stringify([...h.map]);
  h.sandbox.PmKpiLocale.apply('th');
  assert.match(h.status.children[0].textContent, /กำลังบันทึกหรือตรวจสอบผล/);
  assert.equal(h.status.children.length, 1); assert.equal(h.calls.length, 1);
  assert.equal(JSON.stringify([...h.map]), snapshot);
  release({status: 'unfinished', actorId: 'alice', workspaceId: 'fixture', requestId}); await work;
  assert.match(h.status.children[0].textContent, /ยังยืนยันผลคำขอไม่ได้/);
  assert.equal(h.status.children[1].textContent, 'ตรวจสอบผล');
  assert.equal(h.calls.length, 1); assert.equal(JSON.stringify([...h.map]), snapshot);
});

test('a bound rejection translates after settlement while a dynamic error remains unchanged', async () => {
  const h = harness();
  h.setRequest(async () => ({status: 'rejected', actorId: 'alice', workspaceId: 'fixture', requestId, commandHash, error: {code: 'VALIDATION', status: 400}}));
  await h.sandbox.SmartKpiOperations.recover();
  assert.match(h.status.children[0].textContent, /request was rejected/i); assert.equal(h.map.has(h.key), false);
  h.sandbox.PmKpiLocale.apply('th'); assert.match(h.status.children[0].textContent, /คำขอ KPI ถูกปฏิเสธ/);

  const dynamic = harness(), message = 'The KPI request was rejected. Review the data and try again.';
  dynamic.failStorage(message);
  await dynamic.status.children[1].click();
  assert.equal(dynamic.status.children[0].textContent, message);
  dynamic.sandbox.PmKpiLocale.apply('th');
  assert.equal(dynamic.status.children[0].textContent, message);
  assert.equal(dynamic.map.has(dynamic.key), true); assert.equal(dynamic.calls.length, 0);
});

test('revoked recovery access stays read-only and exposes no check button', () => {
  const h = harness(), before = JSON.stringify([...h.map]);
  h.setActor({canReadKpiRecovery: false, canCreateKpis: false});
  h.sandbox.PmKpiLocale.apply('th');
  assert.match(h.status.children[0].textContent, /ยืนยันสิทธิ์ในการตรวจสอบผล/);
  assert.equal(h.status.children.length, 1); assert.equal(JSON.stringify([...h.map]), before); assert.equal(h.calls.length, 0);
});

test('compatibility, unavailable and denied-write statuses translate without changing controls', () => {
  const h = harness({recovery: false}), before = JSON.stringify([...h.map]);
  h.sandbox.navigator.locks = undefined; h.setActor(); h.sandbox.PmKpiLocale.apply('th');
  assert.match(h.status.children[0].textContent, /เบราว์เซอร์นี้ไม่รองรับ Web Locks/);
  assert.equal(h.status.children.length, 1);
  h.sandbox.navigator.locks = {request: async (_key, fn) => fn()}; h.setActor();
  h.sandbox.SmartKpiOperations.unavailable();
  assert.match(h.status.children[0].textContent, /ไม่สามารถเชื่อมต่อได้/);
  const reconnect = h.status.children[1]; assert.equal(reconnect.textContent, 'เชื่อมต่ออีกครั้ง');
  h.sandbox.PmKpiLocale.apply('en'); assert.strictEqual(h.status.children[1], reconnect); assert.equal(reconnect.textContent, 'Reconnect');
  h.setActor({canCreateKpis: false}); h.sandbox.PmKpiLocale.apply('th');
  assert.match(h.status.children[0].textContent, /บัญชีของคุณไม่มีสิทธิ์แก้ไข KPI/);
  assert.equal(h.calls.length, 0); assert.equal(JSON.stringify([...h.map]), before);
});
