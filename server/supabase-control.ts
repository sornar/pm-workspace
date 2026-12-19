import type {ActivityQuery,ActivityPage} from './activity-query.ts';
import {activityDetail} from '../src/lib/i18n/activity.ts';
import {HIDDEN_HUMAN_ACTIVITY_ACTIONS} from '../src/domain/activity-visibility.ts';
import type {Activity} from '../src/domain/model.ts';
import {supabaseTls} from './supabase-tls.ts';
import {Client} from 'pg';
import type {ControlSession,PendingWrite,WriterControl} from './control-store.ts';
import {fail} from '../src/domain/validation.ts';

export function validateControlUrl(value:string,requireTransactionPooler=false):void {
 let url:URL;try{url=new URL(value);}catch{fail('CONFIG','SUPABASE_DB_URL ไม่ถูกต้อง',503);}
 if(!['postgres:','postgresql:'].includes(url.protocol)||!url.username||!url.password)fail('CONFIG','SUPABASE_DB_URL ต้องเป็น PostgreSQL URL พร้อมข้อมูลบัญชี server',503);
 if(!url.hostname.endsWith('.supabase.co')&&!url.hostname.endsWith('.supabase.com'))fail('CONFIG','SUPABASE_DB_URL ต้องเป็น host ของ Supabase',503);
 if(url.search)fail('CONFIG','นำ query parameters ออกจาก URL ระบบกำหนด connection และตรวจสอบ TLS certificate เอง',503);
 const transactionPooler=url.port==='6543',poolerHost=url.hostname.endsWith('.pooler.supabase.com');
 if(transactionPooler&&!poolerHost)fail('CONFIG','Supabase transaction pooler ต้องใช้ host ของ Supavisor pooler',503);
 if(requireTransactionPooler&&(!transactionPooler||!poolerHost))fail('CONFIG','Vercel requires the Supabase transaction pooler on port 6543.',503);
}

/** Read-only/activity work supports Supavisor transaction pooling. The legacy
 * exclusive path still requires session affinity because it owns a session lock. */
export class SupabaseControl implements WriterControl {
 private url:string;private scope:string;private sessionAffinity:boolean;
 constructor(url:string,spreadsheetId:string){validateControlUrl(url);this.url=url;this.scope=spreadsheetId;this.sessionAffinity=new URL(url).port!=='6543';}
 async activityPage(q:ActivityQuery):Promise<ActivityPage>{
  const client=new Client({connectionString:this.url,ssl:supabaseTls(),connectionTimeoutMillis:15000,query_timeout:20000});
  try{await client.connect();
   const base="scope=$1 and not(action=any($2::text[])) and not(entity_id=any($3::text[]))";
   const where=base+" and ($4='' or actor_id=$4) and ($5='' or action=$5) and ($6='' or entity_id=$6) and ($7::timestamptz is null or created_at >= $7::timestamptz) and ($8='' or strpos(lower(detail||' '||detail_en||' '||action||' '||entity_id),lower($8))>0 or entity_id=any($9::text[]) or actor_id=any($9::text[]))";
   const args=[this.scope,HIDDEN_HUMAN_ACTIVITY_ACTIONS,q.hidden,q.actor,q.action,q.entity,q.since||null,q.search,q.matchingIds];
   const count=await client.query('select count(*)::int as total from pm_workspace.activity_events where '+where,args);
   const rows=await client.query('select id,actor_id as "actorId",action,entity_id as "entityId",detail,created_at as "createdAt" from pm_workspace.activity_events where '+where+' order by created_at desc,id desc limit $10 offset $11',[...args,q.limit,q.offset]);
   const meta=await client.query('select array_agg(distinct actor_id) as actors,array_agg(distinct action) as actions from pm_workspace.activity_events where '+base,[this.scope,HIDDEN_HUMAN_ACTIVITY_ACTIONS,q.hidden]);
   return {items:rows.rows.map(r=>({...r,createdAt:new Date(r.createdAt).toISOString()})),total:count.rows[0].total,actors:meta.rows[0].actors??[],actions:meta.rows[0].actions??[]};
  }finally{await client.end().catch(()=>{});}
 }
 async exclusive<T>(work:(session:ControlSession)=>Promise<T>):Promise<T>{
  if(!this.sessionAffinity)fail('CONFIG','This legacy writer-control path requires a Supabase session pooler.',503);
  const client=new Client({connectionString:this.url,ssl:supabaseTls(),connectionTimeoutMillis:15_000,query_timeout:20_000,application_name:'pm-workspace'});
  let lost=false;client.on('error',()=>{lost=true;});
  try{
   await client.connect();
   const {rows}=await client.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as acquired',[`pm_workspace:${this.scope}`]);
   if(!rows[0]?.acquired)fail('WRITER_BUSY','มี server อื่นกำลังบันทึก กรุณาลองคำขอเดิมอีกครั้ง',503);
   const assertOwned=async()=>{if(lost)fail('WRITER_LOST','การเชื่อมต่อควบคุมขาดหาย ต้องตรวจสอบคำขอเดิม',503);await client.query('select 1');};
   const session:ControlSession={
    receipt:async(actor,request)=>{await assertOwned();const {rows}=await client.query('select request_hash, result from pm_workspace.request_receipts where scope=$1 and actor_id=$2 and request_id=$3',[this.scope,actor,request]);return rows[0]?{requestHash:rows[0].request_hash,result:rows[0].result}:null;},
    assertOwned,
    archive:async events=>{await assertOwned();await client.query('begin');try{await archiveEvents(client,this.scope,events);await client.query('commit');}catch(error){await client.query('rollback').catch(()=>{});throw error;}},
    pending:async()=>{await assertOwned();const {rows}=await client.query('select id, expected_fingerprint, events from pm_workspace.pending_writes where scope=$1',[this.scope]);return rows[0]?{id:rows[0].id,expectedFingerprint:rows[0].expected_fingerprint,events:rows[0].events}:null;},
    prepare:async(write)=>{await assertOwned();const gate=await client.query("select body from pm_workspace.kpi_documents where kind='system' and id='writes'");if(!gate.rows[0]||(gate.rows[0].body?.readOnly&&write.authenticationOnly!==true))fail('READ_ONLY','Workspace is read-only for maintenance.',503);await client.query('insert into pm_workspace.pending_writes(scope,id,expected_fingerprint,events) values($1,$2,$3,$4)',[this.scope,write.id,write.expectedFingerprint,JSON.stringify(write.events)]);},
    reject:async(id)=>{await assertOwned();await client.query('delete from pm_workspace.pending_writes where scope=$1 and id=$2',[this.scope,id]);},
    complete:async(write:PendingWrite)=>{
     await assertOwned();await client.query('begin');
     try{
      await archiveEvents(client,this.scope,write.events);
      const result=await client.query('delete from pm_workspace.pending_writes where scope=$1 and id=$2',[this.scope,write.id]);
      if(result.rowCount!==1)fail('CONTROL_CONFLICT','บันทึกคำขอควบคุมไม่ตรงกัน',503);
      await client.query('commit');
     }catch(error){await client.query('rollback').catch(()=>{});throw error;}
    }
   };
   return await work(session);
  }finally{await client.end().catch(()=>{});}
 }
}

export async function archiveEvents(client:Client,scope:string,input:Activity[]):Promise<Activity[]>{
      // Receipts and the normalized audit archive are independent of Sheets retention.
      // Older releases render every unknown action, including its actor and time.
      // Archive private metadata only in the actor's immutable, cutover-bound receipt.
      const visible=input.filter(event=>event.action!=='PRIVATE_UPDATE');
      const receipts=JSON.stringify(input.map(event=>{
       if(event.action!=='PRIVATE_UPDATE')return event;
       const {id,action,createdAt,actorId,requestId,requestHash,entityId,detail,changes,result}=event;
       if(!id||!actorId||!requestId||!requestHash||!createdAt||entityId!==actorId||detail||Object.keys(changes).length){
        fail('CONTROL_CONFLICT','Invalid private audit event.',503);
       }
       return {actorId,requestId,requestHash,result:{...result,privateAudit:{id,action,createdAt}}};
      }));
      await client.query(`insert into pm_workspace.request_receipts(scope,actor_id,request_id,request_hash,result)
       select $1,e->>'actorId',e->>'requestId',e->>'requestHash',e->'result' from jsonb_array_elements($2::jsonb) e
       where e->>'requestId' <> '' on conflict(scope,actor_id,request_id) do nothing`,[scope,receipts]);
      const conflicts=await client.query(`select 1 from jsonb_array_elements($2::jsonb) e
       join pm_workspace.request_receipts r on r.scope=$1 and r.actor_id=e->>'actorId' and r.request_id=e->>'requestId'
       where r.request_hash <> e->>'requestHash' or r.result <> e->'result' limit 1`,[scope,receipts]);
      if(conflicts.rowCount)fail('CONTROL_CONFLICT','ประวัติรหัสคำขอไม่ตรงกับผลที่บันทึกไว้',503);
      if(!visible.length)return visible;
      const events=JSON.stringify(visible.map(event=>({...event,detailEn:activityDetail(event,'en')})));
      const auditConflict=await client.query(`select 1 from jsonb_array_elements($2::jsonb) e join pm_workspace.activity_events r on r.scope=$1 and r.id=e->>'id'
       where r.actor_id is distinct from e->>'actorId' or r.action is distinct from e->>'action' or r.entity_id is distinct from e->>'entityId' or r.detail is distinct from e->>'detail' or r.created_at is distinct from (e->>'createdAt')::timestamptz or r.changes is distinct from e->'changes' limit 1`,[scope,events]);
      if(auditConflict.rowCount)fail('CONTROL_CONFLICT','Archived audit event differs from the source.',503);
      await client.query(`insert into pm_workspace.activity_events(scope,id,actor_id,action,entity_id,detail,created_at,changes,detail_en)
       select $1,e->>'id',e->>'actorId',e->>'action',e->>'entityId',e->>'detail',(e->>'createdAt')::timestamptz,e->'changes',e->>'detailEn'
       from jsonb_array_elements($2::jsonb) e on conflict(scope,id) do nothing`,[scope,events]);
      await client.query(`update pm_workspace.activity_events r set detail_en=e->>'detailEn' from jsonb_array_elements($2::jsonb) e where r.scope=$1 and r.id=e->>'id' and r.detail_en is distinct from e->>'detailEn'`,[scope,events]);
      return visible;

}
