import assert from 'node:assert/strict';
import test from 'node:test';
import {aggregateKpiMeasurements} from '../src/domain/kpi-period-calculations.ts';
import type {KpiPeriodDetail,KpiPeriodRow} from '../src/domain/kpi-period-view.ts';
import type {OverviewPage} from '../src/domain/overview-view.ts';
import {fixture} from './fixtures.ts';
import {officeSignals,publishedPerformance} from '../src/domain/office-signals.ts';
import {canWalk,locationOf,nextLevel,profiles,roomAt,rooms,step} from '../src/components/workspace/office-layout.ts';

test('Every room can be entered from the gallery without walking through partitions, desks or exterior walls',()=>{
 for(const room of rooms){
  const {x,side}=locationOf(room);
  assert.equal(roomAt(x,-side*1.56),room);
  for(const z of [0,.5,1,1.5,2])assert.equal(canWalk(x,-side*z),true);
  assert.equal(canWalk(x+3.35,-side*2),false);
  assert.equal(canWalk(x,-side*3),false);
 }
 for(let x=-9.5;x<9.5;x+=.2)assert.ok(canWalk(x,0));
 assert.deepEqual(step(2.3,-2,.15,.25),{x:2.3,z:-1.75});
 assert.ok(!canWalk(Infinity,0)&&!canWalk(NaN,0));
});
test('Automatic downshift is bounded and faster frames do not lower quality',()=>{
 assert.equal(nextLevel('Medium',1000/30),'Medium');
 assert.equal(nextLevel('Medium',40),'Low');
 assert.equal(nextLevel('Low',200),'Low');
 assert.ok(profiles.Ultra.shadow>profiles.High.shadow&&profiles.High.dpr>profiles.Medium.dpr&&profiles.Low.shadow===0);
});
test('Operational signals separate active project issues from explicit BAU in the visible work page',()=>{
 const overview={projects:[{project:{archived:true},tracking:{overdue:3}},{project:{archived:false},tracking:{overdue:1,blocked:2}}],workstreams:[{id:'s',blocked:2}]} as OverviewPage;
 const task={...fixture().tasks[0],status:'IN_PROGRESS' as const};
 const items=[{...task,workstream:'s',workType:'ADHOC',projectId:''},{...task,id:'a',workstream:'s',workType:'BAU'},{...task,id:'b',workstream:'hidden',workType:'BAU'}] as const;
 const facts=officeSignals(overview,items);
 assert.equal(facts.blocked,2);assert.equal(facts.riskProjects.length,1);
 assert.deepEqual(facts.bau.map(t=>t.id),['a']);
});
const period=(month:string,value:number,change:Partial<KpiPeriodRow>={})=>({
 period:{month},teamId:'t',periodSchemeId:'s',publishedRevision:1,
 published:{formulaVersion:'kp1-v1',revision:1,rows:[{kpiId:1,definitionVersion:1,aggregation:'SUM',target:5,unit:'days',direction:'LOWER_IS_BETTER',accepted:true,excluded:false,aggregate:aggregateKpiMeasurements('SUM',[{inputKey:'a',sourceKey:'test:a',value}]),...change}]}
} as KpiPeriodDetail);
test('Only comparable accepted publications supply a trend and direction-aware score',()=>{
 const now=period('2026-10',10),last=period('2026-09',5);
 const [p]=publishedPerformance(now,last);
 assert.equal(p.before,100);assert.equal(p.score,50);assert.equal(p.below,true);
 for(const other of [{...last,teamId:'other'},{...last,periodSchemeId:'other'},period('2026-10',5),period('2026-09',5,{definitionVersion:2}),period('2026-09',5,{direction:'HIGHER_IS_BETTER'}),period('2026-09',5,{target:3})]){
  assert.equal(publishedPerformance(now,other)[0].before,null);
 }
 for(const change of [{accepted:false},{excluded:true},{target:0}]){
  const [row]=publishedPerformance(period('2026-10',10,change));
  assert.equal(row.score,null);assert.equal(row.below,false);
 }
 assert.deepEqual(publishedPerformance({...now,publishedRevision:2}),[]);
 assert.deepEqual(publishedPerformance({...now,published:null}),[]);
});
