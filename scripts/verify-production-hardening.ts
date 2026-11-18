import {workspaceScope} from '../server/workspace-scope.ts';
import assert from 'node:assert/strict';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {issueSession} from '../server/auth.ts';
import {publicData} from '../src/domain/engine.ts';
const origin='https://smartkpi.vercel.app';
const store=new PostgresStateStore(process.env.SUPABASE_DB_URL!,workspaceScope(process.env));
const state=await store.load();await store.close();assert.ok(state.current);
const member=state.members.find(m=>m.active&&m.role==='PM'&&m.googleSub)!;assert.ok(member);
// Operator diagnostic: server-signed session for API verification, not a Google OAuth test.
const session=issueSession(member,process.env.SESSION_SECRET!);const headers={Cookie:'pm_session='+session.token,Origin:origin};
async function get(path:string){const response=await fetch(origin+path,{headers,signal:AbortSignal.timeout(30000)});assert.equal(response.status,200,path);return response.json();}
const [data,page,records]=await Promise.all([get('/api/data'),get('/api/activity?limit=2'),get('/api/kpi/records')]);
assert.equal(data.session.storage,'supabase');assert.equal(data.data.capacity.materialized,true);assert.ok(page.items.length<=2);assert.ok(!page.items.some((e:Record<string,unknown>)=>'requestHash' in e||'changes' in e));
assert.deepEqual(data.data.tasks,publicData(state,true).tasks);assert.equal((await fetch(origin+'/api/activity')).status,401);
const asset=await fetch(origin+'/api/kpi-app/pm-operations.js',{headers});assert.equal(asset.status,200);assert.ok((await asset.text()).includes('Read-only compatibility mode'));
console.log(JSON.stringify({status:'verified',materializedRows:state.current.length,recentAuditRows:state.activity.length,visibleAuditTotal:page.total,kpiCount:records.length,taskCount:data.data.tasks.length,anonymousDenied:true,diagnostic:'server-signed read-only API checks; no business records created'}));
