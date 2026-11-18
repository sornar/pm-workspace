import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, realpath} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {chromium, expect as baseExpect} from '@playwright/test';

const expect = baseExpect.configure({timeout: 10000});
const requestId = 'synthetic-request-0001';
const commandHash = createHash('sha256').update('{"ids":[1],"type":"delete"}').digest('hex');

test('Classic KPI recovery status follows locale without changing a pending request', {timeout: 120000}, async t => {
  const executablePath = process.env.PM_TEST_CHROMIUM_EXECUTABLE;
  if (!executablePath) throw Error('An explicit browser executable is required');
  const controller = await readFile(new URL('../integrations/smartkpi/pm-operations.js', import.meta.url), 'utf8');
  const bridge = await readFile(new URL('../integrations/smartkpi/pm-bridge.js', import.meta.url), 'utf8');
  const html = (bridgeFirst: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic KPI recovery locale</title><link rel="icon" href="data:,"><style>body{font:16px system-ui;margin:0;background:#f4f7f8;color:#123}main{max-width:720px;margin:1.5rem auto;padding:1rem}#kpiRecoveryStatus{padding:1rem;border:1px solid #9aa;background:white;line-height:1.5}button{padding:.5rem;margin:.3rem}input{max-width:100%}</style></head><body><div id="authGate" hidden></div><main class="container"><h1>Synthetic KPI recovery</h1><p>Isolated test fixture</p><div id="kpiRecoveryStatus" role="status" hidden></div><form id="kpiForm"><label>Example KPI <input value="Synthetic draft"></label><button type="submit">Save KPI</button></form></main><script>
    window.fixtureMode='hold';window.fixtureCalls=[];window.fixtureClosed=0;
    const fixtureEntry={requestId:${JSON.stringify(requestId)},command:{type:'delete',ids:[1]}};
    window.fixtureKey='pm:kpi:pending:'+location.origin+':fixture:alice';
    localStorage.setItem(window.fixtureKey,JSON.stringify(fixtureEntry));
    const fixtureContext={id:'alice',workspaceId:'fixture',canCreateKpis:true,canReadKpiRecovery:true,canManageKpiRecovery:true};
    const unfinished=()=>({status:'unfinished',requestId:fixtureEntry.requestId,actorId:'alice',workspaceId:'fixture'});
    window.SmartKpiAuth={onChange(fn){window.fixtureNotify=()=>fn({context:fixtureContext,generation:1});},getContext(){return fixtureContext;},getGeneration(){return 1;},
      async request(url,options){window.fixtureCalls.push({url,method:options?.method??'GET'});if(!url.startsWith('/api/kpi/outcome'))throw Error('Unexpected synthetic command dispatch');
        if(window.fixtureMode==='hold')return new Promise(resolve=>{window.fixtureRelease=()=>resolve(unfinished());});
        if(window.fixtureMode==='unfinished')return unfinished();
        return {status:'completed',requestId:fixtureEntry.requestId,actorId:'alice',workspaceId:'fixture',commandHash:${JSON.stringify(commandHash)},result:{ok:true}};},refresh:async()=>{}};
    window.loadKpiData=async()=>{};window.refreshUi=()=>{};window.closeModal=()=>{};window.closeDeleteModal=()=>{window.fixtureClosed++;};
  </script>${bridgeFirst?'<script src="/bridge.js"></script><script>window.PmKpiLocale.apply("th");</script><script src="/controller.js"></script><script>window.fixtureNotify();</script>':'<script src="/controller.js"></script><script>window.fixtureNotify();</script><script src="/bridge.js"></script>'}</body></html>`;
  // Intercept every request; no server or external service is started.
  const origin = 'http://127.0.0.1:1';
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({headless: true, executablePath, args: ['--disable-background-networking', '--disable-sync', '--disable-component-update']});
    for (const [width, bridgeFirst] of [[320, false], [1440, true]] as const) await t.test(`${width}px ${bridgeFirst ? 'bridge-first' : 'controller-first'}`, async () => {
      const context = await browser!.newContext({viewport: {width, height: width === 320 ? 800 : 900}, serviceWorkers: 'block'});
      const external: string[] = [], errors: string[] = [];
      try {
        await context.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin === origin && url.pathname === '/fixture') await route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: html(url.search === '?bridge-first')});
          else if (url.origin === origin && url.pathname === '/controller.js') await route.fulfill({status: 200, contentType: 'text/javascript; charset=utf-8', body: controller});
          else if (url.origin === origin && url.pathname === '/bridge.js') await route.fulfill({status: 200, contentType: 'text/javascript; charset=utf-8', body: bridge});
          else { external.push(route.request().url()); await route.abort(); }
        });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
        const response = await page.goto(`${origin}/fixture${bridgeFirst ? '?bridge-first' : ''}`);
        assert.equal(response?.status(), 200); assert.equal(await page.title(), 'Synthetic KPI recovery locale');
        assert.equal(new URL(page.url()).pathname, '/fixture');
        await expect(page.getByRole('heading', {name: 'Synthetic KPI recovery'})).toBeVisible();
        const status = page.getByRole('status'), input = page.getByLabel('Example KPI');
        if (bridgeFirst) await expect(status).toContainText('ยังยืนยันผลคำขอไม่ได้');
        else await expect(status).toContainText('outcome is not confirmed');
        await expect(input).toBeDisabled();
        const snapshot = await page.evaluate(() => {
          const fixture = window as unknown as {fixtureKey: string; fixtureCalls: unknown[]};
          return {journal: localStorage.getItem(fixture.fixtureKey), calls: fixture.fixtureCalls.length};
        });
        await page.evaluate(() => (window as unknown as {PmKpiLocale: {apply: (language: string) => void}}).PmKpiLocale.apply('en'));
        const check = page.getByRole('button', {name: 'Check outcome', exact: true});
        await check.focus(); await check.evaluate(node => node.setAttribute('data-test-identity', 'retained'));
        await page.evaluate(() => (window as unknown as {PmKpiLocale: {apply: (language: string) => void}}).PmKpiLocale.apply('th'));
        const thaiCheck = page.getByRole('button', {name: 'ตรวจสอบผล', exact: true});
        await expect(thaiCheck).toBeFocused(); await expect(thaiCheck).toHaveAttribute('data-test-identity', 'retained');
        await expect(status).toContainText('ยังยืนยันผลคำขอไม่ได้'); await expect(input).toHaveValue('Synthetic draft');
        assert.deepEqual(await page.evaluate(() => {
          const fixture = window as unknown as {fixtureKey: string; fixtureCalls: unknown[]};
          return {journal: localStorage.getItem(fixture.fixtureKey), calls: fixture.fixtureCalls.length};
        }), snapshot);
        await page.keyboard.press('Enter');
        await expect(status).toContainText('กำลังบันทึกหรือตรวจสอบผล');
        await expect(page.getByRole('button', {name: 'ตรวจสอบผล', exact: true})).toHaveCount(0);
        await page.evaluate(() => (window as unknown as {PmKpiLocale: {apply: (language: string) => void}}).PmKpiLocale.apply('en'));
        await expect(status).toContainText('checking outcome');
        await page.evaluate(() => (window as unknown as {PmKpiLocale: {apply: (language: string) => void}}).PmKpiLocale.apply('th'));
        await expect(status).toContainText('กำลังบันทึกหรือตรวจสอบผล');
        await page.evaluate(() => (window as unknown as {fixtureRelease: () => void}).fixtureRelease());
        await expect(status).toContainText('ยังยืนยันผลคำขอไม่ได้');
        await page.evaluate(() => { (window as unknown as {fixtureMode: string}).fixtureMode = 'unfinished'; });
        await page.getByRole('button', {name: 'ตรวจสอบผล', exact: true}).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as {fixtureCalls: unknown[]}).fixtureCalls.length)).toBe(2);
        await expect(status).toContainText('ยังยืนยันผลคำขอไม่ได้'); await expect(input).toBeDisabled();
        assert.equal(await page.evaluate(() => {
          const fixture = window as unknown as {fixtureKey: string; fixtureCalls: {method: string}[]};
          return localStorage.getItem(fixture.fixtureKey) !== null && fixture.fixtureCalls.every(call => call.method === 'GET');
        }), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const screenshots = process.env.PM_SYNTHETIC_SCREENSHOT_DIR;
        if (screenshots) {
          const directory = resolve(screenshots), permitted = resolve('C:/Users/arsa.sor/.codex/visualizations/2026/11/08/01a1ba09-01de-7ec2-9f6d-a28b5b6f3a84/classic-kpi-recovery-locale-20261116');
          if (directory.toLowerCase() !== permitted.toLowerCase() || (await realpath(directory)).toLowerCase() !== permitted.toLowerCase() || await readFile(join(directory, 'OWNER.txt'), 'utf8') !== 'classic-kpi-recovery-locale-synthetic-20261116') throw Error('Unexpected screenshot destination');
          await page.screenshot({path: join(directory, `recovery-th-${width}.png`)});
        }
        await page.evaluate(() => { (window as unknown as {fixtureMode: string}).fixtureMode = 'completed'; });
        await page.getByRole('button', {name: 'ตรวจสอบผล', exact: true}).click();
        await expect(input).toBeEnabled();
        assert.equal(await page.evaluate(() => {
          const fixture = window as unknown as {fixtureKey: string; fixtureCalls: {method: string}[]; fixtureClosed: number};
          return localStorage.getItem(fixture.fixtureKey) === null && fixture.fixtureCalls.length === 3 && fixture.fixtureCalls.every(call => call.method === 'GET') && fixture.fixtureClosed === 1;
        }), true);
        assert.deepEqual(external, []); assert.deepEqual(errors, []);
      } finally { await context.close(); }
    });
  } finally {
    await browser?.close();
  }
});
