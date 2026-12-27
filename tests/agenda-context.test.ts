import test from 'node:test';
import assert from 'node:assert/strict';
import type {WorkMapTeam} from '../src/domain/work-map.ts';
import {workplaceWorkers} from '../src/domain/work-map.ts';
import {agendaContext,linkedIndicators,ownerWeek} from '../src/domain/agenda-context.ts';

const task={id:'t',title:'Brief',ownerId:'m',workstream:'w',status:'BLOCKED',priority:'HIGH',dueDate:'',projectId:'p',requiresReview:true} as const;
const group:WorkMapTeam={id:'A',name:'Editorial',projects:[{id:'p',kind:'project',name:'Brand',tasks:[task]}]};
const members=[{id:'m',name:'Alex'}];
const workers=workplaceWorkers([group],members);
const focus=agendaContext(workers,'t','A')!;
const week='2026-12-21';

test('agenda resolves a task only in its visible worker and selected team, without serializing the page',()=>{
 assert.deepEqual(focus,{taskId:'t',team:'Editorial',teamFilter:'A',owner:{id:'m',name:'Alex'},projectId:'p'});
 assert.equal(agendaContext(workers,'t','B'),null);
 assert.equal(agendaContext(workers,'not-loaded',''),null);
 assert.equal(agendaContext([...workers,...workers],'t',''),null);
 const group2:WorkMapTeam={...group,projects:[{...group.projects[0],name:null,kind:'unavailable'}]};
 const limited=agendaContext(workplaceWorkers([group2],[]),'t','')!;
 assert.equal(limited.owner,null);
 assert.equal(limited.projectId,null);
 assert.doesNotMatch(JSON.stringify(limited),/"p"|"m"|Brief|Brand/);
});

const totals={memberId:'m',plan:{total:8},actual:{total:0},capacityHours:7,utilizationBasis:'PLAN',utilization:8/7,status:'OVER_CAPACITY'} as const;
const summary={weekStart:week,filters:{teamId:'A'},filteredUtilization:true,rows:[totals]};
test('owner context keeps a measured zero and the FTE basis, and never treats missing scope as zero',()=>{
 const hours=ownerWeek(summary,focus,week)!;
 assert.deepEqual(hours,{planned:8,actual:0,capacity:7,basis:'PLAN',utilization:8/7,status:'OVER_CAPACITY',
  href:'/fte?week=2026-12-21&member=m&team=A'});
 assert.equal(ownerWeek(summary,{...focus,owner:null},week),null);
 assert.equal(ownerWeek(summary,focus,'2026-12-14'),null);
 for(const invalid of [null,{...summary,rows:[]},{...summary,rows:[totals,totals]},{...summary,rows:[{...totals,memberId:'x'}]},
  {...summary,filteredUtilization:false},{...summary,filters:{teamId:'B'}},{...summary,filters:{teamId:'A',workType:'BAU' as const}},
  {...summary,rows:[{...totals,capacityHours:0}]},{...summary,rows:[{...totals,plan:{total:NaN}}]}]){
  assert.equal(ownerWeek(invalid,focus,week),null);
 }
 for(const capacityHours of [null,0]){
  const missing=ownerWeek({...summary,rows:[{...totals,capacityHours,status:null,utilization:null,utilizationBasis:null}]},focus,week)!;
  assert.equal(missing.capacity,capacityHours);assert.equal(missing.utilization,null);assert.equal(missing.status,null);
 }
 const all=agendaContext(workers,'t','')!;
 assert.equal(ownerWeek(summary,all,week),null);
 const unfiltered={...summary,filters:{},filteredUtilization:false,rows:[{...totals,actual:{total:6},utilization:6/7,utilizationBasis:'ACTUAL' as const,status:'BALANCED' as const}]};
 assert.equal(ownerWeek(unfiltered,all,week)?.basis,'ACTUAL');
 assert.equal(ownerWeek(unfiltered,all,week)?.href,'/fte?week=2026-12-21&member=m');
});

test('identical owners across two teams cannot exchange hours, even over a year boundary',()=>{
 const samePerson=workplaceWorkers([group,{...group,id:'B',name:'Research',projects:[
  {...group.projects[0],tasks:[{...task,id:'other'}]}
 ]}],members);
 const fromA=agendaContext(samePerson,'t','A')!,fromB=agendaContext(samePerson,'other','B')!;
 assert.equal(fromB.team,'Research');
 assert.equal(agendaContext(samePerson,'other','A'),null);
 const monday='2026-12-28',endOfYear={...summary,weekStart:monday};
 assert.equal(ownerWeek(endOfYear,fromB,monday),null);
 assert.equal(ownerWeek(endOfYear,fromA,'2027-01-04'),null);
 assert.equal(ownerWeek(endOfYear,fromA,monday)?.href,'/fte?week=2026-12-28&member=m&team=A');
 assert.equal(ownerWeek({...endOfYear,filters:{teamId:'B'}},fromB,monday)?.href,'/fte?week=2026-12-28&member=m&team=B');
});

const edge=(kind:'task'|'project',id:string)=>({target:{kind,id},link:{targetKind:kind,targetId:id}});
const metric=(id:number,team='A')=>({kpiId:id,kpi:{id,teamId:team,name:'Delivery '+id},availability:'AVAILABLE' as const,links:[edge('project','p')]});
test('linked KPIs distinguish direct and project coverage, ignore sibling tasks, hidden links and other teams',()=>{
 const direct={...metric(1),links:[edge('project','p'),edge('task','t')]};
 const list=[direct,metric(1),metric(2),metric(3,'B'),{...metric(4),links:[edge('task','sibling')]},
  {...metric(5),availability:'UNAVAILABLE' as const},{...metric(6),kpi:null},
  {...metric(7),links:[{...edge('task','t'),target:null}]},
  {...metric(8),links:[{...edge('task','other'),target:edge('task','t').target}]},
  {...metric(9),kpiId:55}];
 assert.deepEqual(linkedIndicators(list,focus),[
  {id:1,name:'Delivery 1',via:'task'},{id:2,name:'Delivery 2',via:'project'}]);
 assert.deepEqual(linkedIndicators(list,{...focus,projectId:null}),[{id:1,name:'Delivery 1',via:'task'}]);
 assert.equal(linkedIndicators(list,{...focus,teamFilter:''}).length,3);
});
