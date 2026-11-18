import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PostgresLoginLimiter,loginBucket} from '../server/login-limiter.ts';
import {Client} from 'pg';
import {supabaseTls} from '../server/supabase-tls.ts';
const url=process.env.SUPABASE_DB_URL!,id=randomUUID();const a=new PostgresLoginLimiter(url),b=new PostgresLoginLimiter(url);
const bucket=loginBucket(process.env.SESSION_SECRET!,'verification',id,3),other=loginBucket(process.env.SESSION_SECRET!,'verification',id+'-other',3);
const results=await Promise.allSettled([a.consume([bucket]),b.consume([bucket]),a.consume([bucket]),b.consume([bucket])]);
assert.equal(results.filter(r=>r.status==='fulfilled').length,3);assert.equal(results.filter(r=>r.status==='rejected').length,1);await b.consume([other]);
const db=new Client({connectionString:url,ssl:supabaseTls()});await db.connect();
try{const rows=await db.query('select hits from pm_workspace.login_buckets where bucket=$1',[bucket.key]);assert.equal(Number(rows.rows[0].hits),4);await db.query('delete from pm_workspace.login_buckets where bucket=any($1::text[])',[[bucket.key,other.key]]);}finally{await db.end();}
console.log('PASS: two independent Postgres limiter instances enforce one shared limit; unrelated caller succeeds; verification buckets removed.');
