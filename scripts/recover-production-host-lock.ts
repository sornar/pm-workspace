import {lstatSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {need,readAuthorizedPayload,sha256,utc} from '../server/production-host.ts';
import {external,hostConfig,json} from './operate-production-release.ts';

type Scope={releaseId:string;lockedOperation:string};
type Lock={schema:string;hostname:string;process:number;releaseId:string;operation:string;startedAt:string;nonce:string};

export function verifyDeadLock(raw:Buffer,scope:Scope,expectedHostname:string,probe=(pid:number)=>process.kill(pid,0)){
 const lock=JSON.parse(raw.toString('utf8')) as Lock;
 need(lock.schema==='smartkpi.production-host-lock.v1'&&lock.hostname===expectedHostname&&Number.isSafeInteger(lock.process)&&lock.process>0&&
  lock.releaseId===scope.releaseId&&lock.operation===scope.lockedOperation&&utc(lock.startedAt)&&Date.parse(lock.startedAt)<=Date.now()&&
  /^[a-f0-9]{32}$/.test(lock.nonce),'PRODUCTION_HOST_DEAD_LOCK_SCOPE_INVALID');
 try{probe(lock.process);}catch(error){
  need((error as NodeJS.ErrnoException)?.code==='ESRCH','PRODUCTION_HOST_LOCK_OWNER_STATE_UNKNOWN');
  return lock;
 }
 throw new Error('PRODUCTION_HOST_LOCK_OWNER_STILL_ALIVE');
}

function readLock(path:string){
 const file=lstatSync(path);
 need(file.isFile()&&file.size>0&&file.size<4096,'PRODUCTION_HOST_LOCK_FILE_INVALID');
 return readFileSync(path);
}

function main(args:string[]){
 const [action,path,...extra]=args;
 need(extra.length===0&&((action==='inspect'&&!path)||(action==='archive'&&path)), 'PRODUCTION_HOST_LOCK_COMMAND_INVALID');
 const host=hostConfig(),directory=external(host.stateDirectory),lockPath=join(directory,'production-release-host.lock');
 const raw=readLock(lockPath),lockSha256=sha256(raw);
 if(action==='inspect'){
  const lock=JSON.parse(raw.toString('utf8')) as Lock;
  return {status:'LOCK_IDENTIFIED',lockSha256,releaseId:lock.releaseId,operation:lock.operation,startedAt:lock.startedAt};
 }
 const {payload}=readAuthorizedPayload(json(external(path)),host.authorities);
 const permit=payload as Scope&{schema:string;operation:string;project:string;lockSha256:string;approvalReference:string;startsAt:string;expiresAt:string};
 const now=Date.now();
 need(permit.schema==='smartkpi.production-host-lock-recovery.v1'&&permit.operation==='recover-lock'&&permit.project===host.provider.project&&
  permit.lockSha256===lockSha256&&/^[a-f0-9]{8,32}$/.test(permit.releaseId)&&typeof permit.approvalReference==='string'&&permit.approvalReference.length>0&&
  utc(permit.startsAt)&&utc(permit.expiresAt)&&Date.parse(permit.startsAt)<=now&&Date.parse(permit.expiresAt)>now,
 'PRODUCTION_HOST_EXACT_LOCK_RECOVERY_AUTHORIZATION_REQUIRED');
 const dead=verifyDeadLock(raw,permit,hostname());
 // The exclusive archive name claims recovery for these exact bytes. A second operator cannot remove an intervening lock.
 const archive=join(directory,`production-release-host-dead-${lockSha256}.json`);
 writeFileSync(archive,raw,{flag:'wx',flush:true,mode:0o600});
 need(sha256(readLock(lockPath))===lockSha256&&sha256(readLock(archive))===lockSha256,'PRODUCTION_HOST_LOCK_CHANGED_DURING_RECOVERY');
 verifyDeadLock(raw,permit,hostname());
 unlinkSync(lockPath);
 return {status:'DEAD_LOCK_ARCHIVED_INTENT_RETAINED',lockSha256,releaseId:dead.releaseId,operation:dead.operation};
}

if(process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))){
 try{console.log(JSON.stringify(main(process.argv.slice(2))));}catch(error){
  const code=error instanceof Error&&/^PRODUCTION_HOST_[A-Z_]+$/.test(error.message)?error.message:'PRODUCTION_HOST_LOCK_RECOVERY_REFUSED';
  console.error(JSON.stringify({status:'BLOCKED',code}));
  process.exitCode=1;
 }
}
