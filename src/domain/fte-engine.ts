import {getCalendar} from './work-calendar.ts';
import {taskParents} from './task-hierarchy.ts';
import {createHash,randomUUID} from 'node:crypto';
import type {CommandResult,Member,State,Task} from './model.ts';
import type {FteCommand,FteCapacityOverride,WorkType} from './fte-model.ts';
import {actualEditDeadline,bangkokWeekStart,canEditActual,effectiveCapacityHours,validateCreditedClockDay} from './fte-calculations.ts';
import {fail} from './validation.ts';
import {accessEnforced,actorScope as deriveActorScope,canManageTask,canWriteVisibleTask,workspaceAdmin,type ActorScope} from './access.ts';
import {assertActualDateAllowedForTask,assertActualDeletePreservesDeliveryEvidence} from './task-schedule.ts';

const FTE_COMMANDS=new Set<FteCommand['type']>(['SET_MEMBER_CAPACITY','SET_TASK_SUPPORTERS','SET_CAPACITY_OVERRIDE','REQUEST_CAPACITY_ADJUSTMENT','DECIDE_CAPACITY_ADJUSTMENT','CANCEL_CAPACITY_ADJUSTMENT','SAVE_FTE_PLAN','DELETE_FTE_PLAN','REQUEST_FTE_PLAN_ADJUSTMENT','DECIDE_FTE_PLAN_ADJUSTMENT','CANCEL_FTE_PLAN_ADJUSTMENT','SAVE_FTE_ACTUAL','DELETE_FTE_ACTUAL','OPEN_FTE_BACKFILL','SUBMIT_FTE_WEEK','REVIEW_FTE_TASK','OVERRIDE_FTE_OWNER_REVIEW','FINALIZE_FTE_WEEK']);
export function isFteCommand(command:{type:string}):command is FteCommand{return FTE_COMMANDS.has(command.type as FteCommand['type']);}
const uid=(prefix:string)=>`${prefix}_${randomUUID()}`;
const ordered=(ids:string[])=>[...new Set(ids)].sort();
const same=(a:string[],b:string[])=>JSON.stringify(ordered(a))===JSON.stringify(ordered(b));
const monday=(weekStart:string)=>{if(bangkokWeekStart(weekStart)!==weekStart)fail('VALIDATION','Week start must be Monday.');};
const revision=(item:{version:number},version:number)=>{if(item.version!==version)fail('CONFLICT','ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณารีเฟรชและตรวจสอบก่อนบันทึกใหม่',409);};

function activeMember(state:State,id:string):Member {const member=state.members.find(m=>m.id===id&&m.active);if(!member)fail('VALIDATION','สมาชิกไม่พบหรือถูกระงับ');return member;}
function task(state:State,id:string):Task {const value=state.tasks.find(t=>t.id===id);if(!value)fail('NOT_FOUND','ไม่พบงาน',404);return value;}
function admin(state:State,actor:Member,scope:ActorScope){if(accessEnforced(state)?!workspaceAdmin(scope):actor.role!=='PM')fail('FORBIDDEN','เฉพาะ Workspace Admin ที่ดำเนินการนี้ได้',403);}
function currentSupporters(state:State,taskId:string):string[]{return state.fte.supporters.filter(row=>row.taskId===taskId&&row.active).map(row=>row.memberId).sort();}
function isParticipant(state:State,target:Task,memberId:string):boolean{return target.ownerId===memberId||state.fte.supporters.some(row=>row.taskId===target.id&&row.memberId===memberId&&row.active);}
function assertPlanEditable(weekStart:string,now:string){monday(weekStart);if(weekStart<bangkokWeekStart(now))fail('LOCKED','Past-week Plan is locked.',409);}
function assertPlanRelationship(state:State,actor:Member,scope:ActorScope,memberId:string,workType:WorkType,taskId:string):Task|null {
 activeMember(state,memberId);const enforced=accessEnforced(state);
 if(!taskId){if(workType==='PROJECT')fail('VALIDATION','PROJECT Plan requires a Task.');if(enforced?!workspaceAdmin(scope):actor.role!=='PM')fail('FORBIDDEN','Unallocated Plan is managed by Workspace Admin.',403);return null;}
 const target=task(state,taskId),manager=enforced?canManageTask(state,scope,target,'task.manage'):actor.role==='PM';if(!canWriteVisibleTask(state,scope,target))fail('FORBIDDEN','Task is outside your current Team scope.',403);if(target.workType!==workType)fail('VALIDATION','Plan Work Type must match Task Work Type.');if(!isParticipant(state,target,memberId))fail('VALIDATION','Planned member must be the Task Owner or an active Supporter.');if(!manager&&target.ownerId!==actor.id)fail('FORBIDDEN','Only the Task Owner or task manager can change Task Plan.',403);return target;
}
function anyMember(state:State,id:string):Member {const value=state.members.find(member=>member.id===id);if(!value)fail('NOT_FOUND','ไม่พบสมาชิก',404);return value;}
const clockMinutes=(value:string)=>{const match=/^(\d{2}):(\d{2})$/.exec(value);if(!match)fail('VALIDATION','Clock time must use HH:mm.');const hours=Number(match[1]),minutes=Number(match[2]);if(hours>23||minutes>59)fail('VALIDATION','Clock time is invalid.');return hours*60+minutes;};
function assertActualRelationship(state:State,memberId:string,workType:WorkType,taskId:string,note:string):Task|null {
 anyMember(state,memberId);
 if(!taskId){if(workType!=='ADHOC')fail('VALIDATION','BAU and PROJECT Actual require a Task.');if(!note.trim())fail('VALIDATION','Unallocated ADHOC Actual requires a note.');return null;}
 const target=task(state,taskId);if(target.workType!==workType)fail('VALIDATION','Actual Work Type must match Task Work Type.');if(!isParticipant(state,target,memberId))fail('VALIDATION','Actual member must be the Task Owner or an active Supporter.');return target;
}
function actualShape(entryMode:'DURATION'|'CLOCK',startTime:string,endTime:string,actualHours:number):number|null {
 if(entryMode==='DURATION'){if(startTime||endTime)fail('VALIDATION','Duration Actual cannot include clock times.');return null;}
 const start=clockMinutes(startTime),end=clockMinutes(endTime);if(end<=start)fail('VALIDATION','Clock end must be after start on the same day.');const elapsed=(end-start)/60;if(actualHours>elapsed+1e-9)fail('VALIDATION','Credited Actual cannot exceed elapsed clock time.');return elapsed;
}
function assertDailyActualLimit(state:State,memberId:string,workDate:string,actualHours:number,excludeId=''){const total=state.fte.actualEntries.filter(row=>row.memberId===memberId&&row.workDate===workDate&&row.id!==excludeId).reduce((sum,row)=>sum+row.actualHours,0)+actualHours;if(total>24+1e-9)fail('VALIDATION','Daily credited Actual cannot exceed 24 hours.');}
const weekSheetId=(memberId:string,weekStart:string)=>`fte-week:${memberId}:${weekStart}`;
function actualSectionHash(state:State,memberId:string,weekStart:string,taskId:string):string {
 const rows=state.fte.actualEntries.filter(row=>row.memberId===memberId&&row.taskId===taskId&&bangkokWeekStart(row.workDate)===weekStart).map(row=>({id:row.id,workDate:row.workDate,workType:row.workType,taskId:row.taskId,entryMode:row.entryMode,startTime:row.startTime,endTime:row.endTime,actualHours:row.actualHours,note:row.note})).sort((a,b)=>a.id.localeCompare(b.id));
 return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
function requiredReviewSections(state:State,memberId:string,weekStart:string):Map<string,{ownerId:string;hash:string}> {
 const ids=new Set(state.fte.actualEntries.filter(row=>row.memberId===memberId&&row.taskId&&bangkokWeekStart(row.workDate)===weekStart).map(row=>row.taskId));const result=new Map<string,{ownerId:string;hash:string}>();
 for(const taskId of ids){const target=task(state,taskId);if(target.ownerId===memberId)continue;result.set(taskId,{ownerId:target.ownerId,hash:actualSectionHash(state,memberId,weekStart,taskId)});}return result;
}
function reviewsReady(state:State,memberId:string,weekStart:string):boolean {
 for(const [taskId,section] of requiredReviewSections(state,memberId,weekStart)){const review=state.fte.ownerReviews.find(row=>row.memberId===memberId&&row.weekStart===weekStart&&row.taskId===taskId&&row.ownerId===section.ownerId);if(!review||!['APPROVED','OVERRIDDEN'].includes(review.status)||review.reviewedActualHash!==section.hash)return false;}return true;
}
function reviewWorkflowStatus(state:State,memberId:string,weekStart:string):'RETURNED'|'OWNER_REVIEW'|'READY_FOR_PM' {
 let pending=false;for(const [taskId,section] of requiredReviewSections(state,memberId,weekStart)){const review=state.fte.ownerReviews.find(row=>row.memberId===memberId&&row.weekStart===weekStart&&row.taskId===taskId&&row.ownerId===section.ownerId);if(review?.status==='RETURNED'&&review.reviewedActualHash===section.hash)return 'RETURNED';if(!review||!['APPROVED','OVERRIDDEN'].includes(review.status)||review.reviewedActualHash!==section.hash)pending=true;}return pending?'OWNER_REVIEW':'READY_FOR_PM';
}
function assertSubmitWindow(state:State,memberId:string,weekStart:string,now:string){monday(weekStart);const deadlineEnd=new Date(actualEditDeadline(weekStart)+'T23:59:59.999+07:00').toISOString(),reopen=state.fte.reopenWindows.some(row=>row.memberId===memberId&&row.weekStart===weekStart&&!row.closedAt&&row.expiresAt>now);if(now>deadlineEnd&&!reopen)fail('LOCKED','Actual submission period is locked.',409);}
function upsertOverride(state:State,actor:Member,memberId:string,weekStart:string,hours:number,reasonCategory:FteCapacityOverride['reasonCategory'],note:string,now:string):FteCapacityOverride {
 const existing=state.fte.capacityOverrides.find(row=>row.memberId===memberId&&row.weekStart===weekStart);
 if(existing){existing.capacityHours=hours;existing.reasonCategory=reasonCategory;existing.note=note;existing.version++;existing.updatedAt=now;return existing;}
 const row:FteCapacityOverride={id:uid('fte_cap'),memberId,weekStart,capacityHours:hours,reasonCategory,note,version:1,createdBy:actor.id,createdAt:now,updatedAt:now};state.fte.capacityOverrides.push(row);return row;
}

export function applyFteCommand(state:State,actor:Member,command:FteCommand,now:string,actorScope?:ActorScope):{result:CommandResult;detail:string;changes:Record<string,unknown>} {
 const scope=actorScope??deriveActorScope(state.access,actor),enforced=accessEnforced(state);
 const taskManager=(target:Task,capability:'task.manage'|'fte.review'='task.manage')=>enforced?canManageTask(state,scope,target,capability):actor.role==='PM';
 const actualManager=(memberId:string,taskIds:string[])=>actor.id!==memberId&&(enforced?(workspaceAdmin(scope)||(taskIds.length>0&&taskIds.every(id=>taskManager(task(state,id),'fte.review')))):actor.role==='PM');
 switch(command.type){
  case 'SET_MEMBER_CAPACITY':{
   admin(state,actor,scope);const member=state.members.find(m=>m.id===command.memberId);if(!member)fail('NOT_FOUND','ไม่พบสมาชิก',404);revision(member,command.memberVersion);
   const before=member.defaultWeeklyCapacityHours;member.defaultWeeklyCapacityHours=command.hours;member.version++;
   return {result:{id:member.id,version:member.version},detail:'กำหนดความจุรายสัปดาห์ของสมาชิก',changes:{before,after:command.hours}};
  }
  case 'SET_TASK_SUPPORTERS':{
   const target=task(state,command.taskId);if(!canWriteVisibleTask(state,scope,target)||!taskManager(target)&&target.ownerId!==actor.id)fail('FORBIDDEN','เฉพาะเจ้าของงานหรือผู้จัดการงานที่จัดการผู้สนับสนุนได้',403);
   const current=currentSupporters(state,target.id);if(!same(current,command.expectedMemberIds))fail('CONFLICT','Supporters changed; reload before saving.',409);
   const wanted=ordered(command.memberIds);if(wanted.includes(target.ownerId))fail('VALIDATION','เจ้าของงานไม่สามารถซ้ำเป็น Supporter');wanted.forEach(id=>activeMember(state,id));
   const before=current;for(const row of state.fte.supporters.filter(row=>row.taskId===target.id)){const active=wanted.includes(row.memberId);if(row.active!==active){row.active=active;row.version++;row.updatedAt=now;}}
   for(const memberId of wanted)if(!state.fte.supporters.some(row=>row.taskId===target.id&&row.memberId===memberId))state.fte.supporters.push({taskId:target.id,memberId,active:true,version:1,createdBy:actor.id,createdAt:now,updatedAt:now});
   return {result:{id:target.id,version:target.version},detail:'ปรับผู้สนับสนุนงาน',changes:{before,after:wanted}};
  }
  case 'SET_CAPACITY_OVERRIDE':{
   admin(state,actor,scope);activeMember(state,command.memberId);monday(command.weekStart);const before=state.fte.capacityOverrides.find(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart);const snapshot=before?structuredClone(before):null;
   const row=upsertOverride(state,actor,command.memberId,command.weekStart,command.hours,command.reasonCategory,command.note,now);
   return {result:{id:row.id,version:row.version},detail:'กำหนดความจุรายสัปดาห์แบบ override',changes:{before:snapshot,after:row}};
  }
  case 'REQUEST_CAPACITY_ADJUSTMENT':{
   monday(command.weekStart);const pending=state.fte.capacityRequests.find(row=>row.memberId===actor.id&&row.weekStart===command.weekStart&&row.status==='REQUESTED');if(pending)fail('CONFLICT','มีคำขอปรับ Capacity สำหรับสัปดาห์นี้ที่ยังรอดำเนินการ',409);
   const row={id:uid('fte_cap_req'),memberId:actor.id,weekStart:command.weekStart,currentCapacityHours:effectiveCapacityHours(actor,state.fte.capacityOverrides,command.weekStart,getCalendar(state)),requestedCapacityHours:command.requestedHours,reasonCategory:command.reasonCategory,reasonDetail:command.reasonDetail,status:'REQUESTED' as const,requestedBy:actor.id,requestedAt:now,decidedBy:'',decidedAt:'',decisionNote:'',version:1};state.fte.capacityRequests.push(row);
   return {result:{id:row.id,version:1},detail:'ส่งคำขอปรับ Capacity',changes:{request:row}};
  }
  case 'DECIDE_CAPACITY_ADJUSTMENT':{
   admin(state,actor,scope);const request=state.fte.capacityRequests.find(row=>row.id===command.id);if(!request)fail('NOT_FOUND','ไม่พบคำขอปรับ Capacity',404);revision(request,command.version);if(request.status!=='REQUESTED')fail('INVALID_STATE','คำขอนี้ไม่ได้รอดำเนินการแล้ว',409);
   const before=structuredClone(request);request.status=command.approved?'APPROVED':'REJECTED';request.decidedBy=actor.id;request.decidedAt=now;request.decisionNote=command.decisionNote;request.version++;
   let override:FteCapacityOverride|undefined;if(command.approved)override=upsertOverride(state,actor,request.memberId,request.weekStart,request.requestedCapacityHours,request.reasonCategory,request.reasonDetail,now);
   return {result:{id:request.id,version:request.version},detail:command.approved?'อนุมัติคำขอปรับ Capacity':'ปฏิเสธคำขอปรับ Capacity',changes:{before,after:request,...(override?{override}: {})}};
  }
  case 'CANCEL_CAPACITY_ADJUSTMENT':{
   const request=state.fte.capacityRequests.find(row=>row.id===command.id);if(!request)fail('NOT_FOUND','ไม่พบคำขอปรับ Capacity',404);revision(request,command.version);if(request.requestedBy!==actor.id)fail('FORBIDDEN','ยกเลิกได้เฉพาะคำขอของตนเอง',403);if(request.status!=='REQUESTED')fail('INVALID_STATE','คำขอนี้ไม่ได้รอดำเนินการแล้ว',409);
   const before=structuredClone(request);request.status='CANCELLED';request.decidedBy=actor.id;request.decidedAt=now;request.version++;
   return {result:{id:request.id,version:request.version},detail:'ยกเลิกคำขอปรับ Capacity',changes:{before,after:request}};
  }
  case 'SAVE_FTE_PLAN':{
   assertPlanEditable(command.weekStart,now);const target=assertPlanRelationship(state,actor,scope,command.memberId,command.workType,command.taskId);
   if(command.id){
    const row=state.fte.planAllocations.find(value=>value.id===command.id);if(!row)fail('NOT_FOUND','ไม่พบ Plan allocation',404);if(command.expectedVersion===null)fail('CONFLICT','Plan version is required for update.',409);revision(row,command.expectedVersion);
    if(row.memberId!==command.memberId||row.weekStart!==command.weekStart||row.workType!==command.workType||row.taskId!==command.taskId)fail('VALIDATION','Plan allocation identity cannot be changed.');
    const before=structuredClone(row);row.plannedHours=command.plannedHours;row.version++;row.updatedAt=now;
    return {result:{id:row.id,version:row.version},detail:'ปรับ Weekly Plan',changes:{before,after:row}};
   }
   if(command.expectedVersion!==null)fail('CONFLICT','New Plan must not provide an existing version.',409);
   if(command.taskId&&[...taskParents(state).values()].includes(command.taskId))fail('VALIDATION','Allocate new effort to leaf tasks only; this task has subtasks.');
   const duplicate=state.fte.planAllocations.some(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart&&(command.taskId?row.taskId===command.taskId:!row.taskId&&row.workType===command.workType));if(duplicate)fail('CONFLICT','Plan allocation already exists for this member/week/bucket.',409);
   const row={id:uid('fte_plan'),memberId:command.memberId,weekStart:command.weekStart,workType:command.workType,taskId:command.taskId,plannedHours:command.plannedHours,version:1,createdBy:actor.id,createdAt:now,updatedAt:now};state.fte.planAllocations.push(row);
   return {result:{id:row.id,version:1},detail:'สร้าง Weekly Plan',changes:{created:row,...(target?{taskId:target.id}:{})}};
  }
  case 'DELETE_FTE_PLAN':{
   const index=state.fte.planAllocations.findIndex(row=>row.id===command.id);if(index<0)fail('NOT_FOUND','ไม่พบ Plan allocation',404);const row=state.fte.planAllocations[index];assertPlanEditable(row.weekStart,now);const target=assertPlanRelationship(state,actor,scope,row.memberId,row.workType,row.taskId);revision(row,command.version);if(state.fte.planRequests.some(request=>request.allocationId===row.id))fail('CONFLICT','Plan with adjustment history cannot be deleted.',409);
   state.fte.planAllocations.splice(index,1);const entity=target??activeMember(state,row.memberId);
   return {result:{id:entity.id,version:entity.version},detail:'ลบ Weekly Plan',changes:{deleted:row}};
  }
  case 'REQUEST_FTE_PLAN_ADJUSTMENT':{
   const allocation=state.fte.planAllocations.find(row=>row.id===command.allocationId);if(!allocation)fail('NOT_FOUND','ไม่พบ Plan allocation',404);revision(allocation,command.allocationVersion);assertPlanEditable(allocation.weekStart,now);if(allocation.memberId!==actor.id)fail('FORBIDDEN','ส่งคำขอได้เฉพาะ Plan ของตนเอง',403);
   if(allocation.taskId){const target=task(state,allocation.taskId);if(target.ownerId===actor.id&&!canWriteVisibleTask(state,scope,target))fail('FORBIDDEN','Task is outside your current Team scope.',403);if(target.workType!==allocation.workType||!isParticipant(state,target,actor.id))fail('INVALID_STATE','คุณไม่ได้เป็น participant ที่ active ของ Task นี้',409);}else if(allocation.workType==='PROJECT')fail('INVALID_STATE','PROJECT Plan requires a Task.',409);
   if(state.fte.planRequests.some(row=>row.allocationId===allocation.id&&row.status==='REQUESTED'))fail('CONFLICT','มีคำขอปรับ Plan ที่ยังรอดำเนินการ',409);
   const row={id:uid('fte_plan_req'),allocationId:allocation.id,memberId:allocation.memberId,taskId:allocation.taskId,weekStart:allocation.weekStart,currentHours:allocation.plannedHours,requestedHours:command.requestedHours,reason:command.reason,status:'REQUESTED' as const,requestedBy:actor.id,requestedAt:now,decidedBy:'',decidedAt:'',decisionNote:'',version:1};state.fte.planRequests.push(row);
   return {result:{id:row.id,version:1},detail:'ส่งคำขอปรับ Weekly Plan',changes:{request:row}};
  }
  case 'DECIDE_FTE_PLAN_ADJUSTMENT':{
   const request=state.fte.planRequests.find(row=>row.id===command.id);if(!request)fail('NOT_FOUND','ไม่พบคำขอปรับ Plan',404);revision(request,command.version);if(request.status!=='REQUESTED')fail('INVALID_STATE','คำขอนี้ไม่ได้รอดำเนินการแล้ว',409);assertPlanEditable(request.weekStart,now);
   const allocation=state.fte.planAllocations.find(row=>row.id===request.allocationId);if(!allocation||allocation.memberId!==request.memberId||allocation.taskId!==request.taskId||allocation.weekStart!==request.weekStart||allocation.plannedHours!==request.currentHours)fail('CONFLICT','Plan baseline changed after this request. Reload before deciding.',409);
   let privileged:boolean;if(request.taskId){const target=task(state,request.taskId);if(!canWriteVisibleTask(state,scope,target))fail('FORBIDDEN','Task is outside your current Team scope.',403);if(!isParticipant(state,target,request.memberId))fail('CONFLICT','Task participant changed after this request.',409);privileged=taskManager(target);if(!privileged&&target.ownerId!==actor.id)fail('FORBIDDEN','เฉพาะ Task Owner หรือผู้จัดการงานที่อนุมัติคำขอนี้ได้',403);}else{admin(state,actor,scope);privileged=true;}if(!privileged&&actor.id===request.requestedBy)fail('FORBIDDEN','ไม่สามารถอนุมัติคำขอของตนเอง',403);
   const before=structuredClone(request);request.status=command.approved?'APPROVED':'REJECTED';request.decidedBy=actor.id;request.decidedAt=now;request.decisionNote=command.decisionNote;request.version++;
   if(command.approved){allocation.plannedHours=request.requestedHours;allocation.version++;allocation.updatedAt=now;}
   return {result:{id:request.id,version:request.version},detail:command.approved?'อนุมัติคำขอปรับ Weekly Plan':'ปฏิเสธคำขอปรับ Weekly Plan',changes:{before,after:request,...(command.approved?{allocation}: {})}};
  }
  case 'CANCEL_FTE_PLAN_ADJUSTMENT':{
   const request=state.fte.planRequests.find(row=>row.id===command.id);if(!request)fail('NOT_FOUND','ไม่พบคำขอปรับ Plan',404);revision(request,command.version);if(request.requestedBy!==actor.id)fail('FORBIDDEN','ยกเลิกได้เฉพาะคำขอของตนเอง',403);if(request.status!=='REQUESTED')fail('INVALID_STATE','คำขอนี้ไม่ได้รอดำเนินการแล้ว',409);
   const before=structuredClone(request);request.status='CANCELLED';request.decidedBy=actor.id;request.decidedAt=now;request.version++;
   return {result:{id:request.id,version:request.version},detail:'ยกเลิกคำขอปรับ Weekly Plan',changes:{before,after:request}};
  }
  case 'SAVE_FTE_ACTUAL':{
   anyMember(state,command.memberId);const existing=command.id?state.fte.actualEntries.find(row=>row.id===command.id):undefined;if(command.id&&!existing)fail('NOT_FOUND','ไม่พบ Actual entry',404);
   const managedTaskIds=[...new Set([existing?.taskId??'',command.taskId].filter(Boolean))],privileged=actualManager(command.memberId,managedTaskIds);if(actor.id!==command.memberId&&!privileged)fail('FORBIDDEN','สมาชิกแก้ Actual ได้เฉพาะของตนเอง หรือ Team ที่ได้รับสิทธิ์ FTE review',403);
   for(const taskId of managedTaskIds)if(!canWriteVisibleTask(state,scope,task(state,taskId)))fail('FORBIDDEN','Task is outside your current Team scope.',403);
   if(existing){if(command.expectedVersion===null)fail('CONFLICT','Actual version is required for update.',409);revision(existing,command.expectedVersion);if(existing.memberId!==command.memberId)fail('VALIDATION','Actual member cannot be changed.');if(!canEditActual(state,existing.memberId,existing.workDate,actor,now,privileged))fail('LOCKED','Actual period is locked.',409);}else if(command.expectedVersion!==null)fail('CONFLICT','New Actual must not provide an existing version.',409);
   if(!canEditActual(state,command.memberId,command.workDate,actor,now,privileged))fail('LOCKED','Actual period is locked.',409);
   if(existing?.taskId&&existing.taskId!==command.taskId)assertActualDeletePreservesDeliveryEvidence(state,existing.taskId,existing.id);assertActualDateAllowedForTask(state,command.taskId,command.workDate);
   assertActualRelationship(state,command.memberId,command.workType,command.taskId,command.note);const elapsedHours=actualShape(command.entryMode,command.startTime,command.endTime,command.actualHours);assertDailyActualLimit(state,command.memberId,command.workDate,command.actualHours,existing?.id);
   if(existing){const before=structuredClone(existing);existing.workDate=command.workDate;existing.workType=command.workType;existing.taskId=command.taskId;existing.entryMode=command.entryMode;existing.startTime=command.startTime;existing.endTime=command.endTime;existing.elapsedHours=elapsedHours;existing.actualHours=command.actualHours;existing.note=command.note;existing.version++;existing.updatedAt=now;return {result:{id:existing.id,version:existing.version},detail:'แก้ไข Actual effort',changes:{before,after:existing}};}
   const row={id:uid('fte_actual'),memberId:command.memberId,workDate:command.workDate,workType:command.workType,taskId:command.taskId,entryMode:command.entryMode,startTime:command.startTime,endTime:command.endTime,elapsedHours,actualHours:command.actualHours,note:command.note,version:1,createdBy:actor.id,createdAt:now,updatedAt:now};state.fte.actualEntries.push(row);
   return {result:{id:row.id,version:1},detail:'บันทึก Actual effort',changes:{created:row}};
  }
  case 'DELETE_FTE_ACTUAL':{
   const index=state.fte.actualEntries.findIndex(row=>row.id===command.id);if(index<0)fail('NOT_FOUND','ไม่พบ Actual entry',404);const row=state.fte.actualEntries[index],privileged=actualManager(row.memberId,row.taskId?[row.taskId]:[]);if(actor.id!==row.memberId&&!privileged)fail('FORBIDDEN','สมาชิกแก้ Actual ได้เฉพาะของตนเอง หรือ Team ที่ได้รับสิทธิ์ FTE review',403);if(row.taskId&&!canWriteVisibleTask(state,scope,task(state,row.taskId)))fail('FORBIDDEN','Task is outside your current Team scope.',403);revision(row,command.version);if(!canEditActual(state,row.memberId,row.workDate,actor,now,privileged))fail('LOCKED','Actual period is locked.',409);assertActualDeletePreservesDeliveryEvidence(state,row.taskId,row.id);state.fte.actualEntries.splice(index,1);const entity=row.taskId?task(state,row.taskId):anyMember(state,row.memberId);
   return {result:{id:entity.id,version:entity.version},detail:'ลบ Actual effort',changes:{deleted:row}};
  }
  case 'OPEN_FTE_BACKFILL':{
   admin(state,actor,scope);anyMember(state,command.memberId);monday(command.weekStart);const deadlineEnd=new Date(actualEditDeadline(command.weekStart)+'T23:59:59.999+07:00').toISOString();if(now<=deadlineEnd)fail('INVALID_STATE','Exceptional Backfill is available only after the normal Actual grace period.',409);if(command.expiresAt<=now)fail('VALIDATION','Backfill expiry must be in the future.');
   if(state.fte.reopenWindows.some(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart&&!row.closedAt&&row.expiresAt>now))fail('CONFLICT','An active backfill window already exists.',409);
   let sheet=state.fte.weekSheets.find(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart);const sheetBefore=sheet?structuredClone(sheet):null;if(sheet){sheet.status='REOPENED';sheet.version++;sheet.closedAt='';sheet.closedBy='';}else{sheet={memberId:command.memberId,weekStart:command.weekStart,status:'REOPENED',version:1,submittedAt:'',closedAt:'',closedBy:''};state.fte.weekSheets.push(sheet);}
   const row={id:uid('fte_reopen'),memberId:command.memberId,weekStart:command.weekStart,reasonCategory:command.reasonCategory,reasonDetail:command.reasonDetail,openedBy:actor.id,openedAt:now,expiresAt:command.expiresAt,closedAt:'',version:1};state.fte.reopenWindows.push(row);
   return {result:{id:row.id,version:1},detail:'เปิด Exceptional Backfill',changes:{sheetBefore,sheetAfter:sheet,reopen:row}};
  }
  case 'SUBMIT_FTE_WEEK':{
   const memberId=actor.id;assertSubmitWindow(state,memberId,command.weekStart,now);let sheet=state.fte.weekSheets.find(row=>row.memberId===memberId&&row.weekStart===command.weekStart);if(sheet&&!['OPEN','RETURNED','REOPENED'].includes(sheet.status))fail('INVALID_STATE','Week is already submitted or closed.',409);
   const entries=state.fte.actualEntries.filter(row=>row.memberId===memberId&&bangkokWeekStart(row.workDate)===command.weekStart);for(const workDate of new Set(entries.map(row=>row.workDate))){const clocks=entries.filter(row=>row.workDate===workDate&&row.entryMode==='CLOCK').map(row=>({startTime:row.startTime,endTime:row.endTime,actualHours:row.actualHours}));if(clocks.length)validateCreditedClockDay(clocks);}
   if(sheet){sheet.version++;sheet.submittedAt=now;sheet.closedAt='';sheet.closedBy='';}else{sheet={memberId,weekStart:command.weekStart,status:'SUBMITTED',version:1,submittedAt:now,closedAt:'',closedBy:''};state.fte.weekSheets.push(sheet);}const generation=sheet.version;
   const sections=requiredReviewSections(state,memberId,command.weekStart);for(const [taskId,section] of sections){let review=state.fte.ownerReviews.find(row=>row.memberId===memberId&&row.weekStart===command.weekStart&&row.taskId===taskId);if(review){const preserve=review.ownerId===section.ownerId&&['APPROVED','OVERRIDDEN'].includes(review.status)&&review.reviewedActualHash===section.hash;review.ownerId=section.ownerId;review.reviewedSubmissionVersion=generation;review.reviewedActualHash=section.hash;review.version++;if(!preserve){review.status='PENDING';review.comment='';review.decidedAt='';}}else{review={id:uid('fte_review'),memberId,weekStart:command.weekStart,taskId,ownerId:section.ownerId,status:'PENDING',reviewedSubmissionVersion:generation,reviewedActualHash:section.hash,comment:'',decidedAt:'',version:1};state.fte.ownerReviews.push(review);}}
   sheet.status=reviewsReady(state,memberId,command.weekStart)?'READY_FOR_PM':'OWNER_REVIEW';return {result:{id:weekSheetId(memberId,command.weekStart),version:sheet.version},detail:'ส่ง Weekly Actual เพื่อตรวจ',changes:{status:sheet.status,reviewTasks:[...sections.keys()]}};
  }
  case 'REVIEW_FTE_TASK':{
   const review=state.fte.ownerReviews.find(row=>row.id===command.id);if(!review)fail('NOT_FOUND','ไม่พบ Owner review',404);revision(review,command.version);if(review.ownerId!==actor.id)fail('FORBIDDEN','เฉพาะ Task Owner ที่ได้รับมอบหมายให้ review รายการนี้',403);const target=task(state,review.taskId);if(target.ownerId!==actor.id)fail('CONFLICT','Task Owner changed after submission.',409);if(review.status!=='PENDING')fail('INVALID_STATE','Review นี้ไม่ได้รอการตัดสินใจ',409);if(actualSectionHash(state,review.memberId,review.weekStart,review.taskId)!==review.reviewedActualHash)fail('CONFLICT','Actual section changed after submission.',409);
   review.status=command.approved?'APPROVED':'RETURNED';review.comment=command.comment;review.decidedAt=now;review.version++;const sheet=state.fte.weekSheets.find(row=>row.memberId===review.memberId&&row.weekStart===review.weekStart);if(!sheet)fail('INVALID_STATE','Missing week sheet.',409);sheet.status=command.approved?reviewWorkflowStatus(state,review.memberId,review.weekStart):'RETURNED';sheet.version++;
   return {result:{id:review.id,version:review.version},detail:command.approved?'Task Owner อนุมัติ Actual':'Task Owner ส่ง Actual กลับแก้ไข',changes:{review:structuredClone(review),weekStatus:sheet.status}};
  }
  case 'OVERRIDE_FTE_OWNER_REVIEW':{
   admin(state,actor,scope);const review=state.fte.ownerReviews.find(row=>row.id===command.id);if(!review)fail('NOT_FOUND','ไม่พบ Owner review',404);revision(review,command.version);if(actualSectionHash(state,review.memberId,review.weekStart,review.taskId)!==review.reviewedActualHash)fail('CONFLICT','Actual section changed after submission.',409);if(['APPROVED','OVERRIDDEN'].includes(review.status))fail('INVALID_STATE','Review นี้เสร็จแล้ว',409);
   review.status='OVERRIDDEN';review.comment=command.reason;review.decidedAt=now;review.version++;const sheet=state.fte.weekSheets.find(row=>row.memberId===review.memberId&&row.weekStart===review.weekStart);if(!sheet)fail('INVALID_STATE','Missing week sheet.',409);sheet.status=reviewWorkflowStatus(state,review.memberId,review.weekStart);sheet.version++;
   return {result:{id:review.id,version:review.version},detail:'PM override Owner review',changes:{review:structuredClone(review),weekStatus:sheet.status}};
  }
  case 'FINALIZE_FTE_WEEK':{
   admin(state,actor,scope);const sheet=state.fte.weekSheets.find(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart);if(!sheet)fail('NOT_FOUND','ไม่พบ Weekly sheet',404);revision(sheet,command.version);if(sheet.status!=='READY_FOR_PM')fail('INVALID_STATE','Week is not ready for PM final review.',409);
   const before=structuredClone(sheet);sheet.status=command.approved?'CLOSED':'RETURNED';sheet.version++;if(command.approved){sheet.closedAt=now;sheet.closedBy=actor.id;for(const window of state.fte.reopenWindows.filter(row=>row.memberId===command.memberId&&row.weekStart===command.weekStart&&!row.closedAt)){window.closedAt=now;window.version++;}}else{sheet.closedAt='';sheet.closedBy='';}
   return {result:{id:weekSheetId(command.memberId,command.weekStart),version:sheet.version},detail:command.approved?'PM ปิด Weekly Actual':'PM ส่ง Weekly Actual กลับแก้ไข',changes:{before,after:sheet,comment:command.comment}};
  }
 }
}
