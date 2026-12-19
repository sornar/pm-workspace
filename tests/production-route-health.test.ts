import assert from 'node:assert/strict';
import test from 'node:test';
import type {Journal} from '../server/production-host.ts';
import {probeHealth, probeRouteHealth, routeProbeJournal} from '../scripts/operate-production-release.ts';

const host = {provider: {domain: 'fixture.invalid'}};
const health = 'https://fixture.invalid/api/health';
const ready = 'https://fixture.invalid/api/ready';
const sensitive = 'fixture-private-do-not-persist';
function healthy(url: string) {
  return Response.json(url === health ? {ok: true, mode: 'google'} : {ok: true});
}

test('healthy routes retain the existing result with no diagnostics', async () => {
  const seen: string[] = [];
  const report = await probeRouteHealth(host, async url => { seen.push(url); return healthy(url); });
  assert.deepEqual(seen.sort(), [health, ready]);
  assert.deepEqual(report, {status: 'ROUTE_VERIFIED'});
  assert.equal(await probeHealth(host, async url => healthy(url)), true);
});

const failures = [
  ['TIMEOUT', () => { throw new DOMException(sensitive, 'TimeoutError'); }, undefined],
  ['TRANSPORT', () => { throw new TypeError(sensitive); }, undefined],
  ['HTTP_STATUS', () => Response.redirect('https://fixture.invalid/' + sensitive), 302],
  ['HTTP_STATUS', () => Response.json({detail: sensitive}, {status: 503}), 503],
  ['CONTENT_TYPE', () => new Response(sensitive, {headers: {'content-type': 'text/html'}}), 200],
  ['INVALID_JSON', () => new Response(sensitive, {headers: {'content-type': 'application/json'}}), 200],
  ['NOT_OK', () => Response.json({ok: false, detail: sensitive}), 200],
  ['NOT_OK', () => Response.json(null), 200],
] as const;

for (const target of [health, ready]) {
  for (const [index, [reason, fail, httpStatus]] of failures.entries()) {
    const path = new URL(target).pathname;
    test(path + ' case ' + index + ' ' + reason + ' ' + (httpStatus ?? '') + ' fails closed without copying private data', async () => {
      const seen: string[] = [];
      const request = async (url: string) => {
        seen.push(url);
        return url === target ? fail() : healthy(url);
      };
      const report = await probeRouteHealth(host, request);
      assert.deepEqual(seen.sort(), [health, ready]);
      assert.deepEqual(report, {status: 'ROUTED_UNHEALTHY', routeHealthFailures: [
        {path, reason, ...(httpStatus !== undefined && {httpStatus})},
      ]});
      assert.equal(JSON.stringify(report).includes(sensitive), false);
      assert.equal(await probeHealth(host, request), false);
    });
  }
}

test('both endpoints fail independently and remain ordered, including invalid health mode', async () => {
  const request = async (url: string) => url === health
    ? Response.json({ok: true, mode: sensitive}) : new Response(null, {status: 502});
  assert.deepEqual(await probeRouteHealth(host, request), {
    status: 'ROUTED_UNHEALTHY', routeHealthFailures: [
      {path: '/api/health', reason: 'HEALTH_MODE', httpStatus: 200},
      {path: '/api/ready', reason: 'HTTP_STATUS', httpStatus: 502},
    ],
  });
  assert.equal(await probeHealth(host, request), false);
});

test('a failure reading the response body cannot turn into a pass', async () => {
  const response = healthy(ready);
  await response.text();
  const report = await probeRouteHealth(host, async url => url === ready ? response : healthy(url));
  assert.deepEqual(report, {status: 'ROUTED_UNHEALTHY', routeHealthFailures: [
    {path: '/api/ready', reason: 'BODY_READ', httpStatus: 200},
  ]});
});

test('canonical probes opt out of idle socket reuse across synchronous routing work', async t => {
  const seen: Array<[string, string | null]> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    const headers = new Headers(options.headers);
    assert.equal([...headers].length, 1);
    seen.push([url, headers.get('connection')]);
    return healthy(url);
  });
  assert.equal(await probeHealth(host), true);
  assert.deepEqual(await probeRouteHealth(host), {status: 'ROUTE_VERIFIED'});
  const pair = [[health, 'close'], [ready, 'close']];
  assert.deepEqual(seen, [...pair, ...pair]);
});

test('a transport failure is still terminal for the current route check', async () => {
  let calls = 0;
  const report = await probeRouteHealth(host, async url => {
    calls++;
    if (url === health) throw new TypeError('idle socket closed');
    return healthy(url);
  });
  assert.equal(calls, 2);
  assert.deepEqual(report, {status: 'ROUTED_UNHEALTHY', routeHealthFailures: [
    {path: '/api/health', reason: 'TRANSPORT'},
  ]});
});

test('reconciling an unhealthy rollback keeps only the current probe in the saved journal', async () => {
  const original: Journal = {
    operation: 'rollback', releaseId: 'fixture', project: 'example', permitSha256: 'a'.repeat(64),
    pair: {primary: '1'.repeat(40), fallback: '2'.repeat(40)},
    predecessor: {deployment: 'dpl_Primary', candidate: '1'.repeat(40)},
    requestedAt: '2026-01-01T00:00:00.000Z', status: 'REQUESTED',
  };
  const target = 'dpl_Fallback';
  const failed = await probeRouteHealth(host, async url =>
    url === health ? new Response(null, {status: 503}) : healthy(url));
  const first = routeProbeJournal(original, failed, target, '2026-01-01T00:00:01.000Z');
  const saved: Journal = JSON.parse(JSON.stringify(first));
  assert.equal(saved.status, 'ROUTED_UNHEALTHY');
  assert.deepEqual(saved.routeHealthFailures, [{path: '/api/health', reason: 'HTTP_STATUS', httpStatus: 503}]);

  const second = await probeRouteHealth(host, async url =>
    url === ready ? Response.json({ok: false}) : healthy(url));
  const updated = routeProbeJournal(saved, second, target, '2026-01-01T00:00:02.000Z');
  assert.deepEqual(updated.routeHealthFailures, [{path: '/api/ready', reason: 'NOT_OK', httpStatus: 200}]);

  const passed = await probeRouteHealth(host, async url => healthy(url));
  const verifiedAt = '2026-01-01T00:00:03.000Z';
  const recovered = routeProbeJournal(updated, passed, target, verifiedAt);
  assert.deepEqual(JSON.parse(JSON.stringify(recovered)), {
    ...original, status: 'ROUTE_VERIFIED', deployment: target, verifiedAt,
  });
  assert.equal(updated.routeHealthFailures?.[0].path, '/api/ready');
  assert.deepEqual(saved, first);
});
