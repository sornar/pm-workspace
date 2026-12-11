import test from 'node:test';
import assert from 'node:assert/strict';
import {applyPreferenceCommand,getUserPreferences,sanitizeViewParams} from '../src/domain/preferences.ts';
import {normalizeTaskQuery} from '../src/domain/task-query.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {validateState} from '../src/domain/state-validation.ts';
import {parseEnvelope} from '../src/domain/validation.ts';
import type {CurrentRecord} from '../src/domain/model.ts';
import {fixture,NOW} from './fixtures.ts';

test('preference document defaults empty and sanitizes Task/FTE params',()=>{
 const state=fixture();
 assert.deepEqual(getUserPreferences(state,'alice'),{kind:'user_preferences',version:0,savedViews:[]});
 assert.deepEqual(
  sanitizeViewParams('tasks',{queue:'overdue',view:'gantt',task:'private',unknown:'x'}),
  {queue:'overdue',view:'gantt'}
 );
 assert.deepEqual(
  sanitizeViewParams('fte',{section:'actual',week:'2026-09-14',view:'gantt',member:'alice',unknown:'x'}),
  {section:'actual',week:'2026-09-14',member:'alice'}
 );
 assert.deepEqual(
  sanitizeViewParams('tasks',{queue:'secret',view:'grid',status:'NOPE',priority:'HIGH',from:'bad',search:'needle'}),
  {priority:'HIGH',search:'needle'}
 );
});

test('SAVE_VIEW writes only the authenticated actor preference document',()=>{
 const state=fixture(),alice=state.members.find(m=>m.id==='alice')!;
 const applied=applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:0,name:'Mine',surface:'tasks',params:{owner:'bob',unknown:'x'}},NOW);
 assert.equal(applied.result.id,'alice');
 assert.equal(applied.result.version,1);
 const alicePreferences=getUserPreferences(state,'alice');
 assert.equal(alicePreferences.savedViews.length,1);
 assert.deepEqual(alicePreferences.savedViews[0].params,{owner:'bob'});
 assert.equal(getUserPreferences(state,'bob').savedViews.length,0);
 assert.ok(state.current?.some(row=>row.id==='preferences:alice'&&row.entityId==='alice'));
});

test('saved views enforce version, count and name limits',()=>{
 const wrong=fixture(),alice=wrong.members.find(m=>m.id==='alice')!;
 assert.throws(
  ()=>applyPreferenceCommand(wrong,alice,{type:'SAVE_VIEW',documentVersion:1,name:'Wrong version',surface:'tasks',params:{}},NOW),
  /CONFLICT/
 );
 assert.throws(
  ()=>applyPreferenceCommand(wrong,alice,{type:'SAVE_VIEW',documentVersion:0,name:'  ',surface:'tasks',params:{}},NOW),
  /VALIDATION/
 );
 assert.throws(
  ()=>applyPreferenceCommand(wrong,alice,{type:'SAVE_VIEW',documentVersion:0,name:'x'.repeat(81),surface:'tasks',params:{}},NOW),
  /VALIDATION/
 );

 const state=fixture(),member=state.members.find(m=>m.id==='alice')!;
 for(let index=0;index<20;index++){
  applyPreferenceCommand(state,member,{type:'SAVE_VIEW',documentVersion:index,name:'View '+index,surface:'tasks',params:{search:String(index)}},NOW);
 }
 assert.equal(getUserPreferences(state,'alice').savedViews.length,20);
 assert.throws(
  ()=>applyPreferenceCommand(state,member,{type:'SAVE_VIEW',documentVersion:20,name:'View 21',surface:'tasks',params:{}},NOW),
  /VALIDATION/
 );
});

test('SAVE_VIEW updates owned views, preserves createdAt and rejects surface changes or unknown IDs',()=>{
 const state=fixture(),alice=state.members.find(m=>m.id==='alice')!;
 applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:0,name:'Original',surface:'tasks',params:{queue:'open'}},'2026-09-19T01:00:00.000Z');
 const first=getUserPreferences(state,'alice').savedViews[0];
 applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:1,id:first.id,name:'Renamed',surface:'tasks',params:{queue:'overdue'}},'2026-09-19T02:00:00.000Z');
 const updated=getUserPreferences(state,'alice').savedViews[0];
 assert.equal(updated.createdAt,first.createdAt);
 assert.equal(updated.updatedAt,'2026-09-19T02:00:00.000Z');
 assert.equal(updated.name,'Renamed');
 assert.deepEqual(updated.params,{queue:'overdue'});
 assert.equal(getUserPreferences(state,'alice').version,2);
 assert.throws(
  ()=>applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:2,id:first.id,name:'Wrong surface',surface:'fte',params:{}},NOW),
  /VALIDATION/
 );
 assert.throws(
  ()=>applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:2,id:'view_missing',name:'Missing',surface:'tasks',params:{}},NOW),
  /NOT_FOUND/
 );
});

test('DELETE_VIEW removes only an existing actor-owned view and increments version once',()=>{
 const state=fixture(),alice=state.members.find(m=>m.id==='alice')!;
 applyPreferenceCommand(state,alice,{type:'SAVE_VIEW',documentVersion:0,name:'Temporary',surface:'fte',params:{section:'plan'}},NOW);
 const view=getUserPreferences(state,'alice').savedViews[0];
 const deleted=applyPreferenceCommand(state,alice,{type:'DELETE_VIEW',documentVersion:1,id:view.id},NOW);
 assert.deepEqual(deleted.result,{id:'alice',version:2});
 assert.equal(getUserPreferences(state,'alice').savedViews.length,0);
 assert.throws(
  ()=>applyPreferenceCommand(state,alice,{type:'DELETE_VIEW',documentVersion:2,id:view.id},NOW),
  /NOT_FOUND/
 );
});

test('preference commands validate version, id, surface and string params at the envelope boundary',()=>{
 const save=parseEnvelope({requestId:'req-view',command:{type:'SAVE_VIEW',documentVersion:0,name:'Overdue',surface:'tasks',params:{queue:'overdue'}}});
 assert.equal(save.command.type,'SAVE_VIEW');
 assert.throws(
  ()=>parseEnvelope({requestId:'req-bad',command:{type:'SAVE_VIEW',documentVersion:0,name:'Bad',surface:'tasks',params:{queue:42}}}),
  /VALIDATION/
 );
 assert.throws(
  ()=>parseEnvelope({requestId:'req-bad-2',command:{type:'DELETE_VIEW',documentVersion:0,id:'bad id'}}),
  /VALIDATION/
 );
 assert.throws(
  ()=>parseEnvelope({requestId:'req-bad-3',command:{type:'SAVE_VIEW',documentVersion:-1,name:'Bad',surface:'tasks',params:{}}}),
  /VALIDATION/
 );
 assert.throws(
  ()=>parseEnvelope({requestId:'req-bad-4',command:{type:'SAVE_VIEW',documentVersion:0,name:'Bad',surface:'other',params:{}}}),
  /VALIDATION/
 );
});

test('persisted preference rows require existing members and valid unique saved views',()=>{
 const state=materializeCurrent(fixture());
 const valid:CurrentRecord={
  id:'preferences:alice',kind:'preferences',entityId:'alice',
  body:{document:{kind:'user_preferences',version:1,savedViews:[{
   id:'view_saved',name:'Saved',surface:'tasks',params:{queue:'overdue'},
   createdAt:'2026-09-19T01:00:00.000Z',updatedAt:'2026-09-19T01:00:00.000Z'
  }]}}
 };
 state.current!.push(valid);
 assert.doesNotThrow(()=>validateState(state));

 const unknownMember=structuredClone(state);
 unknownMember.current!.find(row=>row.kind==='preferences')!.entityId='missing';
 unknownMember.current!.find(row=>row.kind==='preferences')!.id='preferences:missing';
 assert.throws(()=>validateState(unknownMember),/STATE_DATA/);

 const duplicate=structuredClone(state);
 const doc=(duplicate.current!.find(row=>row.kind==='preferences')!.body.document as {savedViews:unknown[]});
 doc.savedViews.push(structuredClone(doc.savedViews[0]));
 assert.throws(()=>validateState(duplicate),/STATE_DATA/);

 const invalidParam=structuredClone(state);
 const invalidDoc=invalidParam.current!.find(row=>row.kind==='preferences')!.body.document as {savedViews:Array<{params:Record<string,string>}>};
 invalidDoc.savedViews[0].params={queue:42 as unknown as string};
 assert.throws(()=>validateState(invalidParam),/STATE_DATA/);
});

test('an undated Task List queue round-trips through saved-view filters',()=>{
 const params={queue:'unscheduled',project:'project-a',team:'MASTER_ORDER_ALLOCATION',owner:'alice'};
 const saved=sanitizeViewParams('tasks',params);
 assert.deepEqual(saved,params);
 assert.deepEqual(normalizeTaskQuery(new URLSearchParams(saved)),normalizeTaskQuery(new URLSearchParams(params)));
});
