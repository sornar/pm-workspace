import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {fixture,envelope,NOW} from './fixtures.ts';
import type {Command,State} from '../src/domain/model.ts';
import type {AutomationState} from '../src/domain/automation-model.ts';
import {notificationPage} from '../src/domain/notifications.ts';
import {actorScope} from '../src/domain/access.ts';

const create=(patch:Record<string,unknown>={})=>({type:'CREATE_AUTOMATION_RULE',name:'Overdue owner reminder',condition:{type:'TASK_OVERDUE_FOR',days:2},effects:[{type:'IN_APP',audience:'OWNER'}],...patch});
const run=(state:State,actor:string,command:unknown,requestId=crypto.randomUUID())=>applyCommand(state,actor,envelope(command as Command,requestId),NOW);
const empty=():AutomationState=>({rules:[],occurrences:[],notifications:[],endpoints:[],outbox:[],runs:[],observations:[],secretIntents:[]});

test('PM creates a disabled deterministic rule through normal command recovery without business mutations',()=>{
 const before=fixture(),result=run(before,'pm',create(),'automation-create');
 const rule=result.state.automation!.rules[0];
 assert.match(rule.id,/^rule_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
 assert.equal(rule.enabled,false);assert.equal(rule.name,'Overdue owner reminder');assert.equal(rule.version,1);
 for(const key of ['tasks','projects','members','fte','links','updates'] as const)assert.deepEqual(result.state[key],before[key]);
 assert.equal(before.automation,undefined);
 assert.equal(result.state.activity.at(-1)?.action,'CREATE_AUTOMATION_RULE');
 assert.doesNotThrow(()=>validateState(result.state));
 const replay=run(result.state,'pm',create(),'automation-create');
 assert.deepEqual(replay.result,result.result);assert.equal(replay.state.automation!.rules.length,1);
 assert.throws(()=>run(result.state,'pm',create({name:'Different'}),'automation-create'),/IDEMPOTENCY_CONFLICT/);
});

test('members cannot administer rules even when the request claims PM authority',()=>{
 assert.throws(()=>run(fixture(),'alice',create()),/FORBIDDEN/);
 assert.throws(()=>parseEnvelope({requestId:'spoof',command:create({actorId:'pm'})}),/VALIDATION/);
 const first=run(fixture(),'pm',create());
 for(const command of [{type:'UPDATE_AUTOMATION_RULE',id:first.result.id,version:1,patch:{enabled:true}},{type:'DELETE_AUTOMATION_RULE',id:first.result.id,version:1}])assert.throws(()=>run(first.state,'alice',command),/FORBIDDEN/);
});

test('rule bounds, condition kinds, names and effect normalization are validated at the envelope boundary',()=>{
 const invalid=[{name:''},{name:'a'.repeat(101)},{enabled:true},{condition:{type:'TASK_OVERDUE_FOR',days:366}},{condition:{type:'TASK_DUE_IN',days:-1}},{condition:{type:'TASK_DUE_IN',days:91}},{condition:{type:'ACTION_OPEN_FOR',hours:0,kinds:['TASK_REVIEW']}},{condition:{type:'ACTION_OPEN_FOR',hours:721,kinds:['TASK_REVIEW']}},{condition:{type:'ACTION_OPEN_FOR',hours:1,kinds:['SECRET']}},{condition:{type:'ACTION_OPEN_FOR',hours:1,kinds:[]}},{condition:{type:'SCRIPT',code:'arbitrary'}},{effects:[]},{effects:[{type:'APPROVE_TASK'}]},{effects:Array.from({length:6},()=>({type:'IN_APP',audience:'PM'}))}];
 for(const patch of invalid)assert.throws(()=>parseEnvelope({requestId:'rule-boundary',command:create(patch)}),/VALIDATION/,JSON.stringify(patch));
 const command=parseEnvelope({requestId:'rule-valid',command:create({condition:{type:'ACTION_OPEN_FOR',hours:1,kinds:['TASK_REVIEW','TASK_REVIEW']},effects:[{type:'IN_APP',audience:'BOTH'},{type:'IN_APP',audience:'BOTH'}]})}).command;
 assert.equal(command.type,'CREATE_AUTOMATION_RULE');
 if(command.type==='CREATE_AUTOMATION_RULE'){assert.equal(command.effects.length,1);assert.deepEqual(command.condition,{type:'ACTION_OPEN_FOR',hours:1,kinds:['TASK_REVIEW']});}
});

test('rule limit applies to active definitions while deletion preserves occurrence history',()=>{
 let state=fixture();for(let i=0;i<50;i++)state=run(state,'pm',create({name:'Rule '+i})).state;
 assert.throws(()=>run(state,'pm',create()),/LIMIT/);
 const id=state.automation!.rules[0].id;
 assert.throws(()=>run(state,'pm',{type:'DELETE_AUTOMATION_RULE',id,version:2}),/CONFLICT/);
 const removed=run(state,'pm',{type:'DELETE_AUTOMATION_RULE',id,version:1});
 assert.equal(removed.state.automation!.rules[0].enabled,false);assert.equal(removed.state.automation!.rules[0].deletedAt,NOW);
 assert.equal(run(removed.state,'pm',create()).state.automation!.rules.filter(rule=>!rule.deletedAt).length,50);
});

test('updates are optimistic and do not silently re-enable or change unrelated rule fields',()=>{
 const first=run(fixture(),'pm',create());
 const update={type:'UPDATE_AUTOMATION_RULE',id:first.result.id,version:1,patch:{enabled:true}};
 const changed=run(first.state,'pm',update);assert.equal(changed.state.automation!.rules[0].enabled,true);assert.equal(changed.result.version,2);
 assert.throws(()=>run(changed.state,'pm',update),/CONFLICT/);
 const renamed=run(changed.state,'pm',{...update,version:2,patch:{name:'Renamed'}});
 assert.equal(renamed.state.automation!.rules[0].enabled,true);
 assert.deepEqual(renamed.state.automation!.rules[0].condition,first.state.automation!.rules[0].condition);
});

test('webhook effects require a configured, non-deleted endpoint and cannot name arbitrary destinations',()=>{
 assert.throws(()=>run(fixture(),'pm',create({effects:[{type:'WEBHOOK',endpointId:'missing'}]})),/NOT_FOUND/);
 assert.throws(()=>parseEnvelope({requestId:'bad-effect',command:create({effects:[{type:'WEBHOOK',url:'https://example.com'}]})}),/VALIDATION/);
});

test('notification read state is versioned and private, including against PM override',()=>{
 const state=fixture();state.automation=empty();
 state.automation.notifications.push({id:'note-one',recipientId:'alice',ruleId:'historical-rule',occurrenceId:'historical-occurrence',subjectKey:'task:task1',title:'Reminder',summary:'Open task',href:'/tasks?task=task1',severity:'REMINDER',createdAt:NOW,readAt:null,version:1});
 const command={type:'MARK_NOTIFICATION_READ',id:'note-one',version:1};
 for(const actor of ['bob','pm'])assert.throws(()=>run(state,actor,command),/FORBIDDEN/);
 const result=run(state,'alice',command);assert.equal(result.state.automation!.notifications[0].readAt,NOW);assert.equal(result.result.version,2);
 assert.throws(()=>run(result.state,'alice',command),/CONFLICT/);
 assert.equal(publicData(result.state,true,undefined,'pm').activity.some(event=>event.action==='MARK_NOTIFICATION_READ'),false);
 assert.equal(result.state.activity.at(-1)?.action,'MARK_NOTIFICATION_READ','technical audit still retains the event');
});

test('ENFORCED notifications honor current ActorScope rather than stale legacy PM role',()=>{
 const state=fixture(),legacyPm={...state.members.find(member=>member.id==='pm')!,id:'legacy-pm',email:'legacy@example.com',googleSub:'legacy-sub'},explicitAdmin={...state.members.find(member=>member.id==='alice')!,id:'explicit-admin',email:'admin@example.com',googleSub:'admin-sub'};state.members.push(legacyPm,explicitAdmin);
 state.access={workspaceRoles:[{id:'wr-explicit',memberId:explicitAdmin.id,role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[],projectTeams:[],cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:explicitAdmin.id}};
 state.automation=empty();
 for(const [id,recipientId] of [['legacy-note',legacyPm.id],['admin-note',explicitAdmin.id]] as const)state.automation.notifications.push({id,recipientId,ruleId:'rule',occurrenceId:'occ',subjectKey:'action:action:SIGNUP_REVIEW:alice',title:'Signup review',summary:'Pending signup',href:'/settings',severity:'REMINDER',createdAt:NOW,readAt:null,version:1});
 assert.equal(notificationPage(state,legacyPm,{limit:20},actorScope(state.access,legacyPm)).items.length,0);
 assert.equal(notificationPage(state,explicitAdmin,{limit:20},actorScope(state.access,explicitAdmin)).items.map(row=>row.id).join(','),'admin-note');
});

test('raw endpoint secrets never belong in a durable client command',()=>{
 for(const type of ['CREATE_INTEGRATION_ENDPOINT','ROTATE_INTEGRATION_SECRET'])assert.throws(()=>parseEnvelope({requestId:'raw-secret',command:{type,name:'Endpoint',url:'https://example.com',secret:'must-not-enter-browser-pending-storage',id:'endpoint-one',version:1}}),/VALIDATION/);
});
