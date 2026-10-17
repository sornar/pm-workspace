import {test,expect,type Page} from '@playwright/test';
import type {Command,CommandResult,WorkspaceData,SessionInfo} from '../src/domain/model';
import {addDays,bangkokDate} from '../src/domain/selectors';
import {bangkokWeekStart} from '../src/domain/fte-calculations';

async function login(page:Page,path='/',member='Pakkad · Demo PM'){
 await page.addInitScript(()=>localStorage.setItem('pm-language','en'));
 await page.goto(path);
 await page.getByRole('button',{name:new RegExp(member)}).click();
 await expect(page.getByTestId('desktop-sidebar')).toBeAttached();
}
async function command(page:Page,value:Command):Promise<CommandResult>{
 const result=await page.evaluate(async command=>{
  const auth=await fetch('/api/auth/status').then(response=>response.json());
  const response=await fetch('/api/commands',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':auth.csrf},body:JSON.stringify({requestId:crypto.randomUUID(),command})});
  return {status:response.status,payload:await response.json()};
 },value);
 expect(result.status,JSON.stringify(result.payload)).toBe(200);
 return result.payload.result;
}
async function projectFixture(page:Page){
 const body=await(await page.request.get('/api/data')).json() as {data:WorkspaceData;session:SessionInfo};
 const ownerId=body.session.actor.id,title=`Tracking ${crypto.randomUUID()}`,today=bangkokDate(),week=bangkokWeekStart(today);
 const project=await command(page,{type:'CREATE_PROJECT',fields:{title,ownerId,dueDate:addDays(today,14)}});
 const make=async(name:string,dueDate:string,status?:'BLOCKED'|'DONE'|'CANCELLED')=>{
  let value=await command(page,{type:'CREATE_TASK',fields:{title:`${title} ${name}`,workstream:body.data.workstreams[0].id,projectId:project.id,ownerId,workType:'PROJECT',estimatedHours:10,dueDate}});
  if(status&&status!=='CANCELLED')value=await command(page,{type:'TRANSITION_TASK',id:value.id,version:value.version,status:'IN_PROGRESS'});
  if(status==='DONE')await command(page,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:ownerId,workDate:today,workType:'PROJECT',taskId:value.id,entryMode:'DURATION',startTime:'',endTime:'',actualHours:1,note:'Completed task effort'});
  if(status)value=await command(page,{type:'TRANSITION_TASK',id:value.id,version:value.version,status});
  return value;
 };
 const blocked=await make('blocked',addDays(today,-1),'BLOCKED');
 const next=await make('next',addDays(today,2));
 await make('done',today,'DONE');await make('cancelled',today,'CANCELLED');
 await command(page,{type:'SAVE_FTE_PLAN',expectedVersion:null,memberId:ownerId,weekStart:week,workType:'PROJECT',taskId:next.id,plannedHours:8});
 await command(page,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:ownerId,workDate:today,workType:'PROJECT',taskId:next.id,entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:'Project tracking verification'});
 return {project,title,blocked,next,week,owner:body.session.actor.name,ownerId};
}

test('Overview shows factual project work, next task deadline and weekly hours with source navigation',async({page})=>{
 await login(page);const fixture=await projectFixture(page);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 const overview=page.getByRole('region',{name:'Project tracking',exact:true});
 const card=overview.getByRole('article').filter({has:page.getByRole('heading',{name:fixture.title,exact:true})});
 await expect(card).toContainText('1 / 3');await expect(card).toContainText(fixture.owner);
 await expect(card.getByRole('link',{name:'Overdue tasks: 1',exact:true})).toHaveAttribute('href',`/tasks?project=${fixture.project.id}&queue=overdue`);
 await expect(card.getByRole('link',{name:'Blocked tasks: 1',exact:true})).toHaveAttribute('href',`/tasks?project=${fixture.project.id}&status=BLOCKED`);
 const effort=card.getByRole('group',{name:'Weekly project effort',exact:true});
 await expect(effort).toContainText('8h');await expect(effort).toContainText('3h');await expect(effort).toContainText(fixture.week);
 await expect(card.getByText('Next task deadline',{exact:true})).toBeVisible();
 await card.getByRole('link',{name:`${fixture.title} next`,exact:true}).click();
 await expect(page).toHaveURL(new RegExp(`task=${fixture.next.id}`));
 await expect(page.getByRole('dialog',{name:'Task details',exact:true})).toBeVisible();
});

test('Projects reuse tracking facts and clear weekly hours on refresh failure before Retry',async({page})=>{
 await login(page);const fixture=await projectFixture(page);await page.goto('/projects');
 const card=page.locator('.project-card').filter({has:page.getByRole('heading',{name:fixture.title,exact:true})});
 const effort=card.getByRole('group',{name:'Weekly project effort',exact:true});
 await expect(effort).toContainText('8h');await expect(card).toContainText('Next task deadline');
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/fte/summary?*',async route=>{await gate;return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'FTE temporarily unavailable'}}});});
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(effort).toContainText('Loading weekly hours');await expect(effort).not.toContainText('8h');release();
 await expect(effort).toContainText('Weekly hours unavailable');
 await page.unroute('**/api/fte/summary?*');
 await page.getByRole('button',{name:'Retry weekly hours',exact:true}).click();
 await expect(effort).toContainText('8h');await expect(effort).toContainText('3h');
});

test('Action Center explains current blocked work and pending decisions, filters and opens the source',async({page})=>{
 await login(page);const fixture=await projectFixture(page);
 const decision=await command(page,{type:'CREATE_GOVERNANCE',fields:{kind:'DECISION',projectId:fixture.project.id,title:`${fixture.title} decision`,ownerId:fixture.ownerId,description:'Choose release date',mitigation:'',likelihood:1,impact:1,dueDate:'',status:'OPEN'}});
 let aggregateReads=0;await page.route('**/api/data',route=>{aggregateReads++;return route.abort();});
 await page.goto('/actions');
 const action=page.getByRole('article').filter({has:page.getByRole('heading',{name:`${fixture.title} blocked`,exact:true})});
 await expect(action).toContainText(fixture.title);await expect(action).toContainText(fixture.owner);
 await expect(action.getByText('Why this needs attention',{exact:true})).toBeVisible();
 await expect(action.getByText('Past due date',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:/^Governance/}).click();
 await expect(action).toHaveCount(0);
 const decisionAction=page.getByRole('article').filter({has:page.getByRole('heading',{name:`${fixture.title} decision`,exact:true})});
 await expect(decisionAction).toContainText('Proposed decision awaiting an outcome');
 await expect(decisionAction.getByRole('link',{name:'Open',exact:true})).toHaveAttribute('href',`/governance?record=${decision.id}`);
 expect(aggregateReads).toBe(0);await page.unroute('**/api/data');
 await decisionAction.getByRole('link',{name:'Open',exact:true}).click();
 await expect(page).toHaveURL(new RegExp(`record=${decision.id}`));
 await expect(page.locator('.governance-record').filter({has:page.getByRole('heading',{name:`${fixture.title} decision`,exact:true})})).toBeVisible();
});

test('mobile Member tracking respects available records and Thai layout; empty effort is explicit',async({page})=>{
 await page.setViewportSize({width:390,height:844});await login(page,'/','Mali · Demo');
 await expect(page.getByRole('region',{name:'Project tracking',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Create project',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'ภาษาไทย',exact:true}).click();
 await expect(page.getByRole('region',{name:'การติดตามโปรเจกต์',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.goto('/actions');
 await expect(page.locator('[data-action-category="access"]')).toHaveCount(0);
 await expect(page.locator('[data-action-kind="GOVERNANCE_DECISION"]')).toHaveCount(0);
 await expect(page.getByRole('button',{name:/การกำกับ/})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('project tracking distinguishes no tasks, no weekly records and no projects',async({page})=>{
 await login(page,'/projects');const body=await(await page.request.get('/api/data')).json();
 const title=`Empty ${crypto.randomUUID()}`;
 await command(page,{type:'CREATE_PROJECT',fields:{title,ownerId:body.session.actor.id}});
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 const card=page.locator('.project-card').filter({has:page.getByRole('heading',{name:title,exact:true})});
 await expect(card).toContainText('No active tasks');await expect(card).toContainText('No open task due today or later');
 await expect(card.getByRole('group',{name:'Weekly project effort',exact:true})).toContainText('No Plan or Actual entries recorded this week');
 await page.route('**/api/overview?*',async route=>{const response=await route.fetch(),body=await response.json();body.projects=[];await route.fulfill({response,json:body});});
 await page.goto('/');
 await expect(page.getByRole('region',{name:'Project tracking',exact:true})).toContainText('No projects yet');
});

test('Action Center keeps source navigation usable when names fail and retries the scoped catalog',async({page})=>{
 await page.route('**/api/task-context',route=>route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Catalog unavailable'}}}));
 await login(page,'/actions');
 const action=page.locator('[data-action-category="task"]').first();
 await expect(action).toContainText('Name unavailable in this scope');
 await expect(action.getByRole('link',{name:'Open',exact:true})).toHaveAttribute('href',/task=/);
 await expect(page.getByText('Names and projects are unavailable. Source items can still be opened.',{exact:true})).toBeVisible();
 await page.unroute('**/api/task-context');await page.getByRole('button',{name:'Retry names',exact:true}).click();
 await expect(action).not.toContainText('Name unavailable in this scope');
 await expect(action.locator('.action-source-facts')).toContainText('Demo');
});

test('Action Center loading and failure stay distinct from an empty filtered queue after Retry',async({page})=>{
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/actions?*',async route=>{await gate;return route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'Actions temporarily unavailable'}}});});
 await login(page,'/actions?category=task');
 await expect(page.getByText('Loading actions…',{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'No actions need attention',exact:true})).toHaveCount(0);
 const center=page.getByRole('region',{name:'Action Center',exact:true});
 release();await expect(center.getByRole('alert')).toContainText('Actions temporarily unavailable');
 await expect(page.getByRole('heading',{name:'No actions need attention',exact:true})).toHaveCount(0);
 await page.route('**/api/actions?*',route=>route.fulfill({json:{items:[],counts:{all:0,task:0,fte:0,governance:0,access:0},nextCursor:null}}));
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await expect(page.getByRole('heading',{name:'No actions need attention',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/^Tasks/})).toHaveAttribute('aria-pressed','true');
 await expect(center.getByRole('alert')).toHaveCount(0);
});
