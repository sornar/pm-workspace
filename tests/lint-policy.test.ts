import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ESLint} from 'eslint';

const root=resolve('.');
const config=resolve(root,'eslint.config.mjs');

test('lint policy keeps legacy debt visible while correctness findings fail',async()=>{
 await assert.doesNotReject(()=>access(config),'eslint.config.mjs must exist before the lint gate is enabled');
 const eslint=new ESLint({cwd:root,overrideConfigFile:config});
 const [result]=await eslint.lintText("function debt(value:any){ let unused=value; return 1; }\ntry{}finally{throw new Error('cleanup');}\n",{filePath:resolve(root,'src/qa1-lint-negative.ts')});
 const severity=(rule:string)=>result.messages.find(message=>message.ruleId===rule)?.severity;
 assert.equal(severity('@typescript-eslint/no-explicit-any'),1);
 assert.equal(severity('@typescript-eslint/no-unused-vars'),1);
 assert.equal(severity('no-unsafe-finally'),2);
});

test('verify workflow runs lint before typecheck and build',async()=>{
 const workflow=await readFile(resolve(root,'.github/workflows/verify.yml'),'utf8');
 const lint=workflow.indexOf('- run: npm run lint');
 const typecheck=workflow.indexOf('- run: npm run typecheck');
 const build=workflow.indexOf('- run: npm run build');
 assert.ok(lint>=0,'verify workflow must run npm run lint');
 assert.ok(typecheck>=0&&build>=0&&lint<typecheck&&lint<build,'lint must run before typecheck/build');
});

test('Governance, Login and Task Editor hooks track all reactive dependencies',async()=>{
 const eslint=new ESLint({cwd:root,overrideConfigFile:config});
 const files=['governance','login','task-editor'].map(name=>resolve(root,`src/components/workspace/${name}.tsx`));
 const results=await eslint.lintFiles(files);
 const missing=results.flatMap(result=>result.messages.filter(message=>message.ruleId==='react-hooks/exhaustive-deps').map(message=>`${result.filePath}:${message.line} ${message.message}`));
 assert.deepEqual(missing,[]);
});
