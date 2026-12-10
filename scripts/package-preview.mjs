import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync,
  realpathSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

const repository = 'sornar/pm-workspace';
const ref = process.env.GITHUB_REF ?? '';
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === '--production'), 'Unexpected packaging option');
const production = args.length === 1;
const target = production ? 'production' : 'preview';
const vercelVersion = '66.0.0';
const maxArchiveBytes = 48 * 1024 ** 2;
const maxOutputBytes = 256 * 1024 ** 2;
const maxEntries = 6000;
const {
  GITHUB_SHA: commit, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt,
  RUNNER_TEMP: runnerTemp, PATH: executablePath,
} = process.env;

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Expected a GitHub Actions runner');
assert.equal(process.env.GITHUB_REPOSITORY, repository);
assert.ok(ref === 'refs/heads/sornar/dev/smartkpi-production-simplification' ||
  ref.startsWith('refs/heads/sornar/dev/release/'), 'Expected a SmartKPI release branch');
assert.equal(process.env.GITHUB_EVENT_NAME, 'push');
assert.match(commit ?? '', /^(?!0{40}$)[\da-f]{40}$/);
assert.match(runId ?? '', /^[1-9]\d*$/);
assert.match(runAttempt ?? '', /^[1-9]\d*$/);
assert.equal(`${process.platform}/${process.arch}`, 'linux/x64');
assert.equal(process.versions.node.split('.')[0], '24');
assert.ok(isAbsolute(runnerTemp ?? '') && executablePath, 'Expected runner directories and PATH');

const slot = /^refs\/heads\/sornar\/dev\/release\/[A-Za-z0-9_./-]+-(primary|fallback)$/.exec(ref)?.[1];
if (production) assert.ok(slot, 'Production packaging requires a named primary or fallback release branch');
const checkout = realpathSync('.');
const runnerDirectory = realpathSync(runnerTemp);
const work = mkdtempSync(join(runnerDirectory, `smartkpi-${target}-build-`));
const source = join(work, 'source');
const artifactDirectory = join(runnerDirectory, `smartkpi-${target}-artifact`);
const sourceArchive = join(work, 'source.tar');
const buildHome = join(work, 'home');
const buildTmp = join(work, 'tmp');
const gitTemplate = join(work, 'empty-git-template');
for (const directory of [source, artifactDirectory, buildHome, buildTmp, gitTemplate]) {
  mkdirSync(directory);
}

const gitEnv = {
  PATH: executablePath, HOME: buildHome, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
};
const run = (file, args, options) => execFileSync(file, args, { timeout: 45_000, ...options });
const git = (directory, ...args) => run('git', args, {
  cwd: directory, env: gitEnv, encoding: 'utf8',
}).trim();
const hash = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
const hashFile = (path) => hash(readFileSync(path));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const tar = (...args) => run('tar', args, { env: gitEnv, stdio: 'inherit' });
const forbiddenFile = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|id_rsa|id_ed25519|credentials\.json)$|\.(?:pem|key|pfx|p12)$/i;

assert.equal(git(checkout, 'rev-parse', '--show-toplevel'), checkout);
assert.equal(git(checkout, 'rev-parse', 'HEAD'), commit);
assert.equal(git(checkout, 'status', '--porcelain'), '');
const tree = git(checkout, 'rev-parse', 'HEAD^{tree}');
let sourcePreviewWorkflow;
if (production) {
  const receipt = json(join(runnerDirectory, 'smartkpi-preview-artifact', 'preview-package.receipt.json'));
  for (const [key, expected] of Object.entries({
    status: 'PASS', target: 'preview', repository, commit, tree, ref, runId, runAttempt,
    platform: 'linux/x64', node: process.version, vercel: vercelVersion,
  })) assert.equal(receipt[key], expected, 'Unexpected Preview ' + key);

  const artifactId = process.env.SMARTKPI_PREVIEW_ARTIFACT_ID ?? '';
  const artifactSha256 = process.env.SMARTKPI_PREVIEW_ARTIFACT_SHA256 ?? '';
  assert.match(artifactId, /^[1-9]\d*$/);
  assert.match(artifactSha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.archiveSha256, hashFile(join(runnerDirectory, 'smartkpi-preview-artifact', 'smartkpi-preview-prebuilt.tgz')));
  sourcePreviewWorkflow = { run: runId, attempt: Number(runAttempt), artifactId, artifactSha256 };
}
git(checkout, 'archive', '--format=tar', '--output', sourceArchive, commit);
tar('--extract', '--no-same-owner', '--same-permissions', '--file', sourceArchive, '--directory', source);
git(source, '-c', 'init.defaultBranch=preview-build', 'init', '--quiet', `--template=${gitTemplate}`);
git(source, '-c', 'core.autocrlf=false', '-c', 'core.filemode=true', 'add', '-f', '--', '.');
assert.equal(git(source, 'write-tree'), tree, 'Archived source must match the checked-out Git tree');
for (const path of git(source, 'ls-files', '-z').split('\0').filter(Boolean)) {
  assert.ok(path === '.env.example' || !forbiddenFile.test(path), `Unexpected sensitive source path: ${path}`);
}

// Keep the tracked template outside Vercel's input after verifying the complete source tree.
const environmentTemplate = join(source, '.env.example');
assert.ok(lstatSync(environmentTemplate).isFile(), 'Expected the tracked environment template');
const excludedTemplate = join(work, '.env.example');
renameSync(environmentTemplate, excludedTemplate);

const packageLock = join(source, 'package-lock.json');
const lock = json(packageLock);
assert.equal(json(join(source, 'package.json')).scripts.build, 'next build');
assert.equal(lock.lockfileVersion, 3);
for (const entry of Object.values(lock.packages).filter(({ resolved }) => resolved !== undefined)) {
  const registryUrl = new URL(entry.resolved);
  assert.equal(registryUrl.origin, 'https://registry.npmjs.org');
  assert.ok(!registryUrl.username && !registryUrl.password && !registryUrl.search && !registryUrl.hash);
  assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
}

mkdirSync(join(source, '.vercel'));
writeJson(join(source, '.vercel', 'project.json'), {
  projectId: 'prj_0000000000000000000000000000',
  orgId: 'team_0000000000000000000000000000',
  projectName: 'smartkpi-isolated-build',
  settings: { framework: 'nextjs', nodeVersion: '24.x', rootDirectory: null },
});
const userNpmConfig = join(work, 'npm-user.npmrc');
const globalNpmConfig = join(work, 'npm-global.npmrc');
for (const path of [userNpmConfig, globalNpmConfig]) writeFileSync(path, '', { flag: 'wx' });
const npmEnv = {
  PATH: executablePath, HOME: buildHome, TMPDIR: buildTmp, CI: 'true', NO_COLOR: '1',
  DO_NOT_TRACK: '1', VERCEL_TELEMETRY_DISABLED: '1', NEXT_TELEMETRY_DISABLED: '1',
  VERCEL_ENV: target, VERCEL_GIT_COMMIT_SHA: commit, VERCEL_BUILDERS_DIR: join(work, 'builder-cache'),
  NPM_CONFIG_CACHE: join(work, 'npm-cache'), NPM_CONFIG_USERCONFIG: userNpmConfig,
  NPM_CONFIG_GLOBALCONFIG: globalNpmConfig, NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
  NPM_CONFIG_IGNORE_SCRIPTS: 'true', NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false',
};
const npm = (...args) => run('npm', args, {
  cwd: source, env: npmEnv, stdio: 'inherit', timeout: 12 * 60_000,
});
const npmVersion = run('npm', ['--version'], { cwd: source, env: npmEnv, encoding: 'utf8' }).trim();
npm('ci', '--ignore-scripts', '--no-audit', '--no-fund');
const installedNext = json(join(source, 'node_modules', 'next', 'package.json')).version;
assert.equal(installedNext, lock.packages['node_modules/next'].version);
const buildStartedAt = new Date();
const buildArgs = ['build', '--standalone', '--non-interactive', '--global-config', join(work, 'vercel-cli-config')];
let productionTooling;
if (production) {
  const cliRoot = join(work, 'vercel-cli');
  mkdirSync(cliRoot);
  npm('install', '--prefix', cliRoot, '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', `vercel@${vercelVersion}`);
  const cliPackage = join(cliRoot, 'node_modules', 'vercel', 'package.json');
  const cliEntry = join(dirname(cliPackage), 'dist', 'vc.js');
  assert.equal(json(cliPackage).version, vercelVersion);
  run(process.execPath, [cliEntry, ...buildArgs, '--prod'], {
    cwd: source, env: npmEnv, stdio: 'inherit', timeout: 12 * 60_000,
  });
  productionTooling = {
    schema: 'smartkpi.production-prebuilt-package.v1', toolingCommit: commit, toolingRef: ref,
    productionPackagerSha256: hashFile(process.argv[1]), reviewedPreviewPackagerSha256: hashFile(process.argv[1]),
    vercelEntrySha256: hashFile(cliEntry), vercelPackageSha256: hashFile(cliPackage), sourcePreviewWorkflow,
  };
} else {
  npm('exec', '--yes', `--package=vercel@${vercelVersion}`, '--', 'vercel', ...buildArgs);
}
const buildCompletedAt = new Date();

function inventory(root) {
  const entries = [];
  let bytes = 0;
  function visit(relative) {
    assert.ok(entries.length < maxEntries, 'Too many Build Output entries');
    assert.ok(!forbiddenFile.test(relative), `Unexpected sensitive output path: ${relative}`);
    assert.ok(!/(?:^|[\/-])(?:win32|darwin)(?:[\/-]|$)|\.(?:dll|dylib|exe)$/i.test(relative),
      `Unexpected platform output: ${relative}`);
    const path = join(root, relative);
    const stat = lstatSync(path);
    const item = { path: relative, mode: stat.mode & 0o7777 };
    if (stat.isDirectory()) {
      entries.push({ ...item, type: 'directory' });
      for (const name of readdirSync(path).sort()) visit(relative ? `${relative}/${name}` : name);
    } else if (stat.isFile()) {
      bytes += stat.size;
      assert.ok(bytes <= maxOutputBytes, 'Build Output exceeds the expanded size limit');
      const contents = readFileSync(path);
      if (relative.endsWith('.node') || contents.subarray(0, 4).toString('hex') === '7f454c46') {
        assert.ok(contents.length >= 20 && contents.subarray(0, 6).toString('hex') === '7f454c460201'
          && contents.readUInt16LE(18) === 62, `Expected Linux x64 ELF: ${relative}`);
      }
      entries.push({ ...item, type: 'file', bytes: stat.size, sha256: hash(contents) });
    } else {
      assert.ok(stat.isSymbolicLink(), `Unexpected output entry: ${relative}`);
      const link = readlinkSync(path);
      assert.ok(!isAbsolute(link) && resolve(dirname(path), link).startsWith(root + '/')
        && realpathSync(path).startsWith(root + '/'), `Unsafe symlink: ${relative}`);
      entries.push({ ...item, type: 'symlink', target: link });
    }
  }
  visit('');
  return { bytes, entries };
}

const output = join(source, '.vercel', 'output');
assert.ok(lstatSync(output).isDirectory() && realpathSync(output) === output);
assert.equal(json(join(output, 'config.json')).version, 3);
const builds = json(join(output, 'builds.json'));
assert.equal(builds.target, target);
if (production) {
  assert.equal(builds.cliVersion, vercelVersion);
  assert.ok(!builds.error && Array.isArray(builds.builds) && builds.builds.every(entry => !entry.error));
}
const measured = inventory(output);
const runtimeConfigs = measured.entries.filter(({ path, type }) => type === 'file'
  && path.startsWith('functions/') && path.endsWith('/.next/required-server-files.json'));
assert.ok(runtimeConfigs.length > 0, 'Expected Next server configurations in Build Output functions');
let releasedAt = '';
if (production) {
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' });
  releasedAt = json(join(output, runtimeConfigs[0].path)).config.env.NEXT_PUBLIC_RELEASED_AT;
  assert.ok([buildStartedAt, buildCompletedAt].some(date => calendar.format(date) === releasedAt), 'Unexpected Production build date');
}
for (const { path } of runtimeConfigs) {
  assert.deepEqual(json(join(output, path)).config.env, {
    NEXT_PUBLIC_BUILD_SHA: commit, NEXT_PUBLIC_RELEASED_AT: releasedAt,
  });
}

const archive = join(artifactDirectory, `smartkpi-${target}-prebuilt.tgz`);
tar('--format=posix', '--numeric-owner', '--owner=0', '--group=0', '--hard-dereference',
  '--create', '--gzip', '--file', archive, '--directory', source, '.vercel/output');
assert.ok(statSync(archive).size <= maxArchiveBytes, 'Preview archive exceeds its size limit');
const roundTrip = mkdirSync(join(work, 'archive-readback'), { recursive: true });
tar('--extract', '--gzip', '--no-same-owner', '--same-permissions', '--file', archive, '--directory', roundTrip);
assert.deepEqual(inventory(join(roundTrip, '.vercel', 'output')), measured, 'Archive changed entries or permissions');

const inventoryPath = join(artifactDirectory, `${target}-build-inventory.json`);
writeJson(inventoryPath, { commit, tree, target, ...measured });
const payload = readFileSync(archive);
writeJson(join(artifactDirectory, `${target}-package.receipt.json`), {
  status: 'PASS', repository, ref, commit, tree, target, runId, runAttempt,
  platform: `${process.platform}/${process.arch}`, node: process.version, npm: npmVersion, next: installedNext,
  vercel: vercelVersion, outputVersion: 3, sourceArchiveSha256: hashFile(sourceArchive),
  excludedTemplateSha256: hashFile(excludedTemplate),
  lockSha256: hashFile(packageLock), runtimeConfigs: runtimeConfigs.length, releasedAt,
  ...(production && { ...productionTooling, buildRoot: '.', buildsJsonSha256: hashFile(join(output, 'builds.json')),
    releaseTimezone: 'Asia/Bangkok', buildStartedAt: buildStartedAt.toISOString(), buildCompletedAt: buildCompletedAt.toISOString() }),
  archive: `smartkpi-${target}-prebuilt.tgz`, archiveSha256: hash(payload), fileUid: hash(payload, 'sha1'),
  archiveBytes: payload.length, expandedBytes: measured.bytes, verifiedPaths: measured.entries.length,
  inventorySha256: hashFile(inventoryPath),
});
console.log(`Verified ${target} Build Output API v3 for ${commit} (${payload.length} bytes)`);
