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

test('KPI CSV protects leading controls and full-width formula-like values', () => {
  const sandbox = evaluateFunctions(script, ['csvEscape']);
  for (const value of ['\tplain', ' \rplain', '\nplain', '＝1+1', '＋1+1', '－1+1', '＠SUM(1,1)']) {
    assert.equal(sandbox.csvEscape(value), `"\t${value.replace(/"/g, '""')}"`);
  }
  assert.equal(sandbox.csvEscape('-5'), '"\t-5"');
  assert.equal(sandbox.csvEscape(-5), '"-5"');
  assert.equal(sandbox.csvEscape(-Infinity), '"\t-Infinity"');
  assert.equal(sandbox.csvEscape('safe,"=1+1"'), '"safe,""=1+1"""');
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
