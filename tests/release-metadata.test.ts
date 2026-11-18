import test from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../package.json' with {type:'json'};
import {releaseMetadata} from '../src/lib/release.ts';

test('release metadata uses package semantic version and local build fallback',()=>{
 assert.equal(manifest.version,'2.0.0');
 assert.equal(releaseMetadata.version,manifest.version);
 assert.equal(releaseMetadata.summary,'Multi-team Platform');
 assert.ok(releaseMetadata.commit);
});

test('2.0 release note describes the approved user-visible capabilities',()=>{
 const note=releaseMetadata.releases.find(row=>row.version==='2.0.0');
 assert.ok(note);
 assert.ok(note.en.some(text=>/Team-scoped access/i.test(text)));
 assert.ok(note.en.some(text=>/Connected Outcomes/i.test(text)));
 assert.ok(note.en.some(text=>/Workflow Automation/i.test(text)));
 assert.ok(note.en.some(text=>/SCIM|Google Groups/i.test(text)));
});
