import {workspaceScope} from '../server/workspace-scope.ts';
import assert from 'node:assert/strict';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {stateFingerprint} from '../server/control-store.ts';
const store=new PostgresStateStore(process.env.SUPABASE_DB_URL!,workspaceScope(process.env));
try{await assert.rejects(store.withWriter(async()=>{
 const before=await store.load(),pm=before.members.find(m=>m.active&&m.role==='PM')!;assert.ok(pm);
 const task=before.tasks[0];assert.ok(task,'Write probe requires an existing task');
 const after=applyCommand(before,pm.id,{requestId:crypto.randomUUID(),command:{type:'UPDATE_TASK',id:task.id,version:task.version,patch:{title:task.title}}});
 await store.save(before,after.state);const inside=await store.load();assert.equal(inside.tasks.find(t=>t.id===task.id)!.version,task.version+1);
 // Prove the same connection sees the receipt and audit before rolling back all three.
 assert.equal((await store.receipt(pm.id,after.state.activity.at(-1)!.requestId))!.result.version,task.version+1);
 const check=stateFingerprint(before);await import('node:fs/promises').then(fs=>fs.writeFile('.data/pm-probe-before.txt',check));
 throw Error('verified rollback probe');
}),/verified rollback probe/);
 const expected=await import('node:fs/promises').then(fs=>fs.readFile('.data/pm-probe-before.txt','utf8'));assert.equal(stateFingerprint(await store.load()),expected);console.log('PASS: normal production write, receipt and audit executed and rolled back together; no business changes retained.');
}finally{await store.close();}
