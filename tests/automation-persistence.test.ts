import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {AUTOMATION_TABLE_NAMES,automationRows,automationStateFromTables} from '../server/automation-tables.ts';
import {emptyAutomationState} from '../src/domain/automation-model.ts';

const NOW='2026-09-19T00:00:00.000Z';

test('automation relational mapping round-trips durable rule, occurrence, notification, endpoint, outbox and run state',()=>{
 const state=emptyAutomationState();
 state.rules.push({id:'rule_one',teamId:'TEAM_A',name:'Overdue reminder',enabled:true,condition:{type:'TASK_OVERDUE_FOR',days:2},effects:[{type:'IN_APP',audience:'OWNER'},{type:'WEBHOOK',endpointId:'endpoint_one'}],version:2,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null} as any);
 state.occurrences.push({id:'occ_one',ruleId:'rule_one',ruleVersion:2,subjectKey:'task:task1',sourceKey:'task:task1',conditionKey:'task-overdue:2:2026-09-17',matchedAt:NOW,lastMatchedAt:NOW,resolvedAt:null,notificationIds:['note_one'],outboxIds:['out_one']});
 state.notifications.push({id:'note_one',recipientId:'alice',ruleId:'rule_one',occurrenceId:'occ_one',subjectKey:'task:task1',title:'Reminder',summary:'Task is overdue',href:'/tasks?task=task1',severity:'REMINDER',createdAt:NOW,readAt:null,version:1});
 state.endpoints.push({id:'endpoint_one',name:'Ops',url:'https://hooks.example.com/pm',encryptedSecret:'v1.ciphertext',active:true,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,deletedAt:null});
 state.outbox.push({id:'out_one',endpointId:'endpoint_one',occurrenceId:'occ_one',effectIndex:1,eventType:'pm.automation.matched',payload:{id:'evt_one',type:'pm.automation.matched'},status:'PENDING',attempts:0,nextAttemptAt:NOW,leaseToken:null,leaseExpiresAt:null,lastStatus:null,lastErrorCode:null,createdAt:NOW,deliveredAt:null});
 state.runs.push({id:'run_one',startedAt:NOW,finishedAt:NOW,rulesEvaluated:1,subjectsMatched:1,occurrencesCreated:1,notificationsCreated:1,outboxCreated:1,resolved:0,status:'COMPLETED',errorCode:null});
 const tables=Object.fromEntries(AUTOMATION_TABLE_NAMES.map(table=>[table,automationRows(state,table)]));
 const restored=automationStateFromTables(tables);
 assert.deepEqual(restored.rules,state.rules);
 assert.deepEqual(restored.occurrences,state.occurrences);
 assert.deepEqual(restored.notifications,state.notifications);
 assert.deepEqual(restored.endpoints,state.endpoints);
 assert.deepEqual(restored.outbox,state.outbox);
 assert.deepEqual(restored.runs,state.runs);
 assert.deepEqual(restored.observations,[]);
 assert.deepEqual(restored.secretIntents,[]);
});

test('workflow automation migration has server-only tables and durable idempotency identities',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260921090000_workflow_automation.sql',import.meta.url),'utf8');
 for(const table of AUTOMATION_TABLE_NAMES)assert.match(sql,new RegExp(`create table pm_workspace\\.${table}\\b`));
 assert.match(sql,/unique\s*\(scope,\s*rule_id,\s*subject_key,\s*condition_key\)/i);
 assert.match(sql,/unique\s*\(scope,\s*occurrence_id,\s*effect_index\)/i);
 assert.doesNotMatch(sql,/grant\s+[^;]*\s+to\s+(?:anon|authenticated)\b/i);
 assert.match(sql,/revoke all on pm_workspace\.pm_automation_rules from public,anon,authenticated/i);
});

test('multi-team automation migration adds nullable Team scope without changing existing workspace rules',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260922110000_team_scoped_automation.sql',import.meta.url),'utf8');
 assert.match(sql,/alter table pm_workspace\.pm_automation_rules\s+add column team_id text/i);
 assert.match(sql,/team_id text references public\.teams\(team_id\)/i);
 assert.doesNotMatch(sql,/update\s+pm_workspace\.pm_automation_rules\s+set\s+team_id/i,'existing 1.5 rules remain NULL workspace rules');
});
