import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

test('installed sharp is at or above the patched 0.35.5 security floor',async()=>{
 const sharp=JSON.parse(await readFile(resolve('node_modules/sharp/package.json'),'utf8')) as {version:string};
 const [major,minor,patch]=sharp.version.split('.').map(Number);
 assert.ok(major>0||minor>35||(minor===35&&patch>=5),`sharp ${sharp.version} is below the patched 0.35.5 floor`);
});
