import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {DemoKpiStore,validateKpiRows} from '../server/kpi-store.ts';
import {KpiService} from '../server/kpi-protocol.ts';
import {readFile} from 'node:fs/promises';
import {fixture,envelope} from './fixtures.ts';

const baseKpi={id:101,name:'Model KPI',owner:'Owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',department:'Supply Chain Development',target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{}};
const actor={id:'pm',name:'PM',role:'PM'};

test('legacy/default PM workstreams derive one canonical parent Team',()=>{
 const workstreams=getWorkstreams(fixture());
 assert.deepEqual(workstreams.map(w=>[w.id,w.teamId]),[
  ['MASTER_DATA','MASTER_ORDER_ALLOCATION'],
  ['ORDERING','MASTER_ORDER_ALLOCATION'],
  ['ALLOCATION','MASTER_ORDER_ALLOCATION']
 ]);
});

test('workstream creation stores an immutable Team parent and names are unique within that Team',()=>{
 const first=applyCommand(fixture(),'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'DATA_REPORT',name:'Customer Service'})).state;
 const created=getWorkstreams(first).at(-1)!;
 assert.equal(created.teamId,'DATA_REPORT');
 const second=applyCommand(first,'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'DEMAND_SUPPLY',name:'Customer Service'})).state;
 assert.equal(getWorkstreams(second).filter(w=>w.name==='Customer Service').length,2);
 assert.throws(()=>applyCommand(second,'pm',envelope({type:'CREATE_WORKSTREAM',teamId:'DATA_REPORT',name:' customer  service '})),/DUPLICATE/);
});

test('KPI rows require stable Team identity and allow Team-wide or same-Team Workstream classification',async()=>{
 assert.throws(()=>validateKpiRows([{...baseKpi,team_id:undefined}]),/team/i);
 const teamWide=validateKpiRows([{...baseKpi,workstream_id:null}])[0];
 assert.equal(teamWide.team_id,'MASTER_ORDER_ALLOCATION');
 assert.equal(teamWide.workstream_id,null);
 const classified=validateKpiRows([{...baseKpi,id:102,workstream_id:'MASTER_DATA'}])[0];
 assert.equal(classified.workstream_id,'MASTER_DATA');
 const store=new DemoKpiStore(),service=new KpiService(store);
 await service.execute(actor,{requestId:'same-team-save-01',command:{type:'save',rows:[classified],expected:{102:null}}});
 await assert.rejects(service.execute(actor,{requestId:'wrong-team-save-01',command:{type:'save',rows:[{...classified,id:103,team:'DATA&REPORT',team_id:'DATA_REPORT'}],expected:{103:null}}}),/same Team|Workstream/i);
});

test('canonical Team catalog exposes stable IDs independently from display names',async()=>{
 const teams=await new DemoKpiStore().teams();
 assert.deepEqual(teams.map(t=>[t.team_id,t.team_name]),[
  ['DATA_REPORT','DATA&REPORT'],
  ['DEMAND_SUPPLY','DEMAND&SUPPLY'],
  ['MASTER_ORDER_ALLOCATION','MASTER&ORDER ALLOCATION']
 ]);
});

test('additive migration persists Team hierarchy and enforces same-Team KPI Workstreams',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20260916183000_team_workstream_model.sql',import.meta.url),'utf8');
 assert.match(sql,/alter table public\.teams add column team_id text/i);
 assert.match(sql,/pm_workstreams add column "teamId" text/i);
 assert.match(sql,/public\.kpis add column team_id text,add column workstream_scope text,add column workstream_id text/i);
 assert.match(sql,/constraint='kpi_workstream_team'/i);
 assert.match(sql,/w\."teamId"=new\.team_id/i);
 assert.match(sql,/workstream_id is null/i);
 assert.match(sql,/update public\.kpis set team=new\.team_name where team_id=old\.team_id/i);
});

test('KPI client contract exposes Team-first Workstream form, filter and transfer fields',async()=>{
 const [html,script,operations]=await Promise.all([
  readFile(new URL('../integrations/smartkpi/index.html',import.meta.url),'utf8'),
  readFile(new URL('../integrations/smartkpi/script.js',import.meta.url),'utf8'),
  readFile(new URL('../integrations/smartkpi/pm-operations.js',import.meta.url),'utf8')
 ]);
 assert.match(html,/id="kpiTeam"[\s\S]*id="kpiWorkstream"/);
 assert.match(html,/id="teamFilter"[\s\S]*id="workstreamFilter"/);
 assert.match(script,/team_id:\s*normalizedKpi\.teamId/);
 assert.match(script,/workstream_id:\s*normalizedKpi\.workstreamId \|\| null/);
 assert.match(script,/Team-wide \/ Not assigned/);
 assert.match(operations,/teamid:'team_id'/);
 assert.match(operations,/workstreamid:'workstream_id'/);
});
