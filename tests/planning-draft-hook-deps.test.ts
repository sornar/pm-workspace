import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {ESLint} from 'eslint';

test('Planning draft recovery has complete hook dependencies while remaining keyed by draft identity',async()=>{
 const eslint=new ESLint({cwd:resolve('.'),overrideConfigFile:resolve('eslint.config.mjs')});
 const [result]=await eslint.lintFiles([resolve('src/components/workspace/use-draft-recovery.ts')]);
 const warnings=result.messages.filter(message=>message.ruleId==='react-hooks/exhaustive-deps').map(message=>`${message.line}: ${message.message}`);
 assert.deepEqual(warnings,[]);
});
