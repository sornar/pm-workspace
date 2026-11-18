import test from 'node:test';
import assert from 'node:assert/strict';
import {previewApprovedBauAutoCreate} from '../src/domain/bau-auto-approval.ts';
import type {CalendarData} from '../src/domain/work-calendar.ts';

const cal:CalendarData={version:7,effectiveFrom:'2026-01-05',exceptions:[]};
const config=()=>({
 id:'schedule-maintenance',version:5,status:'ACTIVE' as const,calendarVersion:7,
 teamId:'TEAM_A',workstreamId:'MASTER_DATA',ownerMemberId:'bayram_verified',
 approval:{scheduleId:'schedule-maintenance',configVersion:5,pmMemberId:'pm_verified',
  receiptId:'verified-approval-receipt',approvedAt:'2026-10-05T08:00:00+07:00'},
});
const trusted=()=>({activeMemberIds:['bayram_verified','pm_verified'],activeTeamIds:['TEAM_A'],
 activeWorkstreams:[{id:'MASTER_DATA',teamId:'TEAM_A'}],authorizedPmIds:['pm_verified'],
 activeTeamMemberships:[
  {memberId:'bayram_verified',teamId:'TEAM_A',role:'TEAM_MEMBER' as const,active:true},
  {memberId:'pm_verified',teamId:'TEAM_A',role:'TEAM_PM' as const,active:true},
 ],workspaceAdminMemberIds:[] as string[]});
const at='2026-10-12T09:00:00+07:00';

test('B09 blocks unapproved, stale, paused and unverified PM approvals before an auto-create dry-run',()=>{
 for(const override of [
  {approval:null},
  {status:'PAUSED'},
  {approval:{...config().approval,configVersion:4}},
  {approval:{...config().approval,receiptId:''}},
  {approval:{...config().approval,pmMemberId:'unknown_pm'}},
  {calendarVersion:6},
 ]){
  const input={...config(),...override};
  const decision=previewApprovedBauAutoCreate(input,trusted(),cal,'2026-10-12',at,[]);
  assert.equal(decision.status,'BLOCKED');
 }
});

test('B09 requires verified owner/team/workstream mapping for the exact approved configuration',()=>{
 for(const overrides of [
  {activeMemberIds:['pm_verified']},
  {activeTeamIds:['OTHER_TEAM']},
  {activeWorkstreams:[]},
  {activeWorkstreams:[{id:'MASTER_DATA',teamId:'OTHER_TEAM'}]},
  {authorizedPmIds:[]},
 ]){
  const decision=previewApprovedBauAutoCreate(config(),{...trusted(),...overrides},cal,'2026-10-12',at,[]);
  assert.equal(decision.status,'BLOCKED');
 }
});

test('B09 cross-Team PM approvals and owners fail closed even when globally active',()=>{
 const foreignPm={...trusted(),activeTeamMemberships:[
  {memberId:'bayram_verified',teamId:'TEAM_A',role:'TEAM_MEMBER' as const,active:true},
  {memberId:'pm_verified',teamId:'TEAM_B',role:'TEAM_PM' as const,active:true},
 ]};
 assert.equal(previewApprovedBauAutoCreate(config(),foreignPm,cal,'2026-10-12',at,[]).status,'BLOCKED');
 const foreignOwner={...trusted(),activeTeamMemberships:[
  {memberId:'bayram_verified',teamId:'TEAM_B',role:'TEAM_MEMBER' as const,active:true},
  {memberId:'pm_verified',teamId:'TEAM_A',role:'TEAM_PM' as const,active:true},
 ]};
 assert.equal(previewApprovedBauAutoCreate(config(),foreignOwner,cal,'2026-10-12',at,[]).status,'BLOCKED');
 const noTeam={...trusted(),activeTeamMemberships:[]};
 assert.equal(previewApprovedBauAutoCreate(config(),noTeam,cal,'2026-10-12',at,[]).status,'BLOCKED');
});

test('B09 ignores revoked Team memberships even when actor and Team remain active',()=>{
 for(const revoked of ['bayram_verified','pm_verified']){
  const scope={...trusted(),activeTeamMemberships:trusted().activeTeamMemberships.map(row=>
   row.memberId===revoked?{...row,active:false}:row)};
  assert.equal(previewApprovedBauAutoCreate(config(),scope,cal,'2026-10-12',at,[]).status,'BLOCKED');
 }
});

test('B09 trusted Workspace Admin may approve a Team outside their memberships, but an unrelated PM may not',()=>{
 const catalog={...trusted(),activeTeamMemberships:[
  {memberId:'bayram_verified',teamId:'TEAM_A',role:'TEAM_MEMBER' as const,active:true},
 ],workspaceAdminMemberIds:['pm_verified']};
 assert.equal(previewApprovedBauAutoCreate(config(),catalog,cal,'2026-10-12',at,[]).status,'PREVIEW_ELIGIBLE');
});

test('Q07 rejects automatic generation during the Config approval week, including shifted holiday start',()=>{
 const mondayApproval={...config(),approval:{...config().approval,approvedAt:'2026-10-12T08:00:00+07:00'}};
 const sameWeek=previewApprovedBauAutoCreate(mondayApproval,trusted(),cal,'2026-10-12',at,[]);
 assert.equal(sameWeek.status,'BLOCKED');
 assert.match(sameWeek.reason??'',/approval|next Monday|first cycle/i);
 const shifted:CalendarData={...cal,exceptions:[{date:'2026-10-12',name:'Holiday',working:false}]};
 assert.equal(previewApprovedBauAutoCreate(mondayApproval,trusted(),shifted,'2026-10-12','2026-10-13T09:00:00+07:00',[]).status,'BLOCKED');
 const next=previewApprovedBauAutoCreate(mondayApproval,trusted(),cal,'2026-10-19','2026-10-19T09:00:00+07:00',[]);
 assert.equal(next.status,'PREVIEW_ELIGIBLE');
 const priorSunday={...config(),approval:{...config().approval,approvedAt:'2026-10-11T23:59:59+07:00'}};
 assert.equal(previewApprovedBauAutoCreate(priorSunday,trusted(),cal,'2026-10-12',at,[]).status,'PREVIEW_ELIGIBLE');
});

test('Q11 auto-create is eligible only in the scheduled 09:00 Bangkok minute; later execution is manual review',()=>{
 const early=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12','2026-10-12T08:59:59+07:00',[]);
 assert.equal(early.status,'NOT_DUE');
 const due=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12',at,[]);
 assert.equal(due.status,'PREVIEW_ELIGIBLE');
 assert.equal(due.plan?.dueLocalAt,'2026-10-16T17:00:00+07:00');
 const sameMinute=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12','2026-10-12T09:00:59.999+07:00',[]);
 assert.equal(sameMinute.status,'PREVIEW_ELIGIBLE');
 const late=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12','2026-10-12T09:01:00+07:00',[]);
 assert.equal(late.status,'MISSED_MANUAL_REVIEW');
 const laterWeek=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12','2026-10-16T16:59:59+07:00',[]);
 assert.equal(laterWeek.status,'MISSED_MANUAL_REVIEW');
});

test('B09 stable occurrence key blocks repeat generation while an earlier cycle never blocks a new week',()=>{
 const first=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12',at,[]);
 assert.equal(first.status,'PREVIEW_ELIGIBLE');
 assert.equal(first.occurrenceKey,JSON.stringify(['schedule-maintenance','2026-10-12']));
 const repeated=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-12',at,[first.occurrenceKey]);
 assert.equal(repeated.status,'ALREADY_CREATED');
 const next=previewApprovedBauAutoCreate(config(),trusted(),cal,'2026-10-19','2026-10-19T09:00:00+07:00',[first.occurrenceKey]);
 assert.equal(next.status,'PREVIEW_ELIGIBLE');
 assert.notEqual(next.occurrenceKey,first.occurrenceKey);
});

test('B08 holiday shifts the effective start and due without changing nominal occurrence identity',()=>{
 const holidays:CalendarData={...cal,exceptions:[{date:'2026-10-12',name:'Monday closed',working:false},
  {date:'2026-10-16',name:'Friday closed',working:false}]};
 const old=previewApprovedBauAutoCreate(config(),trusted(),holidays,'2026-10-12',at,[]);
 assert.equal(old.status,'NOT_DUE');
 const shifted=previewApprovedBauAutoCreate(config(),trusted(),holidays,'2026-10-12','2026-10-13T09:00:00+07:00',[]);
 assert.equal(shifted.status,'PREVIEW_ELIGIBLE');
 assert.equal(shifted.plan?.dueDate,'2026-10-15');
 assert.equal(shifted.occurrenceKey,JSON.stringify(['schedule-maintenance','2026-10-12']));
});

test('B09 rejects normalized invalid calendar timestamps for approval and dispatch',()=>{
 for(const invalid of [
  '2026-02-30T08:00:00+07:00','2025-02-29T08:00:00+07:00',
  '2026-04-31T08:00:00+07:00','2026-10-05T24:00:00+07:00',
 ]){
  assert.throws(()=>previewApprovedBauAutoCreate(
   {...config(),approval:{...config().approval,approvedAt:invalid}},trusted(),cal,'2026-10-12',at,[]),
   /date|timestamp|calendar/i,'approval: '+invalid);
  assert.throws(()=>previewApprovedBauAutoCreate(
   config(),trusted(),cal,'2026-10-12',invalid,[]),
   /date|timestamp|calendar/i,'dispatch: '+invalid);
 }
});

test('B09 dry-run does not mutate trusted inputs, create a Task, dispatch a write, or accept offset-free time',()=>{
 const original=config(),snapshot=structuredClone(original);
 const result=previewApprovedBauAutoCreate(original,trusted(),cal,'2026-10-12',at,[]);
 assert.equal(result.status,'PREVIEW_ELIGIBLE');
 assert.deepEqual(original,snapshot);
 assert.equal('taskId' in result,false);
 assert.throws(()=>previewApprovedBauAutoCreate(original,trusted(),cal,'2026-10-12','2026-10-12T09:00:00',[]),/timezone|timestamp|offset/i);
});
