import test from 'node:test';
import assert from 'node:assert/strict';
import {restoreWorkMapView,type WorkMapMemory,type WorkMapViewState} from '../src/components/workspace/work-map-memory.ts';

const selected:WorkMapViewState={team:'team-a',project:'project-a',status:'BLOCKED',manualFlat:true,turn:2,manualPlaying:false,resetId:3,selected:'worker-a'};
const memory:WorkMapMemory={scope:'owner-a-scope',state:selected};
const query={teamId:'team-a',projectId:'project-a'};

test('a fresh map uses authorized query defaults and responsive preferences',()=>{
 const state=restoreWorkMapView(null,'owner-a-scope',query,['team-a'],['project-a']);
 assert.deepEqual(state,{team:'team-a',project:'project-a',status:'IN_PROGRESS',manualFlat:null,turn:0,manualPlaying:null,resetId:0,selected:''});
});

test('the same scope preserves map controls across a temporary revalidation',()=>{
 assert.deepEqual(restoreWorkMapView(memory,'owner-a-scope',query,['team-a'],['project-a']),selected);
});

test('a different owner or authorization scope cannot reuse previous map controls',()=>{
 const state=restoreWorkMapView(memory,'owner-b-scope',{},['team-a'],['project-a']);
 assert.deepEqual(state,{team:'',project:'',status:'IN_PROGRESS',manualFlat:null,turn:0,manualPlaying:null,resetId:0,selected:''});
});

test('removed teams and projects are cleared before reusing same-scope controls',()=>{
 const state=restoreWorkMapView(memory,'owner-a-scope',query,[],[]);
 assert.equal(state.team,'');assert.equal(state.project,'');assert.equal(state.status,'BLOCKED');
 assert.equal(state.manualFlat,true);assert.equal(state.manualPlaying,false);
});

test('a fresh query cannot select teams or projects outside its current options',()=>{
 const state=restoreWorkMapView(null,'owner-a-scope',{teamId:'hidden',projectId:'hidden'},['team-a'],['project-a']);
 assert.equal(state.team,'');assert.equal(state.project,'');
});
