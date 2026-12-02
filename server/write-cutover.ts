import {createHmac} from 'node:crypto';
import {Pool,type PoolClient} from 'pg';
import {DomainError,fail} from '../src/domain/validation.ts';
import {supabaseTls} from './supabase-tls.ts';

export type InternalWriteLane='auth'|'scim'|'limiter'|'google_groups'|'automation';
export interface InternalJobContext {secret:string;requestId:string;}
export type KpiWriteLane='classic'|'period'|'workspace'|'bau'|InternalWriteLane;
export interface KpiWriteIntent {
 lane:KpiWriteLane;
 actorId:string;
 requestId:string;
 digest:string;
}
export type CutoverAdmission='reserved'|'held'|'conflict'|'committed';
export interface CutoverRejection {
 status?:'rejected';
 operation?:string;
 scheduleId?:string;
 teamId?:string;
 authorityHash?:string;
}
export interface CutoverRecovery extends Omit<CutoverRejection,'status'> {principalHash:string;}
export interface WriteCutover {
 reserve(intent:KpiWriteIntent,recovery?:CutoverRecovery):Promise<CutoverAdmission>;
 reject?(intent:KpiWriteIntent,recoveryAllowed?:boolean):Promise<void>;
 missingOutcomeHeld(lane:KpiWriteLane,actorId:string,requestId:string):Promise<boolean>;
 recoverRejected?(lane:'workspace'|'bau',actorId:string,requestId:string,principalHash:string,digest?:string):Promise<CutoverRejection|null>;
 isWorkspaceReceipt?(actorId:string,requestId:string,digest:string):Promise<boolean>;
}

export function holdCutover():never {
 fail('WRITE_CUTOVER_HELD','This write outcome is temporarily unavailable.',503);
}

export function knownCutoverRejection():never {
 const error=new DomainError('WRITE_CUTOVER_REJECTED','ยืนยันว่าคำขอเดิมไม่ได้บันทึก สามารถส่งการเปลี่ยนแปลงเป็นคำขอใหม่ได้',409);
 throw Object.assign(error,{outcome:'not_committed'});
}

export function cutoverRecoveryPrincipal(secret:string,actorId:string,subject:string,authority=''):string {
 return createHmac('sha256',secret).update(JSON.stringify(['pm-cutover-recovery-v1',actorId,subject,authority])).digest('hex');
}

export function isInternalWriteLane(lane:KpiWriteLane):lane is InternalWriteLane {
 return lane==='auth'||lane==='scim'||lane==='limiter'||lane==='google_groups'||lane==='automation';
}

// These server-generated phases intentionally have no caller retry key or identity data.
export async function reserveInternalWrite(control:WriteCutover|undefined,secret:string,lane:InternalWriteLane,phase:string,requestId:string):Promise<KpiWriteIntent|undefined> {
 if(!control)return undefined;
 const fingerprint=(parts:string[])=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex');
 const intent={lane,actorId:fingerprint(['cutover-internal-actor',lane,phase]),requestId:requestId+'.'+phase,
  digest:fingerprint(['cutover-internal-intent',lane,phase,requestId])};
 if(await control.reserve(intent)!=='reserved')holdCutover();
 return intent;
}

function argumentsFor(scope:string,intent:KpiWriteIntent) {
 return [scope,intent.lane,intent.actorId,intent.requestId,intent.digest];
}

export class PostgresWriteCutover implements WriteCutover {
 private readonly ingress:Pick<Pool,'query'>;
 private readonly writer:Pick<Pool,'query'>;
 private readonly scope:string;
 constructor(ingress:Pick<Pool,'query'>,writer:Pick<Pool,'query'>,scope:string){this.ingress=ingress;this.writer=writer;this.scope=scope;}
 async reserve(intent:KpiWriteIntent,recovery?:CutoverRecovery):Promise<CutoverAdmission> {
  try {
   const parameters=argumentsFor(this.scope,intent);
   const {rows}=recovery
    ?await this.ingress.query('select pm_cutover.reserve_recoverable($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as decision',
     [...parameters,recovery.principalHash,recovery.operation??null,recovery.scheduleId??null,recovery.teamId??null,recovery.authorityHash??null])
    :await this.ingress.query('select pm_cutover.reserve($1,$2,$3,$4,$5) as decision',parameters);
   const decision=rows[0]?.decision;
   if(decision==='reserved'||decision==='held'||decision==='conflict'||decision==='committed')return decision;
  }catch{
   // An interrupted connection may have committed the reservation.
  }
  return 'held';
 }
 async missingOutcomeHeld(lane:KpiWriteLane,actorId:string,requestId:string):Promise<boolean> {
  try {
   const {rows}=await this.writer.query('select pm_cutover.missing_outcome_held($1,$2,$3,$4) as held',[this.scope,lane,actorId,requestId]);
   return rows[0]?.held!==false;
  }catch{
   return true;
  }
 }
 async reject(intent:KpiWriteIntent,recoveryAllowed=true):Promise<void> {
  const parameters=argumentsFor(this.scope,intent);
  if(recoveryAllowed)await this.ingress.query('select pm_cutover.reject($1,$2,$3,$4,$5)',parameters);
  else await this.ingress.query('select pm_cutover.reject($1,$2,$3,$4,$5,$6)',[...parameters,false]);
 }
 async recoverRejected(lane:'workspace'|'bau',actorId:string,requestId:string,principalHash:string,digest?:string):Promise<CutoverRejection|null> {
  try {
   const {rows}=await this.writer.query('select pm_cutover.recover_rejection($1,$2,$3,$4,$5,$6) as entry',
    [this.scope,lane,actorId,requestId,principalHash,digest??null]);
   const entry=rows[0]?.entry;
   if(entry?.status!=='rejected')return null;
   if(lane==='workspace')return {status:'rejected'};
   if(typeof entry.operation==='string'&&typeof entry.scheduleId==='string'&&typeof entry.teamId==='string'){
    if(entry.operation==='CONFIRM'){
     if(typeof entry.authorityHash!=='string'||!/^[a-f0-9]{64}$/.test(entry.authorityHash))return null;
     return {status:'rejected',operation:entry.operation,scheduleId:entry.scheduleId,teamId:entry.teamId,authorityHash:entry.authorityHash};
    }
    return {status:'rejected',operation:entry.operation,scheduleId:entry.scheduleId,teamId:entry.teamId};
   }
  }catch{
   // An unavailable read cannot prove rejection.
  }
  return null;
 }
 async isWorkspaceReceipt(actorId:string,requestId:string,digest:string):Promise<boolean>{
  try {
   const {rows}=await this.writer.query('select pm_cutover.workspace_receipt_proven($1,$2,$3,$4) as proven',
    [this.scope,actorId,requestId,digest]);
   return rows[0]?.proven===true;
  }catch{return false;}
 }
}

export function postgresWriteCutover(url:string,scope:string):(writer:Pool)=>WriteCutover {
 const pool=new Pool({connectionString:url,ssl:supabaseTls(),max:1,idleTimeoutMillis:1000,
  connectionTimeoutMillis:10000,query_timeout:15000,statement_timeout:12000,application_name:'pm-cutover-ingress'});
 pool.on('error',()=>{});
 return writer=>new PostgresWriteCutover(pool,writer,scope);
}

export async function claimCutover(client:Pick<PoolClient,'query'>,scope:string,intent:KpiWriteIntent):Promise<void> {
 try {
  await client.query('select pm_cutover.claim($1,$2,$3,$4,$5)',argumentsFor(scope,intent));
 }catch{
  holdCutover();
 }
}

export async function completeInternalCutover(client:Pick<PoolClient,'query'>,scope:string,intent:KpiWriteIntent):Promise<void> {
 try {
  await client.query('select pm_cutover.complete_internal($1,$2,$3,$4,$5)',argumentsFor(scope,intent));
 }catch{
  holdCutover();
 }
}

/** Only call with an error from a positively acknowledged rollback before any COMMIT. */
export async function noteCutoverRejection(cutover:WriteCutover|undefined,intent:KpiWriteIntent|undefined,error:unknown):Promise<void> {
 if(!intent||!(error instanceof DomainError)||error.status<400||error.status>=500)return;
 // If the rejection is lost or cutoff already won, keep the admission unresolved.
 if(error.status===401||error.status===403)await cutover?.reject?.(intent,false).catch(()=>{});
 else await cutover?.reject?.(intent).catch(()=>{});
}
