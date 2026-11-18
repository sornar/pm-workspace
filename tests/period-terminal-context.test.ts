import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyAccessState} from '../src/domain/access.ts';
import type {KpiCycleState,KpiPeriodActorContext,KpiPeriodCommand} from '../src/domain/kpi-period-model.ts';
import {member} from './fixtures.ts';
import {canAuthorizePeriodTerminal} from '../server/period-terminal-context.ts';

const at='2026-11-14T00:00:00Z';
function context(id='alice'):KpiPeriodActorContext{
 const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:at,updatedBy:'pm'};
 access.teamMemberships=[{id:'a',memberId:'alice',teamId:'TEAM_A',role:'TEAM_MEMBER',active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'},
  {id:'p',memberId:'pm',teamId:'TEAM_A',role:'TEAM_PM',active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL'}];
 return {scope:'scope-a',actor:member(id),access,activeTeamIds:['TEAM_A'],activeMemberIds:['alice','pm','bob']};
}
function cycle():KpiCycleState{return {id:'cycle-a',scope:'scope-a',teamId:'TEAM_A',
 manifest:[{kpiId:101,editorIds:['alice']},{kpiId:202,editorIds:['bob']}],
 submission:{actorId:'bob'},measurements:[{kpiId:101,observation:{inputKey:'month'},revision:1,recordedBy:'bob'}],
 amendments:[{id:'amendment-1',requestedBy:'bob'}]} as KpiCycleState;}
const command=(value:unknown)=>value as KpiPeriodCommand;

test('Period terminal context checks exact editor targets and all amendment changes',()=>{
 const ctx=context(),row=cycle();
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'SAVE_KPI_MEASUREMENT',kpiId:101})),true);
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'SAVE_KPI_MEASUREMENT',kpiId:202})),false);
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'SUBMIT_KPI_CYCLE'})),true);
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'REQUEST_KPI_AMENDMENT',changes:[{kpiId:101},{kpiId:202}]})),false);
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'REQUEST_KPI_AMENDMENT',changes:[{kpiId:101},{kpiId:101}]})),true);
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'REQUEST_KPI_AMENDMENT',changes:[{kpiId:101}],terms:[]})),false);
 row.manifest[0].editorIds=[];
 assert.equal(canAuthorizePeriodTerminal(ctx,row,command({type:'SAVE_KPI_MEASUREMENT',kpiId:101})),false);
});

test('Period terminal context requires current manager and independent reviewers',()=>{
 const row=cycle(),ctx=context('pm'),review=command({type:'REVIEW_KPI_MEASUREMENT',kpiId:101,inputKey:'month'});
 assert.equal(canAuthorizePeriodTerminal(ctx,row,review),true);
 row.measurements[0].recordedBy='pm';assert.equal(canAuthorizePeriodTerminal(ctx,row,review),false);
 row.measurements[0].recordedBy='bob';row.submission!.actorId='pm';assert.equal(canAuthorizePeriodTerminal(ctx,row,review),false);
 assert.equal(canAuthorizePeriodTerminal(context(),row,command({type:'RETURN_KPI_CYCLE'})),false);
});

test('Period terminal context refuses missing cycles, mismatched workspace and inactive Teams',()=>{
 const ctx=context('pm'),row=cycle();
 assert.equal(canAuthorizePeriodTerminal(ctx,null,command({type:'CREATE_KPI_CYCLE',teamId:'TEAM_A'})),true);
 assert.equal(canAuthorizePeriodTerminal(context(),null,command({type:'CREATE_KPI_CYCLE',teamId:'TEAM_A'})),false);
 assert.equal(canAuthorizePeriodTerminal(ctx,null,command({type:'SUBMIT_KPI_CYCLE'})),false);
 assert.equal(canAuthorizePeriodTerminal({...ctx,scope:'other'},row,command({type:'RETURN_KPI_CYCLE'})),false);
 assert.equal(canAuthorizePeriodTerminal({...ctx,activeTeamIds:[]},row,command({type:'RETURN_KPI_CYCLE'})),false);
});
