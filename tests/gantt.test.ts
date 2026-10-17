import test from 'node:test';
import assert from 'node:assert/strict';
import {ganttEntry,ganttWindow,ganttPlacement,ganttTicks,dayDistance} from '../src/domain/gantt.ts';
import {task} from './fixtures.ts';

test('Gantt uses Planned Start and never treats creation time as schedule evidence',()=>{
 const entry=ganttEntry(task('gantt','alice',{createdAt:'2026-09-13T18:30:00Z',plannedStartDate:'2026-09-15',dueDate:'2026-09-17'}))!;
 assert.equal(entry.start,'2026-09-15');assert.equal(entry.end,'2026-09-17');assert.equal(entry.milestone,false);
 const dueOnly=ganttEntry(task('legacy','alice',{createdAt:'2026-09-01T00:00:00Z',plannedStartDate:'',dueDate:'2026-09-17'}))!;
 assert.equal(dueOnly.start,'2026-09-17');assert.equal(dueOnly.end,'2026-09-17');assert.equal(dueOnly.milestone,true);assert.match(dueOnly.reason??'',/Planned Start/);
});
test('missing and invalid deadlines are unscheduled; invalid schedule ranges become explicit deadline markers',()=>{
 assert.equal(ganttEntry(task('a','alice',{dueDate:''})),null);
 assert.equal(ganttEntry(task('a','alice',{dueDate:'2026-02-30'})),null);
 const entry=ganttEntry(task('a','alice',{plannedStartDate:'2026-09-14',dueDate:'2026-09-10'}))!;
 assert.equal(entry.start,'2026-09-10');assert.equal(entry.milestone,true);assert.ok(entry.reason);
 assert.ok(ganttEntry(task('a','alice',{plannedStartDate:'invalid',dueDate:'2026-09-10'}))?.reason);
});
test('same-day and month-boundary Planned Start durations occupy inclusive calendar days',()=>{
 const window={start:'2026-01-30',end:'2026-02-05',days:7,dayWidth:20};
 const entry=ganttEntry(task('a','alice',{plannedStartDate:'2026-01-31',dueDate:'2026-02-02'}))!;
 assert.deepEqual(ganttPlacement(entry,window),{left:20,width:60,clippedStart:false,clippedEnd:false});
 const same=ganttEntry(task('a','alice',{plannedStartDate:'2026-02-02',dueDate:'2026-02-02'}))!;
 assert.equal(same.milestone,true);assert.equal(ganttPlacement(same,window)?.width,20);
});
test('window clips long-running planned tasks and excludes dates wholly outside the view',()=>{
 const window={start:'2026-09-01',end:'2026-09-30',days:30,dayWidth:10};
 const entry=ganttEntry(task('a','alice',{plannedStartDate:'2026-08-01',dueDate:'2026-10-01'}))!;
 assert.deepEqual(ganttPlacement(entry,window),{left:0,width:300,clippedStart:true,clippedEnd:true});
 assert.equal(ganttPlacement({...entry,start:'2026-10-01'},window),null);
 assert.equal(ganttPlacement({...entry,end:'2026-08-31'},window),null);
});
test('week and month scales handle leap years without duplicate or missing days',()=>{
 const window=ganttWindow('2024-06-12','month');assert.equal(window.days,366);
 const ticks=ganttTicks(window,'month');assert.equal(ticks.length,12);assert.equal(ticks[1].width,29*window.dayWidth);
 assert.equal(ticks.reduce((total,t)=>total+t.width,0),window.days*window.dayWidth);
 const week=ganttWindow('2026-09-14','week');assert.equal(week.days,84);assert.equal(ganttTicks(week,'week').length,12);
 assert.equal(new Date(`${week.start}T00:00:00Z`).getUTCDay(),1);
 assert.equal(dayDistance('2026-12-31','2027-01-01'),1);
});
