import test from 'node:test';
import assert from 'node:assert/strict';
import {outcomePortfolio,normalizeOutcomeQuery} from '../src/domain/outcome-view.ts';
import type {OutcomeLink} from '../src/domain/outcomes.ts';
import type {KpiRow} from '../server/kpi-store.ts';
import {fixture,task,NOW} from './fixtures.ts';

const kpi=(id:number,name='Outcome '+id,team='MASTER_ORDER_ALLOCATION'):KpiRow=>({id,name,team,team_id:team,workstream_id:null,target:100,actual:70,unit:'%',rating_grade:3,owner:'Not a member identifier',remark:'private commentary'});
const link=(id:string,kpiId:number,targetKind:'task'|'project',targetId:string):OutcomeLink=>({id,kpiId,targetKind,targetId,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW});
const q=(value='')=>normalizeOutcomeQuery(new URLSearchParams(value));

test('portfolio never infers relationships from shared Team, Workstream, text or owner',()=>{
 const s=fixture(),page=outcomePortfolio(s,s.members[0],[kpi(101,'Sample task')],q(),new Date(NOW));
 assert.equal(page.total,1);assert.deepEqual(page.items[0].links,[]);
 assert.deepEqual(page.items[0].delivery,{linkedProjects:0,linkedTasks:0,openTasks:0,blockedTasks:0,overdueTasks:0});
 assert.equal(page.items[0].kpi?.actual,70);
 assert.equal('remark' in page.items[0].kpi!,false);
 assert.equal('score' in page.items[0].delivery,false);
});

test('project membership and direct Task links produce deduplicated delivery counters',()=>{
 const s=fixture();s.projects=[{id:'project1',title:'Project',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:NOW,updatedAt:NOW}];
 s.tasks=[task('one','alice',{projectId:'project1',status:'BLOCKED',dueDate:'2026-09-01'}),task('two','bob',{projectId:'project1',status:'DONE'}),task('other')];
 s.outcomeLinks=[link('p',101,'project','project1'),link('t',101,'task','one')];
 const row=outcomePortfolio(s,s.members[0],[kpi(101)],q(),new Date(NOW)).items[0];
 assert.equal(row.links.length,2);
 assert.deepEqual(row.delivery,{linkedProjects:1,linkedTasks:2,openTasks:1,blockedTasks:1,overdueTasks:1});
 assert.equal(outcomePortfolio(s,s.members[1],[kpi(101)],q('task=one'),new Date(NOW)).total,1);
});

test('missing KPI references remain explicit unavailable rows without old KPI payload',()=>{
 const s=fixture();s.outcomeLinks=[link('orphan',999,'task','task1')];
 const page=outcomePortfolio(s,s.members[0],[],q(),new Date(NOW));
 assert.equal(page.total,1);assert.equal(page.items[0].kpiId,999);
 assert.equal(page.items[0].kpi,null);assert.equal(page.items[0].availability,'UNAVAILABLE');
 assert.equal(page.items[0].links[0].target?.id,'task1');
});

test('missing targets never resolve to a different existing record',()=>{
 const s=fixture();s.outcomeLinks=[link('orphan-target',101,'task','missing')];
 const page=outcomePortfolio(s,s.members[0],[kpi(101)],q(),new Date(NOW));
 assert.equal(page.items[0].links[0].target,null);
 assert.equal(page.items[0].delivery.linkedTasks,0);
});

test('portfolio filter and cursor totals describe the complete filtered authorized set',()=>{
 const s=fixture();s.tasks[0].status='BLOCKED';s.outcomeLinks=[link('a',101,'task','task1'),link('b',102,'task','task2')];
 const rows=[kpi(103,'Third','DATA_REPORT'),kpi(102,'Second'),kpi(101,'First')];
 const first=outcomePortfolio(s,s.members[0],rows,q('limit=1'),new Date(NOW));
 const second=outcomePortfolio(s,s.members[0],rows,q('limit=1&cursor='+encodeURIComponent(first.nextCursor!)),new Date(NOW));
 assert.equal(first.total,3);assert.equal(second.total,3);
 assert.deepEqual([first.items[0].kpiId,second.items[0].kpiId],[101,102]);
 assert.equal(outcomePortfolio(s,s.members[0],rows,q('attention=blocked'),new Date(NOW)).total,1);
 assert.equal(outcomePortfolio(s,s.members[0],rows,q('team=DATA_REPORT'),new Date(NOW)).items[0].kpiId,103);
 assert.equal(outcomePortfolio(s,s.members[0],rows,q('search=second'),new Date(NOW)).items[0].kpiId,102);
 assert.equal(outcomePortfolio(s,s.members[0],rows,q('kpi=102&task=task1'),new Date(NOW)).total,0);
});

test('outcome query validation rejects unknown authority, duplicate keys and invalid bounds',()=>{
 for(const value of ['actorId=pm','limit=101','limit=0','limit=1.5','kpi=0','kpi=1.5','team=a&team=b','attention=secret','cursor=not-a-cursor','search='+('a'.repeat(201))])assert.throws(()=>q(value),/VALIDATION/,value);
 assert.equal(q().limit,30);
});

test('inactive actors cannot use the projection as an authorization bypass',()=>{
 const s=fixture(),actor={...s.members[0],active:false};
 assert.throws(()=>outcomePortfolio(s,actor,[kpi(101)],q(),new Date(NOW)),/FORBIDDEN/);
});
