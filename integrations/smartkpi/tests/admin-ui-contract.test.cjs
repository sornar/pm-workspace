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
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`unterminated ${name}`);
}

test('standalone admin client is not loaded by PM Workspace', () => {
 const html=read('index.html');assert.doesNotMatch(html,/src="admin-client.js"/);assert.match(html,/src="pm-auth.js"/);
});

test('admin dialog is semantic, labelled, lazy, and contains no synthetic email', () => {
  const html = read('index.html');
  assert.match(html, /<dialog[^>]+id="adminDialog"[^>]+aria-labelledby="adminDialogTitle"/);
  assert.match(html, /id="adminUsersBody"/);
  assert.match(html, /<th[^>]+scope="col"[^>]*>Username</);
  assert.match(html, /id="adminAddUserForm"/);
  assert.match(html, /id="adminNewPassword"[^>]+type="password"/);
  assert.match(html, /id="adminTeamList"/);
  assert.match(html, /id="adminLiveRegion"[^>]+aria-live="polite"/);
  assert.doesNotMatch(html, /@smartkpi\.invalid/i);
});

test('dashboard enforces permission guards and clears sensitive/stale state', () => {
  const script = read('script.js');
  assert.match(script, /function applyPermissionUi/);
  assert.match(script, /SmartKpiPermissions\.canWriteTeam/);
  assert.match(script, /function assertCanWriteTeam/);
  assert.match(script, /function getAllowedActiveTeams/);
  assert.match(script, /adminNewPassword\.value = ''/);
  assert.match(script, /function clearAdminState/);
  assert.match(script, /ROOT_USERNAME\s*=\s*'arsa\.sor'/);
  assert.match(script, /isRootAccount/);
  assert.match(script, /viewer-write-control/);
  for (const operation of ['saveKpiData', 'addKpi', 'updateKpi', 'deleteKpi', 'deleteKpis']) {
    const start = script.indexOf(`function ${operation}(`);
    const next = script.indexOf('\nfunction ', start + 1);
    const body = script.slice(start, next === -1 ? script.length : next);
    assert.ok(start >= 0 && body.includes('assertCanWriteTeam'), `${operation} must enforce team write access`);
  }
  assert.match(script, /return SmartKpiOperations\.previewImport\(rows\)/);
  assert.doesNotMatch(script, /@smartkpi\.invalid/i);
});

test('admin styles are scoped, responsive, and cap dialog radius', () => {
  const css = read('style.css');
  assert.match(css, /\.admin-dialog/);
  assert.match(css, /\.admin-dialog[^}]*border-radius:\s*var\(--radius-xl\)/s);
  assert.match(css, /@media[^}]*max-width:\s*600px/s);
  assert.match(css, /\.admin-table-wrap[^}]*overflow-x:\s*auto/s);
});

test('README explains roles, team scope, and closed registration', () => {
  const readme = read('README.md');
  assert.match(readme, /username-only/i);
  assert.match(readme, /admin[^\n]+editor[^\n]+viewer/i);
  assert.match(readme, /team assignment/i);
  assert.match(readme, /no self-registration/i);
  assert.match(readme, /anonymous CRUD/i);
});

test('admin dialog lifecycle invalidates closed and cross-session requests', () => {
  const script = read('script.js');
  const clear = extractFunction(script, 'clearAdminState');
  const current = extractFunction(script, 'isAdminRequestCurrent');
  const open = extractFunction(script, 'openAdminDialog');
  const refresh = extractFunction(script, 'refreshAdminData');
  const mutate = extractFunction(script, 'runAdminMutation');

  assert.match(script, /let adminDialogEpoch = 0/);
  assert.match(script, /let activeAdminRequestToken = null/);
  assert.match(clear, /adminDialogEpoch \+= 1/);
  assert.match(clear, /activeAdminRequestToken = null/);
  assert.match(current, /requestToken\.epoch === adminDialogEpoch/);
  assert.match(current, /requestToken\.generation === SmartKpiAuth\.getGeneration\(\)/);
  assert.match(open, /if \(dialog\?\.open\) return/);
  assert.ok(open.indexOf('if (dialog?.open) return') < open.indexOf('adminDialogEpoch += 1'));
  assert.ok(refresh.indexOf('assertAdminRequestCurrent(requestToken)') < refresh.indexOf('adminUsers ='));
  assert.match(mutate, /if \(isAdminRequestCurrent\(requestToken\)\)[\s\S]*setAdminBusy\(false, requestToken\)/);
});

test('empty KPI access state distinguishes writer, viewer, and unassigned editor', () => {
  const script = read('script.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, 'getEmptyKpiAccessState'), sandbox);

  assert.equal(sandbox.getEmptyKpiAccessState({ canCreateKpis: true, authority: 'editor' }, [{ teamName: 'A' }]).canAdd, true);
  const viewer = sandbox.getEmptyKpiAccessState({ canCreateKpis: false, authority: 'viewer' }, [{ teamName: 'A' }]);
  assert.equal(viewer.canAdd, false);
  assert.match(viewer.helperCopy, /read-only/i);
  const unassigned = sandbox.getEmptyKpiAccessState({ canCreateKpis: true, authority: 'editor' }, []);
  assert.equal(unassigned.canAdd, false);
  assert.match(unassigned.helperCopy, /active team|administrator/i);
});

test('effective KPI renderer exposes no unsupported row drag affordance', () => {
  const script = read('script.js');
  const effectiveRenderer = script.slice(script.lastIndexOf('function renderKpiTable()'));
  assert.doesNotMatch(effectiveRenderer, /draggable-row|draggable=/);
});

test('README states authenticated Supabase source of truth without sample or local backup claims', () => {
  const readme = read('README.md');
  assert.match(readme, /authenticated Supabase[^\n]+source of truth/i);
  assert.match(readme, /localStorage[^\n]+not used/i);
  assert.doesNotMatch(readme, /local backup|5 pre-loaded sample/i);
});

test('reopened admin reconciliation waits for a pending mutation before refresh', async () => {
  const script = read('script.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, 'reconcilePendingAdminMutation'), sandbox);

  let resolveMutation;
  const pending = new Promise(resolve => { resolveMutation = resolve; });
  const events = [];
  const reconciliation = sandbox.reconcilePendingAdminMutation(pending, async () => {
    events.push('refresh');
  });
  await Promise.resolve();
  assert.deepEqual(events, []);
  resolveMutation();
  const result = await reconciliation;
  assert.deepEqual(events, ['refresh']);
  assert.equal(result.hadPendingMutation, true);
  assert.equal(result.mutationFailed, false);
});

test('failed pending mutation still refreshes authoritative admin state safely', async () => {
  const script = read('script.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, 'reconcilePendingAdminMutation'), sandbox);
  const events = [];
  const result = await sandbox.reconcilePendingAdminMutation(
    Promise.reject(new Error('raw backend failure')),
    async () => { events.push('refresh'); }
  );
  assert.deepEqual(events, ['refresh']);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    hadPendingMutation: true,
    mutationFailed: true
  });
});

test('pending server mutation is tracked independently and cleared by identity', () => {
  const script = read('script.js');
  const open = extractFunction(script, 'openAdminDialog');
  const mutate = extractFunction(script, 'runAdminMutation');
  assert.match(script, /let pendingAdminMutationPromise = null/);
  assert.match(open, /reconcilePendingAdminMutation\(\s*pendingAdminMutationPromise/);
  assert.match(mutate, /pendingAdminMutationPromise = serverMutationPromise/);
  assert.match(mutate, /pendingAdminMutationPromise === serverMutationPromise/);
});
