import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_TEAMS} from '../src/domain/model.ts';
import {resolveAnnualCostSavingMaster,type AnnualCostSavingMasterRow} from '../server/kpi-annual-master.ts';

const eligible=():AnnualCostSavingMasterRow=>({
 id:101,name:'Cost Saving',unit:'THB',
 team_id:'MASTER_ORDER_ALLOCATION',team:'MASTER&ORDER ALLOCATION',
 start_date:'2026-01-01',end_date:'2026-12-31',
});

test('Q04 resolves only the unique exact active-Team annual THB Cost Saving KPI',()=>{
 const source=[eligible(),{...eligible(),id:200,name:'Master Data Accuracy',unit:'%'}];
 const copy=structuredClone(source);
 assert.deepEqual(resolveAnnualCostSavingMaster(source,DEFAULT_TEAMS),{
  status:'RESOLVED',kpiId:101,teamId:'MASTER_ORDER_ALLOCATION',
 });
 assert.deepEqual(source,copy,'source data is read-only');
});

test('Q04 never substitutes current Cost Reduction USD or accepts fuzzy name, unit or year',()=>{
 const wrong=[
  {...eligible(),name:'Cost Reduction Initiative',unit:'USD'},
  {...eligible(),name:'Cost Saving ',unit:'THB'},
  {...eligible(),unit:'USD'},
  {...eligible(),start_date:'2025-01-01'},
  {...eligible(),end_date:'2026-12-30'},
 ];
 for(const candidate of wrong){
  const result=resolveAnnualCostSavingMaster([candidate],DEFAULT_TEAMS);
  assert.equal(result.status,'BLOCKED',JSON.stringify(candidate));
 }
});

test('Q04 ambiguity, inactive/foreign Team or inconsistent team label blocks mapping',()=>{
 const row=eligible();
 const cases:[
  AnnualCostSavingMasterRow[],
  typeof DEFAULT_TEAMS
 ][]=[
  [[row,{...row,id:102}],DEFAULT_TEAMS],
  [[row],DEFAULT_TEAMS.map(team=>team.id===row.team_id?{...team,active:false}:team)],
  [[{...row,team_id:'UNKNOWN'}],DEFAULT_TEAMS],
  [[{...row,team:'Incorrect Label'}],DEFAULT_TEAMS],
  [[row],[]],
  [[row],[...DEFAULT_TEAMS,DEFAULT_TEAMS[0]]],
 ];
 for(const [rows,teams] of cases)
  assert.equal(resolveAnnualCostSavingMaster(rows,teams).status,'BLOCKED');
});

test('Q04 malformed IDs and catalog rows fail closed without coercion',()=>{
 const invalid=[{...eligible(),id:0},{...eligible(),id:1.5},{...eligible(),id:NaN}];
 for(const row of invalid)assert.equal(resolveAnnualCostSavingMaster([row],DEFAULT_TEAMS).status,'BLOCKED');
});
