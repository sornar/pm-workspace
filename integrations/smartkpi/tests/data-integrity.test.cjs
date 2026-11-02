const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function extractFunction(source, name, occurrence = 'first') {
  const needle = `function ${name}(`;
  let start = occurrence === 'last' ? source.lastIndexOf(needle) : source.indexOf(needle);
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

function evaluateFunctions(source, names, sandbox = {}) {
  vm.createContext(sandbox);
  vm.runInContext(names.map(name => extractFunction(source, name)).join('\n'), sandbox);
  return sandbox;
}

const script = read('script.js');

test('CSV export neutralizes spreadsheet formulas without converting numeric negatives to text', () => {
  const sandbox = evaluateFunctions(script, ['csvEscape']);
  assert.equal(sandbox.csvEscape('=SUM(A1:A2)'), '"\t=SUM(A1:A2)"');
  assert.equal(sandbox.csvEscape('  @SUM(A1:A2)'), '"\t  @SUM(A1:A2)"');
  assert.equal(sandbox.csvEscape(-5), '"-5"');
  assert.equal(sandbox.csvEscape('normal'), '"normal"');
});

test('CSV parser rejects unterminated and structurally invalid quoted fields', () => {
  const sandbox = evaluateFunctions(script, [
    'normalizeImportHeaderKey',
    'convertRowsToObjects',
    'parseCsvToObjects'
  ]);
  assert.throws(
    () => sandbox.parseCsvToObjects('"KPI Name","Owner"\n"Broken,Alice'),
    /unterminated|malformed/i
  );
  assert.throws(
    () => sandbox.parseCsvToObjects('"KPI Name","Owner"\n"Closed"junk,"Alice"'),
    /malformed/i
  );
});

test('CSV parser preserves commas, quotes, and line breaks from an exported record', () => {
  const sandbox = evaluateFunctions(script, [
    'normalizeImportHeaderKey',
    'convertRowsToObjects',
    'parseCsvToObjects'
  ]);
  const rows = sandbox.parseCsvToObjects(
    '"KPI Name","Owner","Remark"\r\n"Revenue, Net","A ""Quoted"" Owner","Line 1\nLine 2"'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{
    'KPI Name': 'Revenue, Net',
    Owner: 'A "Quoted" Owner',
    Remark: 'Line 1\nLine 2'
  }]);
});

test('CSV import rejects duplicate normalized headers instead of silently overwriting a field', () => {
  const sandbox = evaluateFunctions(script, [
    'normalizeImportHeaderKey',
    'convertRowsToObjects',
    'parseCsvToObjects'
  ]);
  assert.throws(
    () => sandbox.parseCsvToObjects('"KPI Name","KPI-Name"\n"A","B"'),
    /duplicate.*header/i
  );
});

test('date normalization converts timestamps to the Bangkok business date', () => {
  const sandbox = {
    BUSINESS_TIMEZONE: 'Asia/Bangkok',
    BUSINESS_TIMEZONE_OFFSET: '+07:00'
  };
  evaluateFunctions(script, [
    'getBusinessDateTimeParts',
    'buildIsoDate',
    'normalizeDateValue'
  ], sandbox);
  assert.equal(sandbox.normalizeDateValue('2026-07-10T18:30:00Z'), '2026-07-11');
  assert.equal(sandbox.normalizeDateValue('11/07/2026'), '2026-07-11');
  assert.equal(sandbox.normalizeDateValue('2026-02-29'), '');
});

test('export filename date follows the Bangkok business day rather than UTC', () => {
  const sandbox = { BUSINESS_TIMEZONE: 'Asia/Bangkok' };
  evaluateFunctions(script, ['getBusinessDateTimeParts', 'getTodayFileDate'], sandbox);
  assert.equal(sandbox.getTodayFileDate(new Date('2026-07-10T18:30:00Z')), '2026-07-11');
});

test('remote KPI loading paginates deterministically beyond the PostgREST row limit', async () => {
  const calls = [];
  const pageOne = Array.from({ length: 500 }, (_, index) => ({ id: index + 1 }));
  const pageTwo = [{ id: 501 }];
  const sandbox = {
    SUPABASE_PAGE_SIZE: 500,
    assertAuthGeneration() {},
    mapSupabaseRowToKpi: row => row,
    supabaseRequest: async (search, options) => {
      calls.push({ search, options });
      return calls.length === 1 ? pageOne : pageTwo;
    }
  };
  evaluateFunctions(script, ['fetchRemoteKpis'], sandbox);
  const rows = await sandbox.fetchRemoteKpis(9);
  assert.equal(rows.length, 501);
  assert.equal(calls.length, 2);
  assert.match(calls[0].search, /order=sort_order\.asc,id\.asc/);
  assert.match(calls[0].search, /limit=500/);
  assert.match(calls[0].search, /offset=0/);
  assert.match(calls[1].search, /offset=500/);
});

test('saveKpiData persists only the declared delta and leaves unrelated rows untouched', async () => {
  const upserted = [];
  const deleted = [];
  let cached = [];
  const sandbox = {
    kpiStore: [
      { id: 1, team: 'A', sortOrder: 0 },
      { id: 2, team: 'A', sortOrder: 1 },
      { id: 3, team: 'A', sortOrder: 2 }
    ],
    SmartKpiAuth: { getGeneration: () => 7 },
    assertAuthGeneration() {},
    assertCanWriteTeam() {},
    normalizeStoredKpiRecord: value => ({ ...value }),
    deleteRemoteKpis: async ids => { deleted.push(...ids); },
    upsertRemoteKpis: async rows => {
      upserted.push(...rows.map(row => row.id));
      return rows;
    },
    setKpiCache: rows => { cached = rows; }
  };
  evaluateFunctions(script, ['saveKpiData'], sandbox);
  const next = [
    { id: 1, team: 'A', sortOrder: 0 },
    { id: 2, team: 'A', sortOrder: 1, actual: 99 }
  ];
  await sandbox.saveKpiData(next, 7, { upsertIds: [2], deleteIds: [3] });
  assert.deepEqual(upserted, [2]);
  assert.deepEqual(deleted, [3]);
  assert.deepEqual(cached.map(row => row.id), [1, 2]);
});

test('new KPI IDs are positive safe integers and avoid local collisions', () => {
  let call = 0;
  const sandbox = {
    crypto: {
      getRandomValues(array) {
        call += 1;
        if (call === 1) {
          array[0] = 0;
          array[1] = 42;
        } else {
          array[0] = 1;
          array[1] = 43;
        }
        return array;
      }
    }
  };
  evaluateFunctions(script, ['createKpiId'], sandbox);
  const id = sandbox.createKpiId([{ id: 42 }]);
  assert.equal(Number.isSafeInteger(id), true);
  assert.ok(id > 0);
  assert.notEqual(id, 42);
});

test('KPI mutation payload leaves audit timestamps server-owned', () => {
  const sandbox = {
    normalizeStoredKpiRecord: value => value
  };
  evaluateFunctions(script, ['mapKpiToSupabaseRow'], sandbox);
  const row = sandbox.mapKpiToSupabaseRow({
    id: 1,
    name: 'A', owner: 'B', team: 'C', department: '',
    target: 1, lastYearResult: null, actual: 0, unit: '%',
    startDate: '2026-01-01', endDate: '2026-12-31',
    ratingGrade: 3, ratingCriteria: {}, ratingJustification: '',
    midYearComment: '', yearEndComment: '', remark: '', smart: {},
    sortOrder: 4, createdAt: 'forged-created', updatedAt: 'forged-updated'
  });
  assert.equal(Object.hasOwn(row, 'created_at'), false);
  assert.equal(Object.hasOwn(row, 'updated_at'), false);
  assert.equal(row.sort_order, 4);
});

test('KPI UI validates finite numeric values before persistence', () => {
  const submit = extractFunction(script, 'handleFormSubmit');
  assert.match(submit, /Number\.isFinite\(kpiData\.target\)/);
  assert.match(submit, /Number\.isFinite\(kpiData\.actual\)/);
});

test('dynamic filter option values are attribute-escaped', () => {
  const team = extractFunction(script, 'populateTeamFilter');
  const owner = extractFunction(script, 'populateOwnerFilter');
  assert.match(team, /value="\$\{escapeHtml\(team\)\}"/);
  assert.match(owner, /value="\$\{escapeHtml\(owner\)\}"/);
});

test('script contains a single effective declaration for each renderer/helper', () => {
  for (const name of [
    'renderProgressOverview',
    'renderKpiTable',
    'viewKpiDetails',
    'getSmartDetails',
    'getSmartTooltip'
  ]) {
    const count = [...script.matchAll(new RegExp(`function ${name}\\(`, 'g'))].length;
    assert.equal(count, 1, `${name} should have one declaration`);
  }
});

test('protected cleanup continues when legacy storage is unavailable', () => {
  for (const storageFails of [false, true]) {
    for (const dashboardInitialized of [false, true]) {
      const calls = { abort: 0, admin: 0, storage: 0, form: 0, status: 0, pm: 0, clear: 0, populate: 0, render: 0 };
      const modal = () => ({ removed: [], attributes: {}, classList: { remove(value) { this.owner.removed.push(value); }, owner: null }, setAttribute(name, value) { this.attributes[name] = value; } });
      const modals = ['kpiModal', 'deleteModal', 'detailModal'].map(() => {
        const element = modal();
        element.classList.owner = element;
        return element;
      });
      const nodes = {
        kpiForm: { reset() { calls.form += 1; } },
        importFileInput: { value: 'draft' },
        detailContent: { textContent: 'private detail' },
        loginPassword: { value: 'private value', type: 'text' },
        loginPasswordToggle: { textContent: 'Hide', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } },
        kpiModal: modals[0],
        deleteModal: modals[1],
        detailModal: modals[2]
      };
      const sandbox = {
        abortProtectedRequests() { calls.abort += 1; },
        lastActivatedGeneration: 7,
        kpiStore: [{ id: 1 }],
        editingKpiId: 1,
        selectedKpiIds: new Set([1]),
        pendingDeleteIds: [1],
        expandedKpiRowIds: new Set([1]),
        activeKpiRowMenuId: 1,
        activeTeams: ['TEAM-A'],
        clearAdminState() { calls.admin += 1; },
        LEGACY_STORAGE_KEY: 'legacy-fixture',
        localStorage: { removeItem(key) { calls.storage += 1; assert.equal(key, 'legacy-fixture'); if (storageFails) throw new Error('storage unavailable'); } },
        document: { getElementById(id) { return nodes[id] || null; } },
        clearAppStatus() { calls.status += 1; },
        window: { PmKpiStatus: { reset() { calls.pm += 1; } } },
        dashboardInitialized,
        clearFilters() { calls.clear += 1; },
        populateAllFilters() { calls.populate += 1; },
        filterAndRender() { calls.render += 1; }
      };
      evaluateFunctions(script, ['clearProtectedState'], sandbox);
      assert.doesNotThrow(() => sandbox.clearProtectedState());
      assert.equal(sandbox.lastActivatedGeneration, -1);
      assert.equal(sandbox.kpiStore.length, 0);
      assert.equal(sandbox.editingKpiId, null);
      assert.equal(sandbox.selectedKpiIds.size, 0);
      assert.equal(sandbox.pendingDeleteIds.length, 0);
      assert.equal(sandbox.expandedKpiRowIds.size, 0);
      assert.equal(sandbox.activeKpiRowMenuId, null);
      assert.equal(sandbox.activeTeams.length, 0);
      assert.equal(nodes.importFileInput.value, '');
      assert.equal(nodes.detailContent.textContent, '');
      assert.equal(nodes.loginPassword.value, '');
      assert.equal(nodes.loginPassword.type, 'password');
      assert.equal(nodes.loginPasswordToggle.textContent, 'Show');
      assert.equal(nodes.loginPasswordToggle.attributes['aria-label'], 'Show password');
      assert.equal(nodes.loginPasswordToggle.attributes['aria-pressed'], 'false');
      for (const element of modals) {
        assert.deepEqual(element.removed, ['active']);
        assert.equal(element.attributes['aria-hidden'], 'true');
      }
      assert.deepEqual(calls, {
        abort: 1, admin: 1, storage: 1, form: 1, status: 1, pm: 1,
        clear: dashboardInitialized ? 1 : 0,
        populate: dashboardInitialized ? 1 : 0,
        render: dashboardInitialized ? 1 : 0
      });
    }
  }
});

test('KPI table sorting preserves every key, direction, ties and default', () => {
  const rows = [
    { name: 'Alpha', owner: 'Z', team: 'B', workstreamId: 'w2', target: 20, actual: 10, statusRank: 2, ratingGrade: 2, smart: { count: 2 } },
    { name: 'Beta', owner: 'A', team: 'A', workstreamId: 'w1', target: 10, actual: 2, statusRank: 1, ratingGrade: 4, smart: { count: 1 } },
    { name: 'Gamma', owner: 'A', team: 'B', workstreamId: 'w1', target: 10, actual: 8, statusRank: 3, ratingGrade: 1, smart: { count: 3 } }
  ];
  const expected = {
    name: ['Alpha', 'Beta', 'Gamma'],
    unknown: ['Alpha', 'Beta', 'Gamma'],
    owner: ['Beta', 'Gamma', 'Alpha'],
    team: ['Beta', 'Alpha', 'Gamma'],
    workstream: ['Beta', 'Gamma', 'Alpha'],
    target: ['Beta', 'Gamma', 'Alpha'],
    actual: ['Beta', 'Gamma', 'Alpha'],
    progress: ['Beta', 'Alpha', 'Gamma'],
    status: ['Beta', 'Alpha', 'Gamma'],
    rating: ['Gamma', 'Alpha', 'Beta'],
    smart: ['Beta', 'Alpha', 'Gamma']
  };
  const sandbox = {
    getFilteredKpis: () => rows,
    getWorkstreamName: id => ({ w1: 'Ops', w2: 'Plan' })[id],
    calculateProgress: (actual, target) => actual / target,
    getProgressStatusPriority: row => row.statusRank,
    getSmartCompletionCount: smart => smart.count,
    kpiTableSort: { key: 'name', direction: 'asc' },
    Intl
  };
  evaluateFunctions(script, ['getSortedTableKpis'], sandbox);
  for (const [key, ascending] of Object.entries(expected)) {
    for (const direction of ['asc', 'desc']) {
      sandbox.kpiTableSort = { key, direction };
      const actual = Array.from(sandbox.getSortedTableKpis(), row => row.name);
      assert.deepEqual(actual, direction === 'asc' ? ascending : [...ascending].reverse(), key + ' ' + direction);
      assert.deepEqual(rows.map(row => row.name), ['Alpha', 'Beta', 'Gamma']);
    }
  }
});

function makeStatusFixture(kind = 'legacy') {
  class TextNode {
    constructor(value) { this.nodeType = 3; this.textContent = value; this.parentNode = null; }
  }
  class Element {
    constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.id = ''; this.className = ''; this.hidden = false; this.childNodes = []; this.parentNode = null; this.attributes = {}; this.dataset = {}; this.listeners = {}; }
    append(...nodes) { for (const node of nodes) { if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter(child => child !== node); node.parentNode = this; this.childNodes.push(node); } }
    prepend(node) { if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter(child => child !== node); node.parentNode = this; this.childNodes.unshift(node); }
    querySelector(selector) { const id = selector.startsWith('#') ? selector.slice(1) : ''; const visit = node => node.id === id ? node : (node.childNodes || []).map(visit).find(Boolean); return this.childNodes.map(visit).find(Boolean) || null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
    click() { for (const callback of this.listeners.click || []) callback(); }
    get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
    set textContent(value) { this.childNodes = []; this.append(new TextNode(String(value))); }
  }
  const status = kind === 'missing' ? null : new Element('div');
  if (status) { status.id = 'appStatus'; status.hidden = true; status.setAttribute('role', 'status'); }
  const unrelated = new Element('span'); unrelated.id = 'unrelated'; unrelated.textContent = 'keep';
  if (status) { status.append(new TextNode('legacy text')); status.append(unrelated); }
  if (status && (kind === 'current' || kind === 'message-only')) { const message = new Element('span'); message.id = 'appStatusMessage'; status.append(message); }
  if (status && (kind === 'current' || kind === 'button-only')) { const button = new Element('button'); button.id = 'appStatusDismiss'; button.hidden = true; status.append(button); }
  const document = {
    getElementById(id) { if (id === 'appStatus') return status; return status?.querySelector('#' + id) || null; },
    createElement(tag) { return new Element(tag); }
  };
  const sandbox = {
    document, appStatusDismissBound: new WeakSet(), pendingAppErrors: [], kpiText: text => text,
    window: { clearTimeout() {}, setTimeout() { return 1; }, PmKpiStatus: { showError() { return false; } } },
    syncModalStatus() {}
  };
  evaluateFunctions(script, ['ensureAppStatusNodes', 'clearAppStatus', 'dismissAppStatus', 'showAppStatus'], sandbox);
  return { sandbox, status, unrelated };
}

test('SKEW-01 upgrades legacy status once without destroying unrelated content', () => {
  const {sandbox,status,unrelated} = makeStatusFixture('legacy');
  const first = sandbox.ensureAppStatusNodes(), second = sandbox.ensureAppStatusNodes();
  assert.equal(first.status,status);assert.equal(first.message,second.message);assert.equal(first.dismiss,second.dismiss);
  assert.equal(first.message.id,'appStatusMessage');assert.equal(first.dismiss.id,'appStatusDismiss');
  assert.equal(first.dismiss.listeners.click.length,1);assert.equal(status.querySelector('#unrelated'),unrelated);
  assert.match(status.textContent,/legacy text/);assert.match(status.textContent,/keep/);assert.equal(status.getAttribute('role'),'status');
});

test('SKEW-01 preserves current or partial markup and binds dismiss only once', () => {
  for (const kind of ['current','message-only','button-only']) {
    const {sandbox,status,unrelated}=makeStatusFixture(kind);
    const oldMessage=status.querySelector('#appStatusMessage'),oldButton=status.querySelector('#appStatusDismiss');
    const one=sandbox.ensureAppStatusNodes(),two=sandbox.ensureAppStatusNodes();
    if(oldMessage)assert.equal(one.message,oldMessage);if(oldButton)assert.equal(one.dismiss,oldButton);
    assert.equal(one.message,two.message);assert.equal(one.dismiss,two.dismiss);
    assert.equal(one.dismiss.listeners.click.length,1);assert.equal(status.querySelector('#unrelated'),unrelated);
  }
});

test('SKEW-01 handles early clear and missing status container without throwing', () => {
  const legacy=makeStatusFixture('legacy');assert.doesNotThrow(()=>legacy.sandbox.clearAppStatus());
  assert.equal(legacy.status.hidden,true);assert.equal(legacy.status.querySelector('#appStatusMessage').textContent,'');
  assert.equal(legacy.status.querySelector('#appStatusDismiss').listeners.click.length,1);
  const missing=makeStatusFixture('missing');assert.equal(missing.sandbox.ensureAppStatusNodes(),null);
  assert.doesNotThrow(()=>missing.sandbox.clearAppStatus());assert.doesNotThrow(()=>missing.sandbox.showAppStatus('message','error'));
  assert.doesNotThrow(()=>missing.sandbox.dismissAppStatus());
});

test('SKEW-01 preserves local persistent error queue and one-at-a-time dismissal', () => {
  const {sandbox,status}=makeStatusFixture('legacy');
  sandbox.showAppStatus('first','error');sandbox.showAppStatus('second','error');
  const message=status.querySelector('#appStatusMessage'),button=status.querySelector('#appStatusDismiss');
  assert.equal(status.hidden,false);assert.equal(button.hidden,false);assert.equal(message.textContent,'first');
  button.click();assert.equal(message.textContent,'second');assert.equal(status.hidden,false);
  button.click();assert.equal(status.hidden,true);assert.equal(button.hidden,true);assert.equal(button.listeners.click.length,1);
});
