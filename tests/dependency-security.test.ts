import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

function atLeast(version:string,floor:readonly [number,number,number]){
 assert.match(version,/^\d+\.\d+\.\d+$/,'security floors require a stable release');
 const parts=version.split('.').map(Number);
 for(let i=0;i<3;i++){if(parts[i]!==floor[i])return parts[i]>floor[i];}
 return true;
}

test('installed and locked Next meet the patched 16.4.1 security floor',async()=>{
 const manifest=JSON.parse(await readFile(resolve('package.json'),'utf8')) as {dependencies:{next:string}};
 const installed=JSON.parse(await readFile(resolve('node_modules/next/package.json'),'utf8')) as {version:string};
 const lock=JSON.parse(await readFile(resolve('package-lock.json'),'utf8')) as {packages:Record<string,{version?:string;dependencies?:{next:string}}>};
 assert.ok(atLeast(installed.version,[16,4,1]),`Next ${installed.version} is below the patched 16.4.1 floor`);
 assert.equal(installed.version,manifest.dependencies.next);
 assert.equal(lock.packages['node_modules/next'].version,installed.version);
 assert.equal(lock.packages[''].dependencies?.next,manifest.dependencies.next);
});

test('installed and all locked Zod copies meet the patched 4.6.6 security floor',async()=>{
 const installed=JSON.parse(await readFile(resolve('node_modules/zod/package.json'),'utf8')) as {version:string};
 const lock=JSON.parse(await readFile(resolve('package-lock.json'),'utf8')) as {packages:Record<string,{version?:string}>};
 const copies=Object.entries(lock.packages).filter(([name])=>name.endsWith('node_modules/zod'));
 assert.ok(copies.length>0,'the existing transitive Zod dependency must be checked');
 assert.ok(atLeast(installed.version,[4,6,6]),`Zod ${installed.version} is below the patched 4.6.6 floor`);
 for(const [name,entry] of copies)assert.ok(atLeast(entry.version??'',[4,6,6]),`${name} ${entry.version} is below the patched 4.6.6 floor`);
});

test('installed sharp is at or above the patched 0.35.5 security floor',async()=>{
 const sharp=JSON.parse(await readFile(resolve('node_modules/sharp/package.json'),'utf8')) as {version:string};
 const [major,minor,patch]=sharp.version.split('.').map(Number);
 assert.ok(major>0||minor>35||(minor===35&&patch>=5),`sharp ${sharp.version} is below the patched 0.35.5 floor`);
});
