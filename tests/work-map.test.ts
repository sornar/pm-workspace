import test from 'node:test';import assert from 'node:assert/strict';
import {groupWorkMap,workplaceWorkers,workplacePose,workplaceLayout} from '../src/domain/work-map.ts';
import type {OverviewTaskSummary,OverviewPage} from '../src/domain/overview-view.ts';
const overview={workstreams:[{id:'ws-a',name:'Visible stream',teamId:'team-a'}],projects:[{project:{id:'project-a',title:'Visible project'}}]} as OverviewPage;
const task=(id:string,status:OverviewTaskSummary['status'],workstream='ws-a'):OverviewTaskSummary=>({id,title:id,status,workstream,ownerId:'owner-a',projectId:'project-a',priority:'NORMAL',dueDate:'2026-10-17',requiresReview:false});
test('work map groups only open work in current visible streams and projects without narratives or input mutation',()=>{
 const rows=[task('working','IN_PROGRESS'),task('blocked','BLOCKED'),task('review','IN_REVIEW'),task('waiting','NOT_STARTED'),task('done','DONE'),task('cancelled','CANCELLED'),task('HIDDEN','IN_PROGRESS','ws-hidden')];
 const before=JSON.stringify(rows);const result=groupWorkMap(overview,rows,[{id:'team-a',name:'Visible Team'}]);
 assert.equal(result.length,1);assert.equal(result[0].name,'Visible Team');assert.equal(result[0].projects[0].name,'Visible project');
 assert.deepEqual(result[0].projects[0].tasks.map(row=>row.id),['working','blocked','review','waiting']);
 assert.equal(JSON.stringify(result).includes('HIDDEN'),false);assert.equal(JSON.stringify(rows),before);
});
test('work map keeps unassigned work distinct from unavailable project names and never invents a project label from its ID',()=>{
 const routine={...task('routine','IN_PROGRESS'),projectId:''},unavailable={...task('scoped-task','IN_PROGRESS'),projectId:'unavailable-project'};
 const result=groupWorkMap(overview,[routine,unavailable],[{id:'team-a',name:'Visible Team'}]);assert.equal(result[0].projects.length,2);
 assert.equal(result[0].projects[0].kind,'routine');assert.equal(result[0].projects[1].kind,'unavailable');assert.equal(result[0].projects[1].name,null);
});

test('workspace workers represent only owners of visible loaded tasks and never manufacture member presence',()=>{
 const groups=groupWorkMap(overview,[task('a','IN_PROGRESS'),{...task('b','BLOCKED'),ownerId:'owner-a'},{...task('c','IN_REVIEW'),ownerId:'unavailable'}],[{id:'team-a',name:'Visible Team'}]);
 const before=JSON.stringify(groups),workers=workplaceWorkers(groups,[{id:'owner-a',name:'Visible owner'},{id:'hidden-owner',name:'PRIVATE NAME'}]);
 assert.equal(workers.length,2);assert.equal(workers[0].name,'Visible owner');assert.equal(workers[0].status,'BLOCKED');assert.deepEqual(workers[0].tasks.map(t=>t.id),['a','b']);
 assert.deepEqual(workers[0].projects,[{id:'project-a',name:'Visible project',kind:'project'}]);
 assert.equal(workers[1].name,null);assert.ok(!JSON.stringify(workers).includes('PRIVATE NAME'));assert.equal(JSON.stringify(groups),before);
});

test('office presentation keeps desks compact, groups only loaded workers and packs team rooms without overlap',()=>{
 const visible=workplaceWorkers(groupWorkMap(overview,[task('a','IN_PROGRESS'),{...task('b','IN_PROGRESS'),ownerId:'owner-b'},{...task('c','IN_REVIEW'),ownerId:'owner-c'}],[{id:'team-a',name:'Visible Team'}]),[]);
 const before=JSON.stringify(visible),layout=workplaceLayout(visible);
 assert.ok(layout.width*layout.depth<60,'three workers do not need the former seventy-square-unit floor');
 assert.equal(layout.zones[0].columns,2);assert.equal(layout.zones[0].workers.length,3);assert.equal(JSON.stringify(visible),before);
 const many=workplaceLayout(Array.from({length:12},(_,i)=>({...visible[0],key:'worker-'+i,teamId:'team-'+i})));
 assert.equal(many.zones.length,12);assert.ok(many.depth/many.width<2,'multiple teams form a compact room grid');
 for(const zone of many.zones){assert.ok(Math.abs(zone.x)+zone.width/2<=many.width/2);assert.ok(Math.abs(zone.z)+zone.depth/2<=many.depth/2);}
 for(let i=0;i<many.zones.length;i++)for(const b of many.zones.slice(i+1)){const a=many.zones[i];assert.ok(Math.abs(a.x-b.x)>(a.width+b.width)/2||Math.abs(a.z-b.z)>(a.depth+b.depth)/2,'team rooms cannot overlap');}
 assert.deepEqual(workplaceLayout([]),{width:0,depth:0,zones:[]});
 for(let seconds=7;seconds<12;seconds+=.2){const pose=workplacePose('IN_PROGRESS',seconds,0);if(pose.z<-.05)assert.ok(pose.x>1,'walking goes around the desk before turning');}
});

test('worker animation is deterministic presentation only and includes typing, walking and blocked poses',()=>{
 const typing=workplacePose('IN_PROGRESS',0,0),walking=workplacePose('IN_PROGRESS',9,0),blocked=workplacePose('BLOCKED',3,0);
 assert.equal(typing.walking,false);assert.equal(walking.walking,true);assert.equal(blocked.walking,false);
 assert.notEqual(workplacePose('IN_PROGRESS',1,0).arm,typing.arm);assert.equal(blocked.arm,-2.1);
 assert.deepEqual(workplacePose('IN_PROGRESS',9,0),walking);assert.ok(Math.abs(walking.x)<=1.15&&Math.abs(walking.z)<=.85);
});
