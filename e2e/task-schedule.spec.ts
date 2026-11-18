import {test,expect,type Page} from '@playwright/test';
import type {Task} from '../src/domain/model.ts';

async function login(page:Page,name:RegExp){await page.goto('/tasks');await page.getByRole('button',{name}).click();await expect(page.getByTestId('desktop-sidebar')).toBeAttached();await page.getByRole('button',{name:'English',exact:true}).click();}
async function command(page:Page,command:Record<string,unknown>,expectedStatus=200){
 const auth=await page.request.get('/api/auth/status').then(r=>r.json());
 const response=await page.request.post('/api/commands',{headers:{Origin:new URL(page.url()).origin,'X-CSRF-Token':auth.csrf},data:{requestId:`schedule-e2e-${crypto.randomUUID()}`,command}});
 const payload=await response.json();expect(response.status(),JSON.stringify(payload)).toBe(expectedStatus);return payload.result as {id:string;version:number};
}
const bangkokDate=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const shift=(value:string,days:number)=>{const date=new Date(value+'T00:00:00Z');date.setUTCDate(date.getUTCDate()+days);return date.toISOString().slice(0,10);};

async function openTask(page:Page,title:string){await page.goto('/tasks');await page.getByRole('button',{name:title,exact:true}).click();const dialog=page.getByRole('dialog',{name:'Task details',exact:true});await expect(dialog).toBeVisible();return dialog;}

test('Task Schedule keeps lifecycle dates separate from FTE execution and closes from real Actual evidence',async({page})=>{
 await login(page,/Pakkad · Demo PM/);const today=bangkokDate(),title=`Schedule lifecycle ${Date.now()}`,due=shift(today,3);
 const created=await command(page,{type:'CREATE_TASK',fields:{title,workstream:'MASTER_DATA',workType:'BAU',estimatedHours:8,plannedStartDate:today,dueDate:due}});
 await command(page,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:'demo_pm',workDate:today,workType:'BAU',taskId:created.id,entryMode:'CLOCK',startTime:'09:00',endTime:'11:00',actualHours:1.5,note:'Execution evidence'});
 await command(page,{type:'TRANSITION_TASK',id:created.id,version:created.version,status:'IN_PROGRESS'});
 let dialog=await openTask(page,title);const schedule=dialog.getByRole('region',{name:'Task schedule performance'});await expect(schedule).toBeVisible();
 for(const label of ['Planned Start','Due','Work Started','Work Finished','Closed'])await expect(schedule.getByText(label,{exact:true})).toBeVisible();
 await expect(schedule).toContainText('FTE Actual');await expect(schedule.getByText('Work Finished',{exact:true}).locator('..')).toContainText('—');
 await dialog.getByLabel('Change task status').selectOption('DONE');await expect(schedule).toContainText('CLOSED');
 dialog=await openTask(page,title);const closed=dialog.getByRole('region',{name:'Task schedule performance'});await expect(closed).toContainText('CLOSED');await expect(closed).toContainText('On time');await expect(closed.getByText('Work Finished',{exact:true}).locator('..')).not.toContainText('—');await expect(closed.getByText('Closed',{exact:true}).locator('..')).not.toContainText('—');
 const fte=await page.request.get(`/api/fte/task?taskId=${encodeURIComponent(created.id)}`).then(r=>r.json());expect(fte.actualEntries[0].workDate).toBe(today);expect(fte.actualEntries[0].startTime).toBe('09:00');expect(fte.actualEntries[0].endTime).toBe('11:00');expect(fte.actualEntries[0].elapsedHours).toBe(2);expect(fte.actualEntries[0].actualHours).toBe(1.5);expect(fte.schedule.latestDelivery.workFinishedDate).toBe(today);
});

test('Task Owner requests a post-start Due change and PM approves it through the audited schedule UI',async({page,browser})=>{
 test.setTimeout(120_000);
 await login(page,/Pakkad · Demo PM/);const now=Date.now(),today=bangkokDate(),title=`Schedule due request ${now}`,due=shift(today,3),requestedDue=shift(today,6),memberName=`Schedule Owner ${now}`;
 const invited=await command(page,{type:'INVITE_MEMBER',name:memberName,email:`schedule-owner-${now}@example.invalid`,role:'MEMBER'});
 const created=await command(page,{type:'CREATE_TASK',fields:{title,workstream:'MASTER_DATA',ownerId:invited.id,workType:'BAU',estimatedHours:8,plannedStartDate:today,dueDate:due}});
 const memberContext=await browser.newContext(),member=await memberContext.newPage();await login(member,new RegExp(memberName));
 await command(member,{type:'SAVE_FTE_ACTUAL',expectedVersion:null,memberId:invited.id,workDate:today,workType:'BAU',taskId:created.id,entryMode:'DURATION',startTime:'',endTime:'',actualHours:2,note:'Started work'});
 await command(member,{type:'TRANSITION_TASK',id:created.id,version:created.version,status:'IN_PROGRESS'});
 const memberDialog=await openTask(member,title);const memberSchedule=memberDialog.getByRole('region',{name:'Task schedule performance'});await memberSchedule.getByLabel('New Task Due').fill(requestedDue);await memberSchedule.getByLabel('Due change reason').selectOption('EXTERNAL_DEPENDENCY');await memberSchedule.getByLabel('Due change detail').fill('Supplier dependency moved the committed date');await memberSchedule.getByRole('button',{name:'Request change',exact:true}).click();await expect(memberSchedule).toContainText('Pending Due change');
 const before=await member.request.get('/api/data').then(r=>r.json());expect(before.data.tasks.find((row:Task)=>row.id===created.id).dueDate).toBe(due);
 const pmDialog=await openTask(page,title);const pmSchedule=pmDialog.getByRole('region',{name:'Task schedule performance'});await expect(pmSchedule).toContainText('Pending Due change');await pmSchedule.getByRole('textbox',{name:'Decision note'}).fill('Dependency evidence accepted');await pmSchedule.getByRole('button',{name:'Approve',exact:true}).click();
 await expect.poll(async()=>{const body=await page.request.get('/api/data').then(r=>r.json());return body.data.tasks.find((row:Task)=>row.id===created.id)?.dueDate;}).toBe(requestedDue);
 await expect(pmSchedule).not.toContainText('Pending Due change');await memberContext.close();
});
