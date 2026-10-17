import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {ESLint} from 'eslint';

const root=resolve('.');

test('FTE Requests member options and actor-scoped plans use complete hook dependencies',async()=>{
 const eslint=new ESLint({cwd:root,overrideConfigFile:resolve(root,'eslint.config.mjs')});
 const results=await eslint.lintFiles([resolve(root,'src/components/workspace/fte-reviews.tsx')]);
 const missing=results.flatMap(result=>result.messages.filter(message=>message.ruleId==='react-hooks/exhaustive-deps').map(message=>`${message.line}:${message.column} ${message.message}`));
 assert.deepEqual(missing,[],'FTE hooks must react to every member/actor dependency');
});
