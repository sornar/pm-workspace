import assert from 'node:assert/strict';
import test from 'node:test';
import {aggregateKpiMeasurements,formatKpiActual} from '../src/domain/kpi-period-calculations.ts';
import type {KpiPeriodDetail,KpiPeriodRow} from '../src/domain/kpi-period-view.ts';
import type {OverviewPage} from '../src/domain/overview-view.ts';
import {fixture} from './fixtures.ts';
import {officeSignals,performanceBreakdown,publicationFor,publishedPerformance} from '../src/domain/office-signals.ts';
import {canWalk,galleryPosition,locationOf,nextLevel,officeFrameBudget,profiles,roomAt,rooms,step} from '../src/components/workspace/office-layout.ts';

test('Auto counts slow demand frames across short camera trips without charging idle gaps',()=>{
 for(const ms of [16,60]){
  const frame=officeFrameBudget('Medium');
  const changes=[];
  for(let trip=0;trip<4;trip++){
   assert.equal(frame(false,4),null);
   assert.equal(frame(true,.3),null); // First tick after an idle demand interval.
   for(let i=0;i<8;i++){
    const next=frame(true,ms/1000);
    if(next)changes.push(next);
   }
  }
  assert.deepEqual(changes,ms===60?['Low']:[]);
 }
});

test('inter-room camera travel clears glass partitions via the gallery even after walking to a bay edge',()=>{
 for(const start of rooms)for(const end of rooms){
  const a=locationOf(start),b=locationOf(end);
  const from={x:a.x+(a.x>0?-2.29:2.29),z:-2.39*a.side};
  const to={x:b.x+.68*b.side,z:-1.23*b.side};
  let prior=from;
  for(let i=0;i<=100;i++){
   const p=galleryPosition(from,to,i/100);
   assert.ok(canWalk(p.x,p.z),start+' to '+end+' at '+i);
   assert.ok(Math.hypot(p.x-prior.x,p.z-prior.z)<.48,'no jump');
   prior=p;
  }
  assert.deepEqual(galleryPosition(from,to,0),from);
  assert.deepEqual(galleryPosition(from,to,1),to);
 }
});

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

test('the KPI desk never pairs a refreshed publication with an older or different period selection',()=>{
 const now={...period('2026-10',10),id:'visible'};
 assert.equal(publicationFor(now,now),now);
 assert.equal(publicationFor(undefined,now),null);
 assert.equal(publicationFor(now,null),null);
 for(const other of [{...now,id:'different'},{...now,teamId:'other'},{...now,periodSchemeId:'other'},
  {...now,period:{...now.period,month:'2026-11'}},{...now,publishedRevision:2},{...now,published:null},
  {...now,published:{...now.published!,revision:2}}]){
  assert.equal(publicationFor(now,other),null);
 }
});

test('the desk uses exact published scores even beside rounding boundaries',()=>{
 const almost=period('2026-10',5,{target:'99999999999999',direction:'HIGHER_IS_BETTER',
  aggregate:aggregateKpiMeasurements('SUM',[{inputKey:'a',sourceKey:'test:a',value:'99999999999998.999999'}])});
 const [under]=publishedPerformance(almost);
 assert.equal(under.band,'BELOW');
 assert.equal(under.scoreLabel,'<100.00%');
 const [on]=publishedPerformance(period('2026-10',5));
 assert.equal(on.scoreLabel,'100.00%');
 assert.equal(on.band,'MET');
 const [zero]=publishedPerformance(period('2026-10',0,{direction:'HIGHER_IS_BETTER'}));
 assert.equal(zero.scoreLabel,'0.00%');
 assert.equal(zero.band,'BELOW');
 const [tiny]=publishedPerformance(period('2026-10',.000001,{direction:'HIGHER_IS_BETTER'}));
 assert.equal(tiny.scoreLabel,'<0.01%');
 const [excluded]=publishedPerformance(period('2026-10',10,{excluded:true}));
 assert.equal(excluded.scoreLabel,'—');
});

test('desk preserves six places and compares decimal targets by value across wire formats',()=>{
 const now=period('2026-10',10);
 for(const target of [5,'5','5.000000']){
  assert.equal(publishedPerformance(now,period('2026-09',5,{target}))[0].delta,'-50.00');
 }
 for(const [a,b] of [['5','5.000001'],['99999999999999.000001','99999999999999.000002']]){
  assert.equal(publishedPerformance(period('2026-10',5,{target:a}),period('2026-09',5,{target:b}))[0].delta,null);
 }
 const exact=(n:number,d:number)=>({numerator:String(n),denominator:String(d)});
 assert.equal(formatKpiActual(exact(1,1000000)),'0.000001');
 assert.equal(formatKpiActual(exact(9999999,1000000)),'9.999999');
 assert.equal(formatKpiActual(exact(0,1)),'0.00');
 assert.equal(formatKpiActual(exact(55,10)),'5.50');
 assert.equal(formatKpiActual(exact(1,2000000)),'<0.000001');
 assert.equal(formatKpiActual(exact(1,3)),'≈0.333333');
 assert.equal(formatKpiActual(exact(2,3)),'≈0.666667');
 assert.equal(formatKpiActual(null),'—');
});

test('published desk segments use the calculated score and distinguish missing scores from zero',()=>{
 const sample=period('2026-10',5);
 const rows=sample.published!.rows;
 rows.push(period('2026-10',0,{kpiId:2,direction:'HIGHER_IS_BETTER'}).published!.rows[0],
  period('2026-10',12,{kpiId:3,accepted:false}).published!.rows[0],
  period('2026-10',12,{kpiId:4,excluded:true}).published!.rows[0],
  period('2026-10',8,{kpiId:5,target:0}).published!.rows[0]);
 const detail=publishedPerformance(sample);
 const summary=performanceBreakdown(detail);
 assert.deepEqual(summary,{BELOW:1,MET:1,UNSCORED:3});
 assert.deepEqual(detail.filter(x=>x.band==='BELOW').map(x=>x.row.kpiId),[2]);
 assert.equal(detail.find(x=>x.row.kpiId===1)?.band,'MET');
 assert.equal(publishedPerformance(period('2026-10',10),period('2026-09',5))[0].delta,'-50.00');
 assert.equal(publishedPerformance(period('2026-10',5),period('2026-09',10))[0].delta,'+50.00');
 assert.equal(publishedPerformance(period('2026-10',5),period('2026-09',5))[0].delta,'0.00');
 assert.equal(publishedPerformance(period('2026-10',5),period('2026-09',8,{accepted:false}))[0].delta,null);
 for(const row of detail)assert.equal(row.delta,null);
});
