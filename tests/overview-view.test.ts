import test from 'node:test';
import assert from 'node:assert/strict';
import {actorScope} from '../src/domain/access.ts';
import {overviewView} from '../src/domain/overview-view.ts';
import {demoSeed} from '../src/domain/seed.ts';
import {projectReviewFixture} from './support/project-review-fixture.ts';
import {DomainError} from '../src/domain/validation.ts';

test('overview projection exposes explicit current facts',()=>{
 const state=demoSeed(new Date('2026-10-05T03:00:00.000Z'));
 const actor=state.members[0];
 const page=overviewView(state,actorScope(state.access,actor),{weekStart:'2026-10-05'},new Date('2026-10-05T03:00:00.000Z'));
 assert.equal(page.query.weekStart,'2026-10-05');
 assert.equal(page.metrics.open,state.tasks.filter(task=>!['DONE','CANCELLED'].includes(task.status)).length);
 assert.equal('tasks' in page,false);
 assert.ok(page.projects.length>0);
});

const now=new Date('2026-10-05T03:00:00.000Z');
function scoped(id='alice'){
 const state=projectReviewFixture(),actor=state.members.find(row=>row.id===id)!;
 return {state,actor,scope:actorScope(state.access,actor)};
}
const status=(expected:number)=>(error:unknown)=>error instanceof DomainError&&error.status===expected;

test('overview narrows metadata and next-task facts without exposing narratives or hidden owners',()=>{
 const {state,scope}=scoped();state.tasks.find(row=>row.id==='returned')!.description='PRIVATE next task narrative';
 const before=structuredClone(state),page=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now);
 assert.equal(JSON.stringify(page).includes('HIDDEN'),false);
 assert.equal(JSON.stringify(page).includes('PRIVATE'),false);
 assert.equal(page.projects[0].project.ownerId,'');
 assert.deepEqual(page.projects[0].reviewTeamIds,['MASTER_ORDER_ALLOCATION']);
 assert.ok(!JSON.stringify(page).includes('DEMAND_SUPPLY'));
 assert.ok(page.members.every(row=>Object.keys(row).every(key=>['id','name','active'].includes(key))));
 assert.deepEqual(state,before);
});

test('the review handoff requires an explicit project team even with compatibility reads',()=>{
 const {state,scope}=scoped('pm');
 assert.ok(state.access?.cutover);
 state.access.cutover.mode='COMPATIBILITY';
 state.access.projectTeams=state.access.projectTeams.filter(row=>row.projectId!=='cross');
 const page=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now);
 assert.deepEqual(page.projects[0].reviewTeamIds,[]);
 assert.ok(page.metrics.open>0);
});

test('overview derives fresh authority after an Admin is demoted instead of trusting stale scope',()=>{
 const {state,actor,scope}=scoped('pm');
 state.access!.workspaceRoles[0].role='USER';
 state.access!.teamMemberships.push({...state.access!.teamMemberships[0],id:'tm-demoted',memberId:actor.id});
 const page=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now);
 assert.equal(page.projects[0].effort?.plannedHours,8);
 assert.equal(page.projects[0].effort?.actualHours,2);
 assert.equal(page.attention.length,0);
 assert.equal(JSON.stringify(page).includes('HIDDEN'),false);
});

test('overview project filter scopes governance and activity, not only task totals',()=>{
 const {state,scope}=scoped();
 const page=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'empty'},now);
 assert.deepEqual(page.metrics,{open:0,overdue:0,upcoming:0,review:0});
 assert.deepEqual(page.governance,{openRisks:0,awaitingDecisions:0});
 assert.deepEqual(page.recentActivity,[]);
});

test('overview rejects invalid dates and missing or forbidden project filters',()=>{
 const {state,scope}=scoped();
 for(const weekStart of ['2026-02-30','2026-10-06',''])assert.throws(()=>overviewView(state,scope,{weekStart},now),status(400));
 for(const projectId of ['hidden','missing'])assert.throws(()=>overviewView(state,scope,{weekStart:'2026-09-14',projectId},now),status(404));
 assert.throws(()=>overviewView(state,scope,{weekStart:'2026-09-14',teamId:'DEMAND_SUPPLY'},now),status(403));
});

test('overview distinguishes unavailable FTE from an empty week and recorded zero',()=>{
 const {state,scope}=scoped();
 const empty=overviewView(state,scope,{weekStart:'2026-08-31',projectId:'cross'},now);
 assert.equal(empty.projects[0].effort,null);
 state.fte.planAllocations[0].plannedHours=0;
 const zero=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now);
 assert.equal(zero.projects[0].effort?.plannedHours,0);
 assert.equal(zero.projects[0].effort?.planEntryCount,1);
 const unavailable=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now,{fteAvailable:false});
 assert.equal(unavailable.sourceStates.fte,'unavailable');
 assert.equal(unavailable.projects[0].effort,null);
 assert.deepEqual(unavailable.metrics,zero.metrics);
});

test('overview counts current task facts for an older FTE week and denies inactive actors',()=>{
 const {state,actor,scope}=scoped();
 const page=overviewView(state,scope,{weekStart:'2026-09-14',projectId:'cross'},now);
 assert.equal(page.checkedAt,now.toISOString());assert.equal(page.query.weekStart,'2026-09-14');
 assert.equal(page.metrics.open,4);assert.equal(page.metrics.review,1);
 actor.active=false;
 assert.throws(()=>overviewView(state,scope,{weekStart:'2026-09-14'},now),status(403));
});
