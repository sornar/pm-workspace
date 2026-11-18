import {expect, test, type Page} from '@playwright/test';

const week = '2026-11-09';
const filters = ['team', 'member', 'workstream', 'workType'];

async function openDemo(page: Page, language: 'th' | 'en') {
 await page.route('**/*', route =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
 await page.goto(`/fte?week=${week}`);
 await page.getByRole('button', {name: /Pakkad · Demo PM/}).click();
 await page.getByRole('button', {name: language === 'th' ? 'ภาษาไทย' : 'English', exact: true}).click();
 await expect(page.getByRole('table', {
  name: language === 'th' ? 'ความจุสมาชิก' : 'Member Capacity', exact: true,
 })).toBeVisible();
}

test('FTE can clear a primary filter without opening More filters on a Thai phone', async ({page}) => {
 await page.setViewportSize({width: 320, height: 844});
 await openDemo(page, 'th');
 const primary = page.locator('.fte-filter-primary');
 const team = primary.getByRole('combobox').first();
 const advanced = page.locator('.fte-advanced-filters');
 const reset = page.getByRole('button', {name: 'ล้างตัวกรอง', exact: true});

 await expect(reset).toHaveCount(0);
 await expect(advanced).not.toHaveAttribute('open', '');
 await team.selectOption({index: 1});
 await expect(reset).toBeVisible({timeout: 4_000});
 await expect(advanced).not.toHaveAttribute('open', '');
 expect(await reset.evaluate(button => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

 await reset.focus();
 await page.keyboard.press('Enter');
 await expect(team).toBeFocused();
 await expect(team).toHaveValue('');
 await expect(page.getByLabel('สัปดาห์', {exact: true})).toHaveValue(week);
 await expect(reset).toHaveCount(0);
});

test('FTE has one reset during a filtered summary error and preserves the Requests tab', async ({page}) => {
 await openDemo(page, 'en');
 const dataResponse = await page.request.get('/api/data');
 expect(dataResponse.ok()).toBeTruthy();
 const {data} = await dataResponse.json();
 const workstream = data.workstreams.find((row: {id: string; teamId: string}) => row.teamId);
 const memberId = await page.locator('.fte-filter-primary').getByRole('combobox').nth(1)
  .locator('option').nth(1).getAttribute('value');
 expect(workstream).toBeTruthy();
 expect(memberId).toBeTruthy();
 const params = new URLSearchParams({
  section: 'requests', week, team: workstream.teamId, member: memberId!, workstream: workstream.id, workType: 'BAU',
 });
 await page.route('**/api/fte/summary?*', route => {
  const query = new URL(route.request().url()).searchParams;
  return query.has('workType') ? route.fulfill({
   status: 503, json: {error: {message: 'Synthetic FTE summary unavailable'}},
  }) : route.continue();
 });
 await page.goto('/fte?' + params);
 const summaryError = page.locator('.fte-workspace').getByRole('alert').filter({
  has: page.getByRole('button', {name: 'Retry FTE summary', exact: true}),
 });
 await expect(summaryError).toBeVisible();
 const reset = page.getByRole('button', {name: 'Clear filters', exact: true});
 await expect(reset).toHaveCount(1, {timeout: 4_000});

 const clearRequest = page.waitForResponse(response => {
  const url = new URL(response.url());
  return url.pathname === '/api/fte/summary' && response.ok() && filters.every(key => !url.searchParams.has(key));
 });
 await reset.click();
 await clearRequest;
 await expect(summaryError).toHaveCount(0);
 await expect(page.getByRole('button', {name: 'Requests', exact: true})).toHaveAttribute('aria-pressed', 'true');
 const resultingParams = new URL(page.url()).searchParams;
 expect(resultingParams.get('week')).toBe(week);
 expect(filters.every(key => !resultingParams.has(key))).toBe(true);
 await expect(reset).toHaveCount(0);
});
