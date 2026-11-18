import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {ACTIVE_SMARTKPI_RELEASE_POLICY, getLocalAutomatedAcceptanceDiagnostic} from '../src/domain/release-acceptance.ts';

test('the active policy requires hosted automated acceptance instead of human UAT', () => {
 assert.equal(ACTIVE_SMARTKPI_RELEASE_POLICY.humanUatRequired, false);
 assert.equal(ACTIVE_SMARTKPI_RELEASE_POLICY.protectedHostedObserverRequired, true);
 assert.equal(ACTIVE_SMARTKPI_RELEASE_POLICY.hostedCiRequired, true);
 assert.equal(ACTIVE_SMARTKPI_RELEASE_POLICY.approvedOutcomeCount, 42);
});

test('candidate-controlled assertions cannot make the local acceptance diagnostic release-ready', () => {
 const fabricated = {
  verified: true,
  artifactSha: 'a'.repeat(64),
  outcomes: Array.from({length: 42}, (_, index) => ({id: index, result: 'PASS'})),
  observerVerified: true,
  writerBoundaryVerified: true,
  recoveryVerified: true,
 };
 const baseline = getLocalAutomatedAcceptanceDiagnostic();
 assert.equal(baseline.status, 'BLOCKED');
 assert.equal(baseline.releaseReady, false);
 assert.ok(baseline.reasons.includes('REVIEWED_EXECUTABLE_INVENTORY_UNVERIFIED'));
 assert.ok(baseline.reasons.includes('PROTECTED_OBSERVER_UNVERIFIED'));
 assert.deepEqual(Reflect.apply(getLocalAutomatedAcceptanceDiagnostic, undefined, [fabricated]), baseline);
});

test('a clean synthetic provenance result alone cannot make the release audit succeed', () => {
 const temp = mkdtempSync(join(tmpdir(), 'smartkpi-release-policy-'));
 const repo = join(temp, 'repo');
 const manifestPath = join(temp, 'manifest.json');
 const env:NodeJS.ProcessEnv = {NODE_ENV:'test'};
 for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE']) {
  if (process.env[key]) env[key] = process.env[key];
 }
 env.GIT_CONFIG_NOSYSTEM = '1';
 env.GIT_CONFIG_GLOBAL = join(temp, 'missing-global-config');
 env.GIT_TERMINAL_PROMPT = '0';
 const git = (...args:string[]) => {
  const run = spawnSync('git', ['-C', repo, '-c', 'user.name=Synthetic Test', '-c', 'user.email=synthetic@example.invalid', '-c', 'core.hooksPath=/dev/null', ...args], {encoding:'utf8', env});
  assert.equal(run.status, 0, `git ${args[0]} failed: ${run.stderr.trim()}`);
  return run.stdout.trim();
 };
 try {
  mkdirSync(repo);
  git('init', '--quiet');
  const contents = Buffer.from('synthetic release fixture\n');
  writeFileSync(join(repo, 'example.txt'), contents);
  git('add', 'example.txt');
  git('commit', '--quiet', '-m', 'synthetic fixture');
  const sha = (input:Buffer|string) => createHash('sha256').update(input).digest('hex');
  const fileHash = sha(contents);
  writeFileSync(manifestPath, JSON.stringify({
   source: {candidateCommitSha: git('rev-parse', 'HEAD'), candidateTreeSha: git('rev-parse', 'HEAD^{tree}')},
   selection: {selectedFiles: 1, excludedFiles: 0},
   fingerprints: {selectedSourceSha256: sha(`example.txt\0${fileHash}\n`)},
   entries: [{path: 'example.txt', selected: true, bytes: contents.length, sha256: fileHash}],
  }));
  const run = spawnSync(process.execPath, ['--experimental-strip-types', resolve('scripts/verify-release-evidence.ts'), manifestPath, repo], {encoding:'utf8', env});
  assert.equal(run.status, 1, 'blocked release must return nonzero even with valid local provenance');
  assert.ok(run.stdout.trim(), `release audit did not return a report: ${run.stderr.trim()}`);
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, 'smartkpi.rel01-rel02.readonly.v2');
  assert.equal(report.provenance.pass, true);
  assert.equal(report.policy.humanUatRequired, false);
  assert.equal(report.policy.hostedCiRequired, true);
  assert.equal(report.automatedAcceptance.status, 'BLOCKED');
  assert.equal(report.releaseReady, false);
  assert.ok(report.evidenceMatrix.rows.some((row:{stage:string;check:string;status:string}) => row.stage === 'HOSTED_ACCEPTANCE' && row.check === 'PROTECTED_OBSERVER_RUN' && row.status === 'NOT_RUN'));
  assert.ok(!report.evidenceMatrix.rows.some((row:{stage:string}) => row.stage === 'PM_UAT'));
  const redirected = spawnSync(process.execPath, ['--experimental-strip-types', resolve('scripts/verify-release-evidence.ts'), manifestPath, repo], {
   encoding:'utf8', env:{...env, GIT_DIR:join(temp, 'nonexistent-git-directory'), GIT_WORK_TREE:temp},
  });
  assert.equal(redirected.status, 1);
  assert.ok(redirected.stdout.trim(), `redirected release audit did not return a report: ${redirected.stderr.trim()}`);
  const redirectedReport = JSON.parse(redirected.stdout);
  assert.equal(redirectedReport.provenance.pass, true, 'ambient Git settings must not redirect the explicit repository');
  assert.equal(redirectedReport.releaseReady, false);
 } finally {
  const parent = realpathSync(tmpdir());
  assert.equal(dirname(realpathSync(temp)).toLowerCase(), parent.toLowerCase());
  rmSync(temp, {recursive:true, force:true});
 }
});
