import {randomUUID} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import type {IntegrationEndpoint,WebhookOutboxItem} from '../src/domain/automation-model.ts';
import {automationStateFromTables} from './automation-tables.ts';
import {holdCutover,type KpiWriteIntent} from './write-cutover.ts';

export interface GuardedOutboxLease {
 eventId:string;
 row:WebhookOutboxItem;
 endpoint:IntegrationEndpoint|null;
 leaseToken:string;
}

export interface OutboxFinish {
 kind:'delivered'|'unknown'|'retry'|'dead';
 status:number|null;
 code:string|null;
 retryAt:string|null;
}

export interface GuardedOutbox {
 lease(parent:KpiWriteIntent,ttlMs:number):Promise<GuardedOutboxLease|null>;
 handoff<T>(lease:GuardedOutboxLease,begin:()=>Promise<T>):Promise<{dispatchId:string;completion:Promise<PromiseSettledResult<T>>}>;
 finish(eventId:string,permitId:string,finish:OutboxFinish):Promise<OutboxFinish['kind']>;
}

interface LeaseResult {
 event_id:string;
 outbox_row:Record<string,unknown>;
 endpoint_row:Record<string,unknown>|null;
}

/** Uses the deployment's enrolled Workspace connection. No transaction waits for a remote reply. */
export class PostgresGuardedOutbox implements GuardedOutbox {
 private readonly writer:Pick<Pool,'connect'>;
 private readonly scope:string;

 constructor(writer:Pick<Pool,'connect'>,scope:string){this.writer=writer;this.scope=scope;}

 private async transaction<T>(work:(client:PoolClient,assertConnected:()=>void)=>Promise<T>):Promise<T>{
  const client=await this.writer.connect().catch(()=>holdCutover());
  let discard=false,disconnected=false;
  const disconnectedNow=()=>{disconnected=true;};
  const assertConnected=()=>{if(disconnected)holdCutover();};
  client.on('error',disconnectedNow);
  client.on('end',disconnectedNow);
  try{
   await client.query('begin');
   await client.query("set local lock_timeout='5s'");
   await client.query("set local statement_timeout='15s'");
   const result=await work(client,assertConnected);
   assertConnected();
   if((await client.query('commit')).command!=='COMMIT')holdCutover();
   return result;
  }catch{
   discard=(await client.query('rollback').catch(()=>null))?.command!=='ROLLBACK';
   return holdCutover();
  }finally{
   client.removeListener('error',disconnectedNow);
   client.removeListener('end',disconnectedNow);
   client.release(discard||disconnected);
  }
 }

 async lease(parent:KpiWriteIntent,ttlMs:number):Promise<GuardedOutboxLease|null>{
  if(parent.lane!=='automation')holdCutover();
  const leaseToken=randomUUID();
  return this.transaction(async client=>{
   const {rows}=await client.query<LeaseResult>('select * from pm_cutover.lease_outbox($1,$2,$3,$4,$5,$6)',
    [this.scope,parent.actorId,parent.requestId,parent.digest,leaseToken,ttlMs]);
   if(!rows.length)return null;
   const lease=rows[0];
   if(rows.length!==1||lease.outbox_row?.scope!==this.scope||lease.endpoint_row&&lease.endpoint_row.scope!==this.scope)holdCutover();
   const decoded=automationStateFromTables({pm_webhook_outbox:[lease.outbox_row],
    pm_integration_endpoints:lease.endpoint_row?[lease.endpoint_row]:[]});
   const row=decoded.outbox[0],endpoint=decoded.endpoints[0]??null;
   if(row.status!=='PENDING'||row.payload.id!==lease.event_id||endpoint&&endpoint.id!==row.endpointId)holdCutover();
   return {eventId:lease.event_id,row,endpoint,leaseToken};
  });
 }

 async handoff<T>(lease:GuardedOutboxLease,begin:()=>Promise<T>):Promise<{dispatchId:string;completion:Promise<PromiseSettledResult<T>>}>{
  const dispatchId=randomUUID();
  await this.transaction(async client=>{
   const result=await client.query('select pm_cutover.arm_outbox($1,$2,$3,$4) as allowed',
    [this.scope,lease.eventId,lease.leaseToken,dispatchId]);
   if(result.rows[0]?.allowed!==true)holdCutover();
  });
  return this.transaction(async(client,assertConnected)=>{
   const result=await client.query('select pm_cutover.begin_outbox($1,$2,$3) as allowed',[this.scope,lease.eventId,dispatchId]);
   if(result.rows[0]?.allowed!==true)holdCutover();
   assertConnected();
   // Invoke the sender while the cutoff latch is held, without waiting for the receiver.
   let completion:Promise<PromiseSettledResult<T>>;
   try{
    completion=begin().then<PromiseSettledResult<T>,PromiseSettledResult<T>>(
     value=>({status:'fulfilled',value}),reason=>({status:'rejected',reason}));
   }catch(reason){completion=Promise.resolve({status:'rejected',reason});}
   return {dispatchId,completion};
  });
 }

 async finish(eventId:string,permitId:string,finish:OutboxFinish):Promise<OutboxFinish['kind']>{
  return this.transaction(async client=>{
   const result=await client.query('select pm_cutover.finish_outbox($1,$2,$3,$4,$5,$6,$7) as outcome',
    [this.scope,eventId,permitId,finish.kind,finish.status,finish.code,finish.retryAt]);
   const outcome=result.rows[0]?.outcome;
   if(outcome==='delivered'||outcome==='unknown'||outcome==='retry'||outcome==='dead')return outcome;
   holdCutover();
  });
 }
}
