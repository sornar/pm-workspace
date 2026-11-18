import test from 'node:test';
import assert from 'node:assert/strict';
import {terminalAuthorized,type Command} from '../server/period-terminal-authorization.ts';

const view=()=>({actorId:'alice',activeTeam:true,read:true,manage:true,currentKpiIds:[101,202],editableKpiIds:[101],
 submissionActorId:'bob',latestMeasurements:[{kpiId:101,inputKey:'monthly',recordedBy:'charlie'}],
 amendments:[{id:'amendment-1',requestedBy:'dana'}]});

test('terminal authorization recognizes only explicitly supported eligible actions',()=>{
 const commands:Command[]=[{kind:'CREATE'},{kind:'SAVE',kpiId:101},{kind:'SUBMIT'},
  {kind:'REVIEW',kpiId:101,inputKey:'monthly'},{kind:'RETURN'},{kind:'EXCLUDE',kpiId:101},{kind:'CLOSE'},
  {kind:'REQUEST_AMENDMENT',kpiIds:[101],hasTerms:false},{kind:'DECIDE_AMENDMENT',amendmentId:'amendment-1'}];
 for(const command of commands)assert.equal(terminalAuthorized(command,view()),true,command.kind);
 for(const command of commands){
  assert.equal(terminalAuthorized(command,{...view(),activeTeam:false}),false,command.kind);
  assert.equal(terminalAuthorized(command,{...view(),read:false}),false,command.kind);
  assert.equal(terminalAuthorized(command,{...view(),actorId:''}),false,command.kind);
 }
});

test('terminal authorization requires exact target and every requested KPI permission',()=>{
 assert.equal(terminalAuthorized({kind:'SAVE',kpiId:202},view()),false);
 assert.equal(terminalAuthorized({kind:'SAVE',kpiId:999},view()),false);
 assert.equal(terminalAuthorized({kind:'REVIEW',kpiId:101,inputKey:'missing'},view()),false);
 assert.equal(terminalAuthorized({kind:'EXCLUDE',kpiId:999},view()),false);
 assert.equal(terminalAuthorized({kind:'REQUEST_AMENDMENT',kpiIds:[101,202],hasTerms:false},view()),false);
 assert.equal(terminalAuthorized({kind:'REQUEST_AMENDMENT',kpiIds:[101],hasTerms:true},{...view(),manage:false}),false);
 assert.equal(terminalAuthorized({kind:'REQUEST_AMENDMENT',kpiIds:[],hasTerms:false},view()),false);
});

test('terminal authorization fails closed on absent or self-authored review evidence',()=>{
 const review={kind:'REVIEW',kpiId:101,inputKey:'monthly'} as const;
 for(const changed of [
  {...view(),submissionActorId:null},
  {...view(),submissionActorId:'alice'},
  {...view(),latestMeasurements:null},
  {...view(),latestMeasurements:[{kpiId:101,inputKey:'monthly',recordedBy:'alice'}]},
  {...view(),latestMeasurements:[...view().latestMeasurements,...view().latestMeasurements]},
  {...view(),currentKpiIds:null},
 ])assert.equal(terminalAuthorized(review,changed),false);
 for(const command of [{kind:'CLOSE'} as const,{kind:'EXCLUDE',kpiId:101} as const]){
  assert.equal(terminalAuthorized(command,{...view(),submissionActorId:'alice'}),false);
  assert.equal(terminalAuthorized(command,{...view(),latestMeasurements:null}),false);
  assert.equal(terminalAuthorized(command,{...view(),latestMeasurements:[{kpiId:101,inputKey:'monthly',recordedBy:'alice'}]}),false);
 }
 assert.equal(terminalAuthorized({kind:'DECIDE_AMENDMENT',amendmentId:'amendment-1'}, {...view(),amendments:[{id:'amendment-1',requestedBy:'alice'}]}),false);
 assert.equal(terminalAuthorized({kind:'DECIDE_AMENDMENT',amendmentId:'missing'},view()),false);
 assert.equal(terminalAuthorized({kind:'SUBMIT'},{...view(),currentKpiIds:null}),false);
 assert.equal(terminalAuthorized({kind:'SUBMIT'},{...view(),currentKpiIds:[202],editableKpiIds:[101]}),false);
 assert.equal(terminalAuthorized({kind:'RETURN'},{...view(),currentKpiIds:null}),false);
 assert.equal(terminalAuthorized({kind:'REVIEW',kpiId:101,inputKey:''},
  {...view(),latestMeasurements:[{kpiId:101,inputKey:'',recordedBy:'charlie'}]}),false);
});

test('terminal authorization rejects malformed and unsupported inputs',()=>{
 for(const command of [null,{}, {kind:'UNKNOWN'},{kind:'SAVE',kpiId:-1},{kind:'SAVE',kpiId:NaN},
  {kind:'REVIEW',kpiId:101,inputKey:''},{kind:'DECIDE_AMENDMENT',amendmentId:''},
  {kind:'REQUEST_AMENDMENT',kpiIds:[101,101],hasTerms:false}]){
  assert.equal(terminalAuthorized(command as Command,view()),false);
 }
 assert.equal(terminalAuthorized({kind:'CREATE'},null as never),false);
});
