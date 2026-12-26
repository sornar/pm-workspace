import type { Task } from './model.ts';
export function bangkokDate(date = new Date()): string {
 const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
 const get=(type:string)=>parts.find(p=>p.type===type)!.value;
 return `${get('year')}-${get('month')}-${get('day')}`;
}
export function addDays(date: string, count: number): string {const d=new Date(`${date}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+count);return d.toISOString().slice(0,10);}
export function isOpen(task: Pick<Task,'status'>): boolean {return task.status!=='DONE'&&task.status!=='CANCELLED';}
export type ReviewReason='BLOCKED'|'OVERDUE'|'IN_REVIEW';
/** Reasons available on both the workspace projection and the full weekly report. */
export function reviewTaskReasons(task:Pick<Task,'status'|'dueDate'>,today:string):ReviewReason[]{
 const reasons:ReviewReason[]=[];
 if(!isOpen(task))return reasons;
 if(task.status==='BLOCKED')reasons.push('BLOCKED');
 if(task.dueDate&&task.dueDate<today)reasons.push('OVERDUE');
 if(task.status==='IN_REVIEW')reasons.push('IN_REVIEW');
 return reasons;
}
export function isOpenWithoutDueDate(task: Task): boolean {return isOpen(task)&&!task.dueDate;}
export function isOverdue(task: Task, now = new Date()): boolean {return isOpen(task)&&!!task.dueDate&&task.dueDate<bangkokDate(now);}
export function isUpcoming(task: Task, now = new Date()): boolean {const today=bangkokDate(now);return isOpen(task)&&!!task.dueDate&&task.dueDate>=today&&task.dueDate<=addDays(today,7);}
export function projectProgress(tasks: Task[]): number | null {const active=tasks.filter(t=>t.status!=='CANCELLED');return active.length?Math.round(active.filter(t=>t.status==='DONE').length/active.length*100):null;}
export function projectTracking(projectId:string,tasks:readonly Task[],now=new Date()) {
 const active=tasks.filter(task=>task.projectId===projectId&&task.status!=='CANCELLED');
 const open=active.filter(isOpen),today=bangkokDate(now);
 const nextTask=open.filter(task=>task.dueDate&&task.dueDate>=today).sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.id.localeCompare(b.id))[0]??null;
 return {total:active.length,done:active.filter(task=>task.status==='DONE').length,open:open.length,blocked:open.filter(task=>task.status==='BLOCKED').length,overdue:open.filter(task=>!!task.dueDate&&task.dueDate<today).length,review:open.filter(task=>task.status==='IN_REVIEW').length,unscheduled:active.filter(isOpenWithoutDueDate).length,progress:projectProgress(active),nextTask};
}
export function thaiDate(value: string): string {return value?new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',year:'2-digit',timeZone:'Asia/Bangkok'}).format(new Date(`${value}T00:00:00+07:00`)):'ไม่ระบุกำหนด';}
export function thaiTimestamp(value: string): string {return new Intl.DateTimeFormat('th-TH',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Bangkok'}).format(new Date(value));}
