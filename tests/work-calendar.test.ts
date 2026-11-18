import test from 'node:test';
import assert from 'node:assert/strict';
import {addWorkingDays,calendarCapacity,getCalendar,isWorkingDay,workingDaysBetween,validateCalendarDocument,type CalendarData} from '../src/domain/work-calendar.ts';
import {applyCalendarCommand,parseCalendarCommand} from '../src/domain/work-calendar-command.ts';
import {memberWeekSummary} from '../src/domain/fte-calculations.ts';
import {fixture,member} from './fixtures.ts';
import {applyFteCommand} from '../src/domain/fte-engine.ts';
const calendar:CalendarData={version:1,effectiveFrom:'2024-02-26',exceptions:[{date:'2024-03-01',name:'Company holiday',working:false},{date:'2024-03-02',name:'Special Saturday',working:true}]};
test('calendar offsets include leap dates, skip holidays, and include special weekends',()=>{
 assert.equal(addWorkingDays('2024-02-28',1,calendar),'2024-02-29');
 assert.equal(addWorkingDays('2024-03-01',0,calendar),'2024-03-02');
 assert.equal(addWorkingDays('2024-03-02',1,calendar),'2024-03-04');
 assert.deepEqual(workingDaysBetween('2024-02-29','2024-03-04',calendar),['2024-02-29','2024-03-02','2024-03-04']);
 assert.throws(()=>addWorkingDays('2023-02-29',0,calendar));
 assert.throws(()=>addWorkingDays('2024-03-01',-1,calendar));
});
test('capacity scales holidays and part time but explicit net overrides including zero are preserved',()=>{
 const holiday={...calendar,exceptions:calendar.exceptions.slice(0,1)};
 assert.equal(calendarCapacity({...member('a'),defaultWeeklyCapacityHours:40},[],'2024-02-26',holiday),32);
 assert.equal(calendarCapacity({...member('a'),defaultWeeklyCapacityHours:20},[],'2024-02-26',holiday),16);
 assert.equal(calendarCapacity(member('a'),[],'2024-02-26',holiday),null);
 const override={id:'o',memberId:'a',weekStart:'2024-02-26',capacityHours:0,reasonCategory:'LEAVE' as const,note:'',version:1,createdBy:'pm',createdAt:'',updatedAt:''};
 assert.equal(calendarCapacity({...member('a'),defaultWeeklyCapacityHours:40},[override],'2024-02-26',holiday),0);
 assert.equal(calendarCapacity(member('a'),[{...override,capacityHours:24}],'2024-02-26',holiday),24);
 assert.equal(isWorkingDay('2024-02-23',{...holiday,exceptions:[{date:'2024-02-23',working:false,name:'old'}]}),true);
});
test('calendar save authorizes PM, locks history, preserves effective date and materializes legacy state',()=>{
 const state=fixture(),beforeTasks=structuredClone(state.tasks),pm=state.members[0];
 const command=parseCalendarCommand({type:'SAVE_WORK_CALENDAR',version:0,exceptions:[{date:'2026-09-18',name:'Company day',working:false}]});
 assert.throws(()=>applyCalendarCommand(state,state.members[1],command,'2026-09-17T00:00:00Z'),/FORBIDDEN/);
 applyCalendarCommand(state,pm,command,'2026-09-17T00:00:00Z');
 assert.equal(getCalendar(state).effectiveFrom,'2026-09-14');assert.ok(state.current?.some(row=>row.kind==='workstream'));assert.deepEqual(state.tasks,beforeTasks);
 assert.throws(()=>applyCalendarCommand(state,pm,command,'2026-09-17T00:00:00Z'),/CONFLICT/);
 assert.throws(()=>applyCalendarCommand(state,pm,{...command,version:1,exceptions:[]},'2026-09-21T00:00:00Z'),/LOCKED/);
 applyCalendarCommand(state,pm,{...command,version:1},'2026-09-21T00:00:00Z');
 assert.equal(getCalendar(state).effectiveFrom,'2026-09-14');
 state.members[1].defaultWeeklyCapacityHours=40;
 assert.equal(memberWeekSummary(state,'alice','2026-09-07').capacityHours,40);
 assert.equal(memberWeekSummary(state,'alice','2026-09-14').capacityHours,32);
});
test('calendar commands reject extra keys, invalid dates, duplicates and oversized data',()=>{
 const command={type:'SAVE_WORK_CALENDAR',version:0,exceptions:[]};
 assert.throws(()=>parseCalendarCommand({...command,effectiveFrom:'2020-01-01'}));
 assert.throws(()=>parseCalendarCommand({...command,exceptions:[{date:'2026-02-30',name:'bad',working:false}]}));
 const row={date:'2026-09-18',name:'test',working:false};
 assert.throws(()=>parseCalendarCommand({...command,exceptions:[row,row]}));
 assert.throws(()=>parseCalendarCommand({...command,exceptions:[{...row,extra:true}]}));
 assert.throws(()=>parseCalendarCommand({...command,exceptions:Array(2001).fill(row)}));
});
test('new FTE allocations target leaves while existing parent allocations remain editable',()=>{
 const state=fixture();state.current=[{id:'hierarchy:task2',kind:'hierarchy',entityId:'task2',body:{parentId:'task1'}}];
 const command={type:'SAVE_FTE_PLAN' as const,id:'',expectedVersion:null,memberId:'alice',weekStart:'2026-09-14',workType:'BAU' as const,taskId:'task1',plannedHours:8};
 assert.throws(()=>applyFteCommand(state,state.members[0],command,'2026-09-17T00:00:00Z'),/leaf tasks/);
 state.fte.planAllocations.push({id:'old',memberId:'alice',weekStart:command.weekStart,workType:'BAU',taskId:'task1',plannedHours:4,version:1,createdBy:'pm',createdAt:'',updatedAt:''});
 applyFteCommand(state,state.members[0],{...command,id:'old',expectedVersion:1},'2026-09-17T00:00:00Z');
 assert.equal(state.fte.planAllocations[0].plannedHours,8);
});
test('persisted calendar rejects corruption at the reader boundary without mutating state',()=>{
 const state=fixture();applyCalendarCommand(state,state.members[0],{type:'SAVE_WORK_CALENDAR',version:0,exceptions:[]},'2026-09-17T00:00:00Z');
 const snapshot=structuredClone(state);validateCalendarDocument(state);assert.deepEqual(state,snapshot);
 const valid={kind:'calendar',version:1,effectiveFrom:'2026-09-14',exceptions:[{date:'2026-09-18',name:'Company holiday',working:false}]};
 const invalid=[{kind:'calendar'},{...valid,kind:'template'},{...valid,version:0},{...valid,version:1.5},{...valid,effectiveFrom:'2026-09-15'},{...valid,effectiveFrom:'2026-02-30'},{...valid,extra:1},{...valid,exceptions:Array(2001).fill(valid.exceptions[0])},{...valid,exceptions:[valid.exceptions[0],valid.exceptions[0]]},...['date','name','working'].map(key=>({...valid,exceptions:[{...valid.exceptions[0],[key]:null}]})),{...valid,exceptions:[{...valid.exceptions[0],name:'x'.repeat(161)}]},{...valid,exceptions:[{...valid.exceptions[0],date:'2026-02-30'}]},{...valid,exceptions:[{...valid.exceptions[0],working:'false'}]}];
 for(const document of invalid){const broken=structuredClone(state);broken.current!.find(row=>row.entityId==='calendar')!.body.document=document;assert.throws(()=>getCalendar(broken),/STATE_DATA/);}
 for(const patch of [{entityId:'other'},{kind:'login'},{id:'planning:other'},{body:{id:'other',document:valid}}]){const broken=structuredClone(state);Object.assign(broken.current!.find(row=>row.entityId==='calendar')!,patch);assert.throws(()=>validateCalendarDocument(broken),/STATE_DATA/);}
 const duplicate=structuredClone(state);duplicate.current!.push(structuredClone(duplicate.current!.find(row=>row.entityId==='calendar')!));assert.throws(()=>validateCalendarDocument(duplicate),/STATE_DATA/);
});
