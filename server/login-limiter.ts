import {createHmac} from 'node:crypto';
import {isIP} from 'node:net';
import type {IncomingMessage} from 'node:http';
import {Client,type Pool} from 'pg';
import {supabaseTls} from './supabase-tls.ts';
import {validateControlUrl} from './supabase-control.ts';
import {fail} from '../src/domain/validation.ts';
import {claimCutover,completeInternalCutover,holdCutover,type KpiWriteIntent,type WriteCutover} from './write-cutover.ts';
export interface LoginBucket {key:string;limit:number;}
export interface LoginLimiter {consume(buckets:LoginBucket[],intent?:KpiWriteIntent):Promise<void>;}
const denied=()=>fail('RATE_LIMIT','Too many sign-in attempts. Please wait a minute.',429);
const overLimit=(rows:Array<{bucket:string;hits:number}>,buckets:LoginBucket[])=>
 rows.some(row=>row.hits>buckets.find(bucket=>bucket.key===row.bucket)!.limit);
export function loginBucket(secret:string,dimension:string,value:string,limit:number):LoginBucket {
 return {key:createHmac('sha256',secret).update(dimension+':'+value).digest('hex'),limit};
}
export function callerAddress(req:IncomingMessage,vercel=false):string {
 // Vercel replaces this header at its ingress; do not trust it on direct Node hosts.
 // https://vercel.com/docs/headers/request-headers
 const header=req.headers['x-forwarded-for'];const forwarded=typeof header==='string'?header.split(',')[0].trim():'';
 return vercel&&isIP(forwarded)?forwarded:req.socket.remoteAddress??'unknown';
}
export class MemoryLoginLimiter implements LoginLimiter {
 private buckets=new Map<string,{window:number;hits:number}>();private now:()=>number;
 constructor(now=Date.now){this.now=now;}
 async consume(buckets:LoginBucket[],intent?:KpiWriteIntent):Promise<void>{
  if(intent)holdCutover();
  const window=Math.floor(this.now()/60000);for(const [key,row] of this.buckets)if(row.window!==window)this.buckets.delete(key);
  let blocked=false;for(const bucket of buckets){const row=this.buckets.get(bucket.key)??{window,hits:0};row.hits++;this.buckets.set(bucket.key,row);if(row.hits>bucket.limit)blocked=true;}
  if(this.buckets.size>10000||blocked)denied();
 }
}
export class PostgresLoginLimiter implements LoginLimiter {
 private readonly url:string;
 private readonly pool?:Pool;
 private readonly cutover?:{scope:string;control:WriteCutover};
 constructor(url:string,pool?:Pool,cutover?:{scope:string;control:WriteCutover}){
  validateControlUrl(url);this.url=url;this.pool=pool;this.cutover=cutover;
 }
 async consume(buckets:LoginBucket[],intent?:KpiWriteIntent):Promise<void>{
  if(this.cutover||intent){
   if(!this.cutover||!this.pool||intent?.lane!=='limiter')holdCutover();
   const {scope}=this.cutover;
   const client=await this.pool.connect().catch(()=>holdCutover());
   let blocked=false,discard=false;
   try{
    await client.query('begin');
    await claimCutover(client,scope,intent);
    const result=await client.query<{bucket:string;hits:number}>('select bucket,hits from pm_cutover.consume_limiter($1,$2::jsonb)',[scope,JSON.stringify(buckets)]);
    if(result.rows.length!==buckets.length)holdCutover();
    blocked=overLimit(result.rows,buckets);
    await completeInternalCutover(client,scope,intent);
    if((await client.query('commit')).command!=='COMMIT')holdCutover();
   }catch{
    discard=(await client.query('rollback').catch(()=>null))?.command!=='ROLLBACK';
    holdCutover();
   }finally{client.release(discard);}
   if(blocked)denied();
   return;
  }
  const client=new Client({connectionString:this.url,ssl:supabaseTls(),connectionTimeoutMillis:10000,query_timeout:12000});
  try{await client.connect();
   const result=await client.query<{bucket:string;hits:number}>(`insert into pm_workspace.login_buckets(bucket,minute_bucket,hits)
    select x.key,floor(extract(epoch from statement_timestamp())/60)::bigint,1 from jsonb_to_recordset($1::jsonb) x(key text)
    on conflict(bucket,minute_bucket) do update set hits=pm_workspace.login_buckets.hits+1 returning bucket,hits`,[JSON.stringify(buckets)]);
   await client.query('delete from pm_workspace.login_buckets where minute_bucket < floor(extract(epoch from statement_timestamp())/60)::bigint-10');
   if(overLimit(result.rows,buckets))denied();
  }finally{await client.end().catch(()=>{});}
 }
}
