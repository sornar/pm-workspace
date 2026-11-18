import type {Task} from './model.ts';
import {addDays} from './selectors.ts';

export type GanttZoom='day'|'week'|'month';
export interface GanttWindow {start:string;end:string;days:number;dayWidth:number;}
export interface GanttEntry {task:Task;start:string;end:string;milestone:boolean;reason?:string;}
const DAY=86_400_000;
export const dayDistance=(from:string,to:string)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/DAY);
export function isGanttDate(value:string):boolean{
 const time=Date.parse(`${value}T00:00:00Z`);
 return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
}
/** Use only recorded Planned Start and Due dates; creation time is not schedule evidence. */
export function ganttEntry(task:Task):GanttEntry|null{
 if(!isGanttDate(task.dueDate))return null;
 const start=isGanttDate(task.plannedStartDate)?task.plannedStartDate:'';
 if(!start)return {task,start:task.dueDate,end:task.dueDate,milestone:true,reason:'ยังไม่ได้กำหนด Planned Start แสดงเฉพาะกำหนดส่ง'};
 if(start>task.dueDate)return {task,start:task.dueDate,end:task.dueDate,milestone:true,reason:'Planned Start อยู่หลังกำหนดส่ง แสดงเฉพาะกำหนดส่ง'};
 return {task,start,end:task.dueDate,milestone:start===task.dueDate};
}
export function ganttWindow(anchor:string,zoom:GanttZoom):GanttWindow{
 const day=new Date(`${anchor}T00:00:00Z`).getUTCDay();
 const monday=addDays(anchor,-((day+6)%7));
 const start=zoom==='month'?`${anchor.slice(0,4)}-01-01`:addDays(monday,zoom==='day'?-7:-14);
 const end=zoom==='month'?`${anchor.slice(0,4)}-12-31`:addDays(start,zoom==='day'?27:83);
 return {start,end,days:dayDistance(start,end)+1,dayWidth:zoom==='day'?36:zoom==='week'?14:4};
}
export function ganttPlacement(entry:GanttEntry,window:GanttWindow){
 if(entry.end<window.start||entry.start>window.end)return null;
 const start=entry.start<window.start?window.start:entry.start;
 const end=entry.end>window.end?window.end:entry.end;
 return {left:dayDistance(window.start,start)*window.dayWidth,width:(dayDistance(start,end)+1)*window.dayWidth,clippedStart:start!==entry.start,clippedEnd:end!==entry.end};
}
export function ganttTicks(window:GanttWindow,zoom:GanttZoom):{date:string;left:number;width:number}[]{
 const ticks=[];
 for(let offset=0;offset<window.days;){
  const date=addDays(window.start,offset);
  const next=zoom==='month'?new Date(`${date}T00:00:00Z`):null;
  if(next)next.setUTCMonth(next.getUTCMonth()+1);
  const days=next?dayDistance(date,next.toISOString().slice(0,10)):zoom==='week'?7:1;
  ticks.push({date,left:offset*window.dayWidth,width:Math.min(days,window.days-offset)*window.dayWidth});offset+=days;
 }
 return ticks;
}
