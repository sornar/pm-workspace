import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {ESLint} from 'eslint';

test('BAU hooks capture cleanup ref values without stale effect closures',async()=>{
 const eslint=new ESLint({cwd:resolve('.'),overrideConfigFile:resolve('eslint.config.mjs')});
 const [result]=await eslint.lintFiles([resolve('src/components/workspace/recurring-bau-hooks.ts')]);
 const warnings=result.messages.filter(message=>message.ruleId==='react-hooks/exhaustive-deps');
 assert.deepEqual(warnings.map(message=>`${message.line}: ${message.message}`),[]);
});
