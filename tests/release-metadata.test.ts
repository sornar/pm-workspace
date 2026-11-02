import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import manifest from '../package.json' with {type:'json'};
import lock from '../package-lock.json' with {type:'json'};
import {releaseMetadata,resolveBuildIdentity} from '../src/lib/release.ts';

test('release metadata uses package semantic version and local build fallback',()=>{
 assert.equal(manifest.version,'2.0.1');
 assert.equal(lock.version,manifest.version);
 assert.equal(lock.packages[''].version,manifest.version);
 assert.equal(releaseMetadata.version,manifest.version);
 assert.equal(releaseMetadata.summary,'Multi-team Platform');
 assert.ok(releaseMetadata.commit);
});

test('build identity distinguishes verified shape, deployment and unavailable metadata',()=>{
 const commit='47debe2'+'0'.repeat(33),deploymentId='dpl_Synthetic123456';
 assert.deepEqual(resolveBuildIdentity({commit,deploymentId,buildContext:'preview'}),{kind:'commit',value:commit});
 assert.deepEqual(resolveBuildIdentity({commit:'local',deploymentId,buildContext:'preview'}),{kind:'deployment',value:deploymentId});
 for(const buildContext of ['preview','production','unknown'] as const){
  assert.deepEqual(resolveBuildIdentity({commit:'local',deploymentId:null,buildContext}),{kind:'unknown',value:null});
  assert.deepEqual(resolveBuildIdentity({commit:'not-a-sha',deploymentId:'not-a-deployment',buildContext}),{kind:'unknown',value:null});
 }
 assert.deepEqual(resolveBuildIdentity({commit:'local',deploymentId:null,buildContext:'local'}),{kind:'local',value:null});
});

test('Next config exposes only a valid deployment ID and an explicit build context',()=>{
 const root=fileURLToPath(new URL('..',import.meta.url));
 const inspect=(overrides:Record<string,string>)=>{
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('VERCEL_')||key.startsWith('NEXT_PUBLIC_BUILD_'))delete env[key];
  Object.assign(env,overrides);
  const code="import config from './next.config.ts';console.log(JSON.stringify(config.env));";
  const result=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',code],{cwd:root,env,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout) as Record<string,string>;
 };
 const preview=inspect({NODE_ENV:'production',VERCEL_ENV:'preview',VERCEL_DEPLOYMENT_ID:'dpl_Synthetic123456'});
 assert.equal(preview.NEXT_PUBLIC_BUILD_CONTEXT,'preview');assert.equal(preview.NEXT_PUBLIC_BUILD_DEPLOYMENT_ID,'dpl_Synthetic123456');
 const invalid=inspect({NODE_ENV:'production',VERCEL_ENV:'preview',VERCEL_DEPLOYMENT_ID:'dpl_bad/value'});
 assert.equal(invalid.NEXT_PUBLIC_BUILD_DEPLOYMENT_ID,'');assert.equal(invalid.NEXT_PUBLIC_BUILD_CONTEXT,'preview');
 assert.equal(inspect({NODE_ENV:'production'}).NEXT_PUBLIC_BUILD_CONTEXT,'unknown');
 assert.equal(inspect({NODE_ENV:'development'}).NEXT_PUBLIC_BUILD_CONTEXT,'local');
});

test('2.0 release note describes the approved user-visible capabilities',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.0.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/Team-scoped access/i.test(text)));
 assert.ok(note.en.some(text=>/Connected Outcomes/i.test(text)));
 assert.ok(note.en.some(text=>/Workflow Automation/i.test(text)));
 assert.ok(note.en.some(text=>/SCIM|Google Groups/i.test(text)));
});

test('2.0.1 current release identifies the operational hotfix in both languages',()=>{
 const note=releaseMetadata.releases[0];assert.equal(note.version,manifest.version);
 assert.ok(note.en.some(text=>/Scheduled automation.*authenticated/i.test(text)));
 assert.ok(note.en.some(text=>/Migration validation.*pending requests/i.test(text)));
 assert.equal(note.th.length,note.en.length);assert.ok(note.th.every(text=>text.trim().length>0));
});
