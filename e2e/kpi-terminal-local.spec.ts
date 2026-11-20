import {test, expect, type Page} from '@playwright/test';
import {httpHarness} from '../tests/http-harness.ts';
import {expectUnconfirmedKpiOutcome} from './support/classic-kpi-recovery';

type Harness = Awaited<ReturnType<typeof httpHarness>>;
let h: Harness;

test.beforeEach(async ({context}) => {
  h = await httpHarness();
  const origin = h.cfg.origin;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    // The in-memory API harness has no Next static-file handler.
    if (url.pathname === '/design-tokens.css') return route.fulfill({status: 200, contentType: 'text/css', body: ''});
    if (url.pathname === '/favicon.ico') return route.fulfill({status: 204, body: ''});
    return route.continue();
  });
});

test.afterEach(async () => { await h.close(); });

async function openClassicKpi(page: Page) {
  const config = await (await page.request.get(h.cfg.origin + '/api/auth/config')).json();
  const login = await page.request.post(h.cfg.origin + '/api/auth/demo', {
    headers: {Origin: h.cfg.origin, 'X-Login-Nonce': config.nonce}, data: {memberId: 'pm'}
  });
  expect(login.status()).toBe(200);
  await page.goto(h.cfg.origin + '/api/kpi-app/index.html');
  await expect(page.locator('#authenticatedApp')).toBeVisible();
}

async function login(page: Page) {
  await openClassicKpi(page);
  await expect(page.locator('#addKpiBtn')).toBeEnabled();
}

test('Add KPI waits for team data through permission and recovery updates', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  let release!: () => void;
  let seen!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { seen = resolve; });
  await page.route('**/api/kpi/teams', async route => {
    seen();
    await hold;
    await route.continue();
  });

  const add = page.locator('#addKpiBtn');
  const form = page.locator('#kpiForm');
  try {
    await openClassicKpi(page);
    await requested;
    await expect(add).toBeDisabled();
    // Re-evaluate recovery controls as the browser does after a storage clear in another tab.
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {key:null})));
    await expect(add).toBeDisabled();
    await expect(form).toBeHidden();
  } finally {
    release();
    await page.unrouteAll({behavior:'wait'});
  }
  await expect(add).toBeEnabled();
  await add.click();
  await expect(form).toBeVisible();
});

async function execute(page: Page, command: unknown) {
  const session = await (await page.request.get(h.cfg.origin + '/api/kpi/session')).json();
  const response = await page.request.post(h.cfg.origin + '/api/kpi/commands', {
    headers: {Origin: h.cfg.origin, 'X-CSRF-Token': session.csrf},
    data: {requestId: crypto.randomUUID(), command}
  });
  expect(response.status()).toBe(200);
  return response.json();
}

const row = {id: 7002, name: 'Synthetic conflict fixture', owner: 'PM', team: 'MASTER&ORDER ALLOCATION', team_id: 'MASTER_ORDER_ALLOCATION', workstream_id: null, target: 100, actual: 100, unit: '%', start_date: '2026-01-01', end_date: '2026-12-31', rating_grade: 3, sort_order: 0, smart: {}, rating_criteria: {}};

async function startConflict(page: Page) {
  const [saved] = await execute(page, {type: 'save', rows: [row], expected: {7002: null}});
  await page.reload();
  await expect(page.locator('#kpiTableBody')).toContainText(row.name);
  await page.getByRole('button', {name: `More actions for ${row.name}`, exact: true}).click();
  await page.getByRole('menuitem', {name: 'Edit', exact: true}).click();
  const form = page.locator('#kpiForm');
  await form.getByLabel('Actual *', {exact: true}).fill('110');
  await form.locator('#kpiRatingJustification').fill('Synthetic preserved draft');
  await execute(page, {type: 'save', rows: [{...row, actual: 90}], expected: {7002: saved.revision}});
  return form;
}

test('a conflict compares the authorized current row while retaining the edit draft', async ({page}) => {
  await login(page);
  const form = await startConflict(page);
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expect(page.getByRole('dialog', {name: 'Compare changes — your draft is preserved'})).toBeVisible();
  await expect(form.getByLabel('Actual *', {exact: true})).toHaveValue('110');
  await page.getByRole('button', {name: 'I reviewed these changes — keep my draft', exact: true}).click();
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expect(page.locator('#kpiModal')).not.toHaveClass(/active/);
  const rows = await (await page.request.get(h.cfg.origin + '/api/kpi/records')).json();
  expect(rows.find((item: {id: number}) => item.id === 7002).actual).toBe(110);
});

for (const dismissal of ['Close', 'Escape'] as const) test(`${dismissal} on conflict comparison cannot overwrite a newer version without review`, async ({page}) => {
  await login(page);
  const form = await startConflict(page);
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  const comparison = page.getByRole('dialog', {name: 'Compare changes — your draft is preserved'});
  await expect(comparison).toBeVisible();
  if (dismissal === 'Close') await comparison.getByRole('button', {name: 'Close', exact: true}).click();
  else await page.keyboard.press('Escape');
  await expect(comparison).not.toBeVisible();
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expect(comparison).toBeVisible();
  const rows = await (await page.request.get(h.cfg.origin + '/api/kpi/records')).json();
  expect(rows.find((item: {id: number}) => item.id === 7002).actual).toBe(90);
  await expect(form.getByLabel('Actual *', {exact: true})).toHaveValue('110');
});

test('a lost create response and unavailable outcome survive reload without duplicate creation', async ({page}) => {
  await login(page);
  let saves = 0, blockOutcome = true;
  await page.route('**/api/kpi/commands', async route => {
    if (route.request().postDataJSON().command.type !== 'save') return route.continue();
    saves++;
    if (saves !== 1) return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.route('**/api/kpi/outcome?*', route => blockOutcome ? route.abort('failed') : route.continue());
  await page.locator('#addKpiBtn').click();
  const form = page.locator('#kpiForm');
  await form.getByLabel('KPI Name *', {exact: true}).fill('Synthetic lost create');
  await form.getByLabel('Owner *', {exact: true}).fill('PM');
  await form.getByLabel('Team *', {exact: true}).selectOption({label: 'MASTER&ORDER ALLOCATION'});
  await form.getByLabel('Target *', {exact: true}).fill('100');
  await form.getByLabel('Actual *', {exact: true}).fill('100');
  await form.getByLabel('Unit *', {exact: true}).fill('%');
  await form.getByLabel('Start Date *', {exact: true}).fill('2026-01-01');
  await form.getByLabel('End Date *', {exact: true}).fill('2026-12-31');
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expectUnconfirmedKpiOutcome(page);
  await expect(form.getByRole('button', {name: 'Save KPI', exact: true})).toBeDisabled();
  await page.reload();
  await expectUnconfirmedKpiOutcome(page);
  blockOutcome = false;
  await page.getByRole('button', {name: 'Check outcome', exact: true}).click();
  await expect(page.locator('#addKpiBtn')).toBeEnabled();
  expect(saves).toBe(1);
  const rows = await (await page.request.get(h.cfg.origin + '/api/kpi/records')).json();
  expect(rows.filter((item: {name: string}) => item.name === 'Synthetic lost create')).toHaveLength(1);
});

test('a lost conflict response survives reload and restores the reviewed draft', async ({page}) => {
  await login(page);
  const form = await startConflict(page);
  let saves = 0, blockOutcome = true;
  await page.route('**/api/kpi/commands', async route => {
    if (route.request().postDataJSON().command.type !== 'save') return route.continue();
    saves++;
    if (saves !== 1) return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await page.route('**/api/kpi/outcome?*', route => blockOutcome ? route.abort('failed') : route.continue());
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expectUnconfirmedKpiOutcome(page);
  await expect(form.getByRole('button', {name: 'Save KPI', exact: true})).toBeDisabled();
  await page.reload();
  await expectUnconfirmedKpiOutcome(page);
  blockOutcome = false;
  await page.getByRole('button', {name: 'Check outcome', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Compare changes — your draft is preserved'});
  await expect(dialog).toBeVisible();
  expect(saves).toBe(1);
  await expect(dialog).toContainText('110');
  await expect(dialog).toContainText('90');
  await dialog.getByRole('button', {name: 'Close', exact: true}).click();
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expect(dialog).toBeVisible();
  const unchanged = await (await page.request.get(h.cfg.origin + '/api/kpi/records')).json();
  expect(unchanged.find((item: {id: number}) => item.id === 7002).actual).toBe(90);
  await page.getByRole('button', {name: 'I reviewed these changes — keep my draft', exact: true}).click();
  await expect(page.locator('#kpiModal')).toHaveClass(/active/);
  await expect(form.getByLabel('Actual *', {exact: true})).toHaveValue('110');
  await expect(form.locator('#kpiRatingJustification')).toHaveValue('Synthetic preserved draft');
  await form.getByRole('button', {name: 'Save KPI', exact: true}).click();
  await expect(page.locator('#kpiModal')).not.toHaveClass(/active/);
  const rows = await (await page.request.get(h.cfg.origin + '/api/kpi/records')).json();
  expect(rows.find((item: {id: number}) => item.id === 7002).actual).toBe(110);
});

test('a refreshed demotion removes previously visible rows before the new scoped load finishes', async ({page}) => {
  await login(page);
  const protectedRow = {...row, id: 7011, name: 'Synthetic hidden after demotion', team: 'DATA&REPORT', team_id: 'DATA_REPORT'};
  await execute(page, {type: 'save', rows: [protectedRow], expected: {7011: null}});
  await page.reload();
  await expect(page.locator('#kpiTableBody')).toContainText(protectedRow.name);
  await page.evaluate(() => localStorage.setItem('kpiTrackingData', 'synthetic legacy work'));
  const time = '2026-09-12T03:00:00.000Z';
  await h.repo.transact(current => {
    const next = structuredClone(current);
    next.access = {workspaceRoles: [{id: 'wr_pm_user', memberId: 'pm', role: 'USER', version: 1, createdAt: time, updatedAt: time}], teamMemberships: [], projectTeams: [], cutover: {mode: 'ENFORCED', version: 1, updatedAt: time, updatedBy: 'pm'}};
    return {state: next, result: null};
  });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/kpi/records?*', async route => { await blocked; await route.continue(); });
  try {
    await page.evaluate(async () => {
      await (window as unknown as {SmartKpiAuth: {refresh: () => Promise<unknown>}}).SmartKpiAuth.refresh();
    });
    await expect(page.locator('#kpiTableBody')).not.toContainText(protectedRow.name);
    await expect(page.locator('#addKpiBtn')).toBeDisabled();
    expect(await page.evaluate(() => localStorage.getItem('kpiTrackingData'))).toBe('synthetic legacy work');
  } finally { release(); }
});

test('a refreshed team-membership change clears stale rows even when write capabilities stay unchanged', async ({page}) => {
  await login(page);
  const protectedRow = {...row, id: 7012, name: 'Synthetic removed team visibility', team: 'DATA&REPORT', team_id: 'DATA_REPORT'};
  await execute(page, {type: 'save', rows: [protectedRow], expected: {7012: null}});
  const time = '2026-09-12T03:00:00.000Z';
  await h.repo.transact(current => {
    const next = structuredClone(current);
    next.access = {workspaceRoles: [{id: 'wr_pm_user', memberId: 'pm', role: 'USER', version: 1, createdAt: time, updatedAt: time}],
      teamMemberships: [{id: 'tm_pm', memberId: 'pm', teamId: 'DATA_REPORT', role: 'TEAM_MEMBER', active: true, version: 1, createdAt: time, updatedAt: time, source: 'MANUAL'}],
      projectTeams: [], cutover: {mode: 'ENFORCED', version: 1, updatedAt: time, updatedBy: 'pm'}};
    return {state: next, result: null};
  });
  await page.evaluate(async () => { await (window as unknown as {SmartKpiAuth: {refresh: () => Promise<unknown>}}).SmartKpiAuth.refresh(); });
  await expect(page.locator('#kpiTableBody')).toContainText(protectedRow.name);
  await h.repo.transact(current => {
    const next = structuredClone(current);
    next.access!.teamMemberships = [];
    return {state: next, result: null};
  });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/kpi/records?*', async route => { await blocked; await route.continue(); });
  try {
    await page.evaluate(async () => { await (window as unknown as {SmartKpiAuth: {refresh: () => Promise<unknown>}}).SmartKpiAuth.refresh(); });
    await expect(page.locator('#kpiTableBody')).not.toContainText(protectedRow.name);
  } finally { release(); }
});
