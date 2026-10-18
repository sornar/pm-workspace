import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const script=resolve('scripts/verify-release-evidence.ts');
const exec=(args:string[])=>spawnSync(process.execPath,['--experimental-strip-types',script,...args],{encoding:'utf8'});

test('REL-01 clean checkout requires explicit manifest and repository rather than silently auditing an old snapshot',()=>{
 const run=exec([]);
 assert.equal(run.status,1);
 assert.match(run.stderr,/RELEASE_INPUTS_REQUIRED/);
});

test('REL-01 uses supplied external manifest and repository, not a workstation-specific path embedded in the manifest',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-provenance-'));
 try{
  const manifest=join(dir,'release-manifest.json');
  writeFileSync(manifest,JSON.stringify({
   source:{candidateCommitSha:'a'.repeat(40),candidateTreeSha:'b'.repeat(40),snapshotRepository:'historical-path-must-be-ignored'},
   selection:{selectedFiles:1,excludedFiles:0},fingerprints:{selectedSourceSha256:'c'.repeat(64)},
   entries:[{path:'example.txt',selected:true,bytes:1,sha256:'d'.repeat(64)}],
  }));
  const run=exec([manifest,dir]);
  assert.equal(run.status,1);
  assert.match(run.stderr,/GIT_READ_FAILED:rev-parse/);
  assert.doesNotMatch(run.stderr,/historical-path-must-be-ignored/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('REL-01 fails closed when a supplied manifest is missing',()=>{
 const dir=mkdtempSync(join(tmpdir(),'smartkpi-provenance-'));
 try{
  const run=exec([join(dir,'missing.json'),dir]);
  assert.equal(run.status,1);
  assert.match(run.stderr,/MANIFEST_READ_FAILED/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
