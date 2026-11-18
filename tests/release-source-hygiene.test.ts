import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';

test('release keeps the environment template selectable and private environments ignored',()=>{
 for(const [path,ignored] of [['.env.example',false],['.env',true],['.env.local',true],['.env.production',true]] as const){
  const result=spawnSync('git',['check-ignore','--no-index','--quiet','--',path],{encoding:'utf8'});
  assert.ifError(result.error);
  assert.equal(result.status,ignored?0:1,`Unexpected publication eligibility for ${path}`);
 }
});

test('member email examples use a reserved domain in both languages and translation sources',async()=>{
 const files=['src/components/workspace/settings.tsx','src/lib/i18n/en.json','src/lib/i18n/source-strings.json','src/lib/i18n/english-lines.txt'];
 for(const path of files){
  const source=await readFile(path,'utf8');
  const emails=source.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)??[];
  assert.ok(emails.length>0,`Missing email example in ${path}`);
  assert.ok(emails.every(email=>email.endsWith('@example.invalid')),`Non-reserved email example in ${path}`);
 }
});
