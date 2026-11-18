import {lstatSync,realpathSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {run} from 'node:test';
import {fileURLToPath} from 'node:url';
import {inspect} from 'node:util';
import {createNodeTestEventGate} from './ci-node-test-events.ts';

const samePath=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;

function selectFiles(root:string,args:string[]):string[]{
 if(args[0]!=='--files'||args.length<2)throw Error('A nonempty test file selection is required');
 const tests=join(root,'tests'),dir=lstatSync(tests);
 if(!dir.isDirectory()||dir.isSymbolicLink()||!samePath(realpathSync(tests),tests))throw Error('Invalid tests directory');
 const selected=args.slice(1),seen=new Set<string>();
 for(const file of selected){
  if(!/^tests\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:test|integration)\.ts$/.test(file))throw Error('Invalid selected test path');
  const key=file.toLowerCase();if(seen.has(key))throw Error('Duplicate selected test');seen.add(key);
  const absolute=resolve(root,file),stat=lstatSync(absolute);
  if(!stat.isFile()||stat.isSymbolicLink()||!samePath(realpathSync(absolute),absolute))throw Error('Invalid selected test file');
 }
 return selected;
}

async function main(){
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 if(!samePath(realpathSync(process.cwd()),realpathSync(root)))throw Error('CI test runner requires the candidate root as cwd');
 if(process.env.NODE_TEST_CONTEXT)throw Error('CI test runner requires a fresh process');
 const selected=selectFiles(root,process.argv.slice(2)),gate=createNodeTestEventGate(selected,root);
 const stream=run({files:selected.map(file=>resolve(root,file)),concurrency:true,isolation:'process',execArgv:['--experimental-strip-types']});
 for await(const event of stream){
  gate.observe(event);
  if(event.type==='test:stdout')process.stdout.write(event.data.message);
  else if(event.type==='test:stderr')process.stderr.write(event.data.message);
  else if(event.type==='test:pass')console.log('PASS '+event.data.name);
  else if(event.type==='test:fail')console.error('FAIL '+event.data.name+'\n'+inspect(event.data.details.error,{depth:5,colors:false}));
  else if(event.type==='test:diagnostic')console.log('# '+event.data.message);
 }
 const result=gate.finish();
 if(!result.pass){console.error('CI test event guard: '+result.reasons.join(', '));process.exitCode=1;}
}

main().catch(error=>{console.error(error instanceof Error?error.message:'CI test runner failed');process.exitCode=1;});
