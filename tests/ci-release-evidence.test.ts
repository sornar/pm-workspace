import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const script=resolve('scripts/write-ci-release-evidence.ts');
const passedEnv = {
  GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '12345', GITHUB_EVENT_NAME: 'push',
  CORE_JOB_OUTCOME: 'success',
  UNIT_OUTCOME: 'success', KPI_OUTCOME: 'success', LINT_OUTCOME: 'success', TYPECHECK_OUTCOME: 'success',
  BUILD_OUTCOME: 'success', POSTGRES_OUTCOME: 'success', CSV_OUTCOME: 'success',
  E2E_SHARD_1_OUTCOME: 'success', E2E_SHARD_2_OUTCOME: 'success',
  E2E_SHARD_3_OUTCOME: 'success', E2E_SHARD_4_OUTCOME: 'success',
};

function recordReceipt(overrides: Partial<typeof passedEnv> = {}) {
  const tempRoot = realpathSync(tmpdir());
  const dir = mkdtempSync(join(tempRoot, 'smartkpi-ci-receipt-'));
  try {
    const run = spawnSync(process.execPath, ['--experimental-strip-types', script], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, ...passedEnv, ...overrides },
    });
    assert.ifError(run.error);
    return {
      exitCode: run.status,
      receipt: JSON.parse(readFileSync(join(dir, 'release-evidence.ci.json'), 'utf8')),
    };
  } finally {
    assert.equal(dirname(realpathSync(dir)), tempRoot);
    rmSync(dir, { recursive: true });
  }
}

test('REL-02 CI receipt binds successful core and four shard results to the current run', () => {
  const { exitCode, receipt } = recordReceipt();
  assert.equal(exitCode, 0);
  assert.equal(receipt.gitCommitSha, 'a'.repeat(40));
  assert.equal(receipt.githubRunId, '12345');
  assert.equal(receipt.hostVerification, 'REQUIRES_GITHUB_RUN');
  assert.equal(receipt.steps.length, 8);
  assert.equal(receipt.steps.at(-1).status, 'PASS');
  assert.deepEqual(receipt.e2eShards, ['1/4', '2/4', '3/4', '4/4'].map(shard => ({ shard, status: 'PASS' })));
  assert.equal(receipt.ciPassed, true);
  assert.equal(receipt.pmUatVerified, false);
  assert.equal(receipt.productionApproved, false);
  assert.ok(!JSON.stringify(receipt).includes('PASSWORD'));
});

test('REL-02 any unsuccessful or missing shard fails verify and records its result', () => {
  const cases = [
    ['failure', 'FAIL'], ['cancelled', 'CANCELLED'], ['skipped', 'SKIPPED'], [undefined, 'NOT_RUN'],
  ] as const;
  for (const [outcome, expected] of cases) {
    const { exitCode, receipt } = recordReceipt({ E2E_SHARD_3_OUTCOME: outcome });
    assert.equal(exitCode, 1);
    assert.equal(receipt.ciPassed, false);
    assert.deepEqual(receipt.e2eShards[2], { shard: '3/4', status: expected });
    assert.deepEqual(receipt.steps.at(-1), { check: 'E2E', status: expected });
  }
});

test('REL-02 all test steps can pass before a core job failure', () => {
  const { exitCode, receipt } = recordReceipt({ CORE_JOB_OUTCOME: 'failure' });
  assert.equal(exitCode, 1);
  assert.equal(receipt.coreJobStatus, 'FAIL');
  assert.equal(receipt.ciPassed, false);
});

test('REL-02 CI receipt requires run identity and all core outcomes', () => {
  const { exitCode, receipt } = recordReceipt({ GITHUB_SHA: 'invalid', GITHUB_RUN_ID: '', UNIT_OUTCOME: '' });
  assert.equal(exitCode, 1);
  assert.equal(receipt.gitCommitSha, null);
  assert.equal(receipt.githubRunId, null);
  assert.equal(receipt.ciPassed, false);
  assert.deepEqual(receipt.steps[0], { check: 'UNIT', status: 'NOT_RUN' });
});

test('REL-02 CI artifact retention uses only the reviewed JSON receipt, never broad browser traces',()=>{
 const workflow=readFileSync(resolve('.github/workflows/verify.yml'),'utf8');
 const shard=readFileSync(resolve('.github/workflows/verify-e2e-shard.yml'),'utf8');
 assert.match(workflow,/name: ci-release-evidence/);
 assert.match(workflow,/path: release-evidence\.ci\.json/);
 assert.match(workflow,/if: always\(\)/);
 assert.doesNotMatch(workflow,/playwright-report\/|test-results\/|\.data\//);
 assert.doesNotMatch(shard,/upload-artifact|playwright-report\/|test-results\/|\.data\//);
});
