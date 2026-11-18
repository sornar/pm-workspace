import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../src/domain/engine.ts';
import {planningData} from '../src/domain/planning-selectors.ts';
import {fixture,envelope,NOW,task} from './fixtures.ts';
import type {State,Command} from '../src/domain/model.ts';
import type {ProjectPlan,PlanFields} from '../src/domain/planning-model.ts';
const run=(s:State,c:Command)=>{
 const command=c.type==='CREATE_PROJECT_PLAN'&&c.projectId&&c.reviewedProjectVersion===undefined?{...c,reviewedProjectVersion:s.projects.find(project=>project.id===c.projectId)?.version}:c;
 return applyCommand(s,'pm',envelope(command),NOW,undefined,{syntheticReplan:{allowProjectReplan:true}});
};
function existing(){const s=fixture();s.members.forEach(m=>m.defaultWeeklyCapacityHours=40);s.projects.push({id:'project',title:'Original',description:'',ownerId:'alice',startDate:'2026-09-14',dueDate:'2026-09-14',archived:false,version:1,createdAt:NOW,updatedAt:NOW});s.tasks=[task('leaf','alice',{projectId:'project',workType:'PROJECT',estimatedHours:8,dueDate:'2026-09-14'})];return s;}
function submitted(s:State,edit:(p:ProjectPlan)=>PlanFields=p=>p){let r=run(s,{type:'CREATE_PROJECT_PLAN',projectId:'project',title:'Updated',startDate:'2026-09-14',ownerId:'alice'});let p=planningData(r.state,'pm',true).plans.at(-1)!;const fields=edit({...p,allocations:[{taskId:'leaf',memberId:'alice',weekStart:'2026-09-14',hours:8}]});r=run(r.state,{type:'SAVE_PROJECT_PLAN',id:p.id,version:p.version,fields});p=planningData(r.state,'pm',true).plans.at(-1)!;r=run(r.state,{type:'SUBMIT_PROJECT_PLAN',id:p.id,version:p.version});return {s:r.state,p:planningData(r.state,'pm',true).plans.at(-1)!};}
const approve=(s:State,p:ProjectPlan)=>run(s,{type:'DECIDE_PROJECT_PLAN',id:p.id,version:p.version,approved:true,reason:''}).state;
test('review: task added after planning snapshot must require refresh before approval',()=>{const {s,p}=submitted(existing());const changed=run(s,{type:'CREATE_SUBTASK',parentId:'leaf',parentVersion:1,fields:{title:'Concurrent child',workstream:'MASTER_DATA',workType:'PROJECT',estimatedHours:4,dueDate:'2026-09-14',ownerId:'alice'}}).state;assert.throws(()=>approve(changed,p),/CONFLICT|snapshot|hierarchy/i);});
test('review: changed project plan dates are applied to the project',()=>{const {s,p}=submitted(existing(),p=>({...p,dueDate:'2026-09-21',tasks:p.tasks.map(t=>({...t,dueDate:'2026-09-21'}))}));const final=approve(s,p);assert.equal(final.projects[0].dueDate,'2026-09-21');});
test('review: editing reviewed task content withdraws its pending review',()=>{const initial=existing();initial.tasks[0].status='IN_REVIEW';initial.tasks[0].requiresReview=true;const {s,p}=submitted(initial,p=>({...p,tasks:p.tasks.map(t=>({...t,title:'Rewritten content'}))}));const final=approve(s,p);assert.equal(final.tasks[0].status,'IN_PROGRESS');});
