import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseDocument} from 'yaml';

const actions=new Set(['actions/checkout@v4','actions/setup-node@v4','actions/upload-artifact@v4']);
const reject=(reason:string):never=>{throw new Error('CI_ARTIFACT_POLICY_REJECTED:'+reason);};
const asMap=(value:unknown):Map<unknown,unknown>=>{
 if(!(value instanceof Map))return reject('MAPPING_REQUIRED');
 return value;
};

/** Disallow merge keys, non-string keys and excessively complex documents. */
function inspectTree(value:unknown,depth=0,count={value:0}):void {
 if(depth>50||++count.value>20000)reject('YAML_COMPLEXITY');
 if(value instanceof Map){
  for(const [key,child] of value){
   if(typeof key!=='string'||key==='<<')reject('YAML_KEY_UNSUPPORTED');
   inspectTree(child,depth+1,count);
  }
 }else if(Array.isArray(value)){
  for(const child of value)inspectTree(child,depth+1,count);
 }else if(value!==null&&!['string','number','boolean'].includes(typeof value))reject('YAML_VALUE_UNSUPPORTED');
}

/**
 * Guard direct GitHub Actions artifact uploads. This cannot inspect arbitrary
 * shell commands or establish that an allowed file contains no secrets.
 */
export function assertCiArtifactAllowlist(workflowDirectory:string):void {
 let root:string|undefined;
 if(process.env.GITHUB_ACTIONS==='true'){
  if(!['push','pull_request'].includes(process.env.GITHUB_EVENT_NAME??''))reject('GITHUB_EVENT_UNSUPPORTED');
  const eventSha=process.env.GITHUB_SHA??'';
  if(!/^[a-f0-9]{40}$/i.test(eventSha))reject('CHECKOUT_EVENT_SHA_INVALID');
  const workflowSha=process.env.GITHUB_WORKFLOW_SHA??'';
  if(!/^[a-f0-9]{40}$/i.test(workflowSha))reject('WORKFLOW_SHA_INVALID');
  if(workflowSha.toLowerCase()!==eventSha.toLowerCase())reject('WORKFLOW_EVENT_MISMATCH');
  root=dirname(dirname(resolve(workflowDirectory)));
  const head=spawnSync('git',['-C',root,'rev-parse','--verify','HEAD^{commit}'],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024});
  if(head.status!==0||head.stdout.trim().toLowerCase()!==eventSha.toLowerCase())reject('CHECKOUT_EVENT_MISMATCH');
 }
 let filenames:string[];
 try{
  if(!lstatSync(workflowDirectory).isDirectory())reject('WORKFLOW_DIRECTORY_INVALID');
  filenames=readdirSync(workflowDirectory,{withFileTypes:true})
   .filter(entry=>/\.ya?ml$/i.test(entry.name))
   .map(entry=>{if(!entry.isFile())reject('WORKFLOW_FILE_INVALID');return entry.name;}).sort();
 }catch(error){
  if(error instanceof Error&&error.message.startsWith('CI_ARTIFACT_POLICY_REJECTED:'))throw error;
  return reject('WORKFLOW_DIRECTORY_UNREADABLE');
 }
 if(!filenames.includes('verify.yml')||filenames.length>50)reject('WORKFLOW_SET_INVALID');
 if(root){
  try{
   const tree=spawnSync('git',['-C',root,'ls-tree','-r','-z','--name-only','HEAD','--','.github/workflows'],{timeout:15000,maxBuffer:1024*1024});
   if(tree.status!==0)reject('WORKFLOW_TREE_UNAVAILABLE');
   const prefix='.github/workflows/';
   const tracked=new TextDecoder('utf-8',{fatal:true}).decode(tree.stdout).split('\0')
    .filter(path=>path.startsWith(prefix)&&!path.slice(prefix.length).includes('/')&&/\.ya?ml$/i.test(path))
    .map(path=>path.slice(prefix.length)).sort();
   if(JSON.stringify(tracked)!==JSON.stringify(filenames))reject('WORKFLOW_TREE_MISMATCH');
   for(const filename of filenames){
    const full=join(workflowDirectory,filename);
    if(lstatSync(full).size>256*1024)reject('WORKFLOW_TOO_LARGE');
    const blob=spawnSync('git',['-C',root,'show','HEAD:'+prefix+filename],{timeout:15000,maxBuffer:256*1024+1024});
    if(blob.status!==0||!readFileSync(full).equals(blob.stdout))reject('WORKFLOW_BYTES_MISMATCH');
   }
  }catch(error){
   if(error instanceof Error&&error.message.startsWith('CI_ARTIFACT_POLICY_REJECTED:'))throw error;
   reject('WORKFLOW_CHECKOUT_UNVERIFIED');
  }
 }
 let uploads=0;
 for(const filename of filenames){
  try{
   const full=join(workflowDirectory,filename);
   if(lstatSync(full).size>256*1024)reject('WORKFLOW_TOO_LARGE');
   const document=parseDocument(readFileSync(full,'utf8'),{version:'1.2',schema:'core',uniqueKeys:true,strict:true,merge:false});
   if(document.errors.length||document.warnings.length)reject('YAML_INVALID');
   if(document.directives?.yaml.version!=='1.2')reject('YAML_VERSION_UNSUPPORTED');
   const workflow=document.toJS({mapAsMap:true,maxAliasCount:0}) as unknown;
   inspectTree(workflow);
   const jobs=asMap(asMap(workflow).get('jobs'));
   if(!jobs.size)reject('JOBS_MISSING');
   for(const jobValue of jobs.values()){
    const job=asMap(jobValue);
    if(job.has('uses'))reject('REUSABLE_WORKFLOW_UNSUPPORTED');
    const steps=job.get('steps');
    if(!Array.isArray(steps)||!steps.length)return reject('STEPS_INVALID');
    for(const stepValue of steps){
     const step=asMap(stepValue);
     if(!step.has('uses')){
      const command=step.get('run');
      if(typeof command!=='string'||!command.trim())reject('STEP_UNSUPPORTED');
      continue;
     }
     const action=step.get('uses');
     if(typeof action!=='string'||!actions.has(action)||step.has('run'))reject('ACTION_UNSUPPORTED');
     if(action==='actions/upload-artifact@v4'){
      uploads++;
      const input=asMap(step.get('with'));
      if(filename!=='verify.yml'||step.get('if')!=='always()'||input.size!==4
       ||input.get('name')!=='ci-release-evidence-attempt-${{ github.run_attempt }}'
       ||input.get('path')!=='release-evidence.ci.json'
       ||input.get('if-no-files-found')!=='error'||input.get('retention-days')!==14)
       reject('UPLOAD_NOT_ALLOWLISTED');
     }
    }
   }
  }catch(error){
   if(error instanceof Error&&error.message.startsWith('CI_ARTIFACT_POLICY_REJECTED:'))throw error;
   reject('WORKFLOW_UNREADABLE_OR_INVALID');
  }
 }
 if(uploads!==1)reject('UPLOAD_COUNT_INVALID');
}
