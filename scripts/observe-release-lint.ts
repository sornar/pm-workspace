import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const allowed=new Set(['PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMDRIVE']);
for(const key of Object.keys(process.env))if(!allowed.has(key.toUpperCase()))delete process.env[key];
const unverified=(reason:string)=>({schema:'smartkpi.lint-observation.v1',status:'UNVERIFIED',lint:null,evidence:null,reasons:[reason]});
const inside=(root:string,target:string)=>{const path=relative(root,target);return path===''||(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep));};
function inputPolicy(path:string):{data:unknown;sha256:string} {
 const stat=lstatSync(path);if(!stat.isFile())throw new Error('CLI_INPUT_INVALID');if(stat.size>64*1024)throw new Error('CLI_POLICY_TOO_LARGE');
 const fd=openSync(path,'r');
 try{
  const opened=fstatSync(fd);if(!opened.isFile()||opened.size!==stat.size)throw new Error('CLI_INPUT_INVALID');
  const bytes=Buffer.alloc(opened.size);let offset=0;
  while(offset<bytes.length){const n=readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw new Error('CLI_INPUT_INVALID');offset+=n;}
  if(readSync(fd,Buffer.alloc(1),0,1,bytes.length)!==0)throw new Error('CLI_INPUT_INVALID');
  return {data:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown,sha256:createHash('sha256').update(bytes).digest('hex')};
 }finally{closeSync(fd);}
}
async function main(){
 const args=process.argv.slice(2);if(args.length!==6)throw new Error('CLI_INPUT_INVALID');
 const values=new Map<string,string>();
 for(let i=0;i<args.length;i+=2){
  if(!['--policy','--baseline','--candidate'].includes(args[i])||values.has(args[i])||!isAbsolute(args[i+1]))throw new Error('CLI_INPUT_INVALID');
  values.set(args[i],args[i+1]);
 }
 const policyPath=realpathSync(values.get('--policy')!),baseline=realpathSync(values.get('--baseline')!),candidate=realpathSync(values.get('--candidate')!);
 const collectorRoot=realpathSync(resolve(dirname(fileURLToPath(import.meta.url)),'..'));
 if(inside(collectorRoot,policyPath)||inside(baseline,policyPath)||inside(candidate,policyPath))throw new Error('CLI_POLICY_PATH_INVALID');
 if(inside(collectorRoot,baseline)||inside(baseline,collectorRoot)||inside(collectorRoot,candidate)||inside(candidate,collectorRoot))throw new Error('CLI_INPUT_INVALID');
 const input=inputPolicy(policyPath);
 const {parseLintPolicy,observeReleaseLint,createLocalReadOnlyAdapters}=await import('../server/release-lint-observation.ts');
 const policy=parseLintPolicy(input.data);
 const adapters=createLocalReadOnlyAdapters({collectorRoot,configPath:resolve(collectorRoot,'eslint.config.mjs'),configSha256:policy.configSha256,lockfileSha256:policy.lockfileSha256,
  ...(policy.schema==='smartkpi.lint-observation-policy.v2'?{browserProfileSourceSha256:policy.browserProfileSourceSha256,browserProfileSha256:policy.browserProfileSha256}:{})});
 const report=await observeReleaseLint(policy,{baseline,candidate},adapters);
 const reasons=[...new Set([...report.reasons,'HOST_IDENTITY_UNVERIFIED'])];
 return {...report,policyFileSha256:input.sha256,status:'UNVERIFIED' as const,evidence:null,reasons};
}
try{
 const output=JSON.stringify(await main());
 console.log(Buffer.byteLength(output,'utf8')<=1024*1024?output:JSON.stringify(unverified('OUTPUT_TOO_LARGE')));
}catch(error){
 const codes=['CLI_POLICY_TOO_LARGE','CLI_POLICY_PATH_INVALID'];
 console.log(JSON.stringify(unverified(error instanceof Error&&codes.includes(error.message)?error.message:'CLI_INPUT_INVALID')));
}
process.exitCode=1;
