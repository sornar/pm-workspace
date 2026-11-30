#!/usr/bin/env bash
set -euo pipefail

base=$(realpath -- "${1:?Preview work path missing}")
[[ $base == /tmp/smartkpi-production-build.* ]]
archive="$base/source-verified.tar.gz"
source="$base/src"
expected_archive=verified-by-git-archive
expected_source=89e2e45a43cd261fe5c3af372525812f2b1cf441ba475a15af3a575a3811b67d
commit=67532acc17c51707ce4426d2f8246096752fd2bc
candidate_tree=a92dd50f61369deb1161a7b0d72ec34cd8b2cd95
patch_sha256=0604c22320cc8f9d37171700ac674bb88e5a9f4a717eebcf9a78e76682e7efa9
target=production
test "${2-}" = "$target"

test "$(node -p 'process.platform+"/"+process.arch')" = linux/x64
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
started_at=$(node -p 'Date.now()')
printf '%s  %s\n' "$expected_archive" "$archive" | sha256sum --check --strict
mkdir "$source" "$base/build-home" "$base/build-tmp" "$base/empty-git-template"
tar -xzf "$archive" --no-same-owner -C "$source"
cd "$source"

node - "$expected_source" <<'NODE'
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { lstatSync, readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const files = [];
function visit(directory, prefix = '') {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name), relative = prefix + name;
    const stat = lstatSync(path);
    if (stat.isDirectory()) visit(path, relative + '/');
    else {
      assert.ok(stat.isFile(), relative);
      assert.ok(relative === '.env.example' || !/(^|\/)\.env(?:\.|$)/.test(relative), relative);
      files.push([relative, sha(readFileSync(path))]);
    }
  }
}
visit('.');
assert.equal(files.length, 873);
files.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
assert.equal(sha(files.map(([path,hash]) => `${path}\0${hash}\n`).join('')), process.argv[2]);
assert.equal(JSON.parse(readFileSync('package.json','utf8')).scripts.build,'next build');
const lock = JSON.parse(readFileSync('package-lock.json','utf8'));
assert.equal(lock.lockfileVersion,3);
const resolved = Object.values(lock.packages).filter(entry=>entry.resolved!==undefined);
assert.equal(resolved.length,363);
for (const entry of resolved) {
  const url=new URL(entry.resolved);
  assert.equal(url.origin,'https://registry.npmjs.org');
  assert.ok(!url.username && !url.password && !url.search && !url.hash,'Unexpected registry URL metadata');
  assert.match(entry.integrity,/^sha512-[A-Za-z0-9+/]+={0,2}$/);
}
console.log('Verified '+files.length+' archived source files and '+resolved.length+' npm registry entries');
NODE

git -c init.defaultBranch=diagnostic init --quiet --template="$base/empty-git-template"
GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.autocrlf=false -c core.filemode=true add -f -- .
test "$(git write-tree)" = "$candidate_tree"
mkdir .vercel
printf '%s\n' '{"projectId":"prj_0000000000000000000000000000","orgId":"team_0000000000000000000000000000","projectName":"smartkpi-isolated-build","settings":{"framework":"nextjs","nodeVersion":"24.x","rootDirectory":null}}' > .vercel/project.json
touch "$base/npm-user.npmrc" "$base/npm-global.npmrc"

build_env=(env -i "PATH=$PATH" "HOME=$base/build-home" "TMPDIR=$base/build-tmp" CI=true NO_COLOR=1 DO_NOT_TRACK=1
  VERCEL_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 "VERCEL_ENV=$target" "VERCEL_GIT_COMMIT_SHA=$commit"
  "VERCEL_BUILDERS_DIR=$base/builder-cache" "NPM_CONFIG_CACHE=$base/npm-cache"
  "NPM_CONFIG_USERCONFIG=$base/npm-user.npmrc" "NPM_CONFIG_GLOBALCONFIG=$base/npm-global.npmrc"
  NPM_CONFIG_REGISTRY=https://registry.npmjs.org/ NPM_CONFIG_IGNORE_SCRIPTS=true NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false)
"${build_env[@]}" npm ci --ignore-scripts --no-audit --no-fund
"${build_env[@]}" npm exec --yes --package=vercel@66.0.0 -- vercel build --standalone --prod --non-interactive --global-config "$base/vercel-cli-config" 2>&1 | tee "$base/vercel-build-cli.log"

node - "$base" "$commit" "$expected_archive" "$target" "$started_at" "$candidate_tree" "$patch_sha256" <<'NODE'
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {lstatSync,mkdtempSync,readFileSync,readdirSync,readlinkSync,realpathSync,rmSync,writeFileSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const {dirname,isAbsolute,join} = require('node:path');
const [base,commit,sourceArchiveSha256,target,startedAt,candidateTree,patchSha256] = process.argv.slice(2);
const cliLog=readFileSync(join(base,'vercel-build-cli.log'),'utf8');
const buildResult=JSON.parse(cliLog.slice(cliLog.lastIndexOf('\n{\n')+1).trim());
assert.equal(buildResult.status,'ok');
assert.equal(buildResult.target,target);
const root = realpathSync('.vercel/output');
assert.equal(buildResult.outputDir,root);
assert.equal(JSON.parse(readFileSync(join(root,'config.json'),'utf8')).version,3);
function measureTree(root) {
  const entries=[];
  function visit(relative) {
    const path=join(root,relative), info=lstatSync(path);
    const record={path:relative,mode:info.mode&0o7777};
    if (info.isDirectory()) {
      entries.push({...record,type:'directory'});
      for(const name of readdirSync(path).sort())visit(relative ? `${relative}/${name}` : name);
    } else if(info.isFile()) {
      entries.push({...record,type:'file',bytes:info.size,sha256:createHash('sha256').update(readFileSync(path)).digest('hex')});
    } else if (info.isSymbolicLink()) {
      const target=readlinkSync(path);
      assert.ok(!isAbsolute(target)&&realpathSync(path).startsWith(root+'/'),relative);
      entries.push({...record,type:'symlink',target});
    } else throw Error('Unexpected build output entry: '+relative);
  }
  visit('');
  return entries;
}
const entries=measureTree(root);
assert.ok(entries.some(e=>e.type==='file'&&e.path.startsWith('functions/')));
const configs=entries.filter(e=>e.type==='file'&&e.path.startsWith('functions/')&&e.path.endsWith('/.next/required-server-files.json'));
assert.ok(configs.length>0);
const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'});
const expectedStamps=[date.format(Number(startedAt)),date.format(Date.now())];
const stamps=new Set(configs.map(({path})=>{
  const env=JSON.parse(readFileSync(join(root,path),'utf8')).config?.env;
  assert.deepEqual(Object.keys(env).sort(),['NEXT_PUBLIC_BUILD_SHA','NEXT_PUBLIC_RELEASED_AT'],path);
  assert.equal(env.NEXT_PUBLIC_BUILD_SHA,commit,path);
  assert.ok(expectedStamps.includes(env.NEXT_PUBLIC_RELEASED_AT),path);
  return env.NEXT_PUBLIC_RELEASED_AT;
}));
assert.equal(stamps.size,1);
const [releasedAt]=stamps;
writeFileSync(join(base,'build-output-inventory.json'),JSON.stringify({commit,baseCommit:commit,candidateTree,patchSha256,sourceArchiveSha256,platform:process.platform,arch:process.arch,node:process.version,vercel:'66.0.0',target:buildResult.target,releasedAt,nextConfigFiles:configs.length,entries},null,2)+'\n',{flag:'wx'});
console.log(`Linux Build Output API v3 contains ${entries.length} entries`);
const archive=join(base,'build-output.tar.gz');
const hashFile=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
function runTar(args) {
  const result=spawnSync('tar',args,{stdio:'inherit',timeout:45_000});
  if(result.error)throw result.error;
  assert.equal(result.status,0,'Build Output archive operation failed');
}
runTar(['--format=posix','-C',dirname(root),'-czf',archive,'output']);
const verificationDir=mkdtempSync(join(base,'native-output-'));
try {
  runTar(['-xzf',archive,'--no-same-owner','--same-permissions','-C',verificationDir]);
  const extracted=join(verificationDir,'output');
  assert.equal(realpathSync(extracted),extracted);
  assert.deepEqual(measureTree(extracted),entries,'Extracted paths, modes, contents or links differ');
  const proof={status:'PASS',commit,baseCommit:commit,candidateTree,patchSha256,sourceArchiveSha256,archiveSha256:hashFile(archive),
    inventorySha256:hashFile(join(base,'build-output-inventory.json')),platform:process.platform,arch:process.arch,
    node:process.version,target,entries:entries.length,symlinks:entries.filter(e=>e.type==='symlink').length,physicalArchiveRoundTripVerified:true,independentAcceptance:false};
  writeFileSync(join(base,'native-build-output-verification.json'),JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
  console.log('Verified native archive round-trip for '+entries.length+' entries');
} finally {
  assert.equal(realpathSync(verificationDir),verificationDir);
  assert.equal(dirname(verificationDir),base);
  rmSync(verificationDir,{recursive:true});
}
NODE
cd "$base"
sha256sum build-output.tar.gz build-output-inventory.json native-build-output-verification.json > build-output.sha256
cat build-output.sha256
