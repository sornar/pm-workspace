import test from 'node:test';
import assert from 'node:assert/strict';
import {activityDetail} from '../src/lib/i18n/activity.ts';

test('planning activity follows language without translating project titles',()=>{
 const event=Object.freeze({action:'SAVE_PROJECT_PLAN',detail:'SAVE_PROJECT_PLAN: โครงการ A'});
 assert.equal(activityDetail(event,'en'),'Saved project plan: โครงการ A');
 assert.equal(activityDetail(event,'th'),'บันทึกแผนโครงการ: โครงการ A');
 assert.equal(activityDetail({action:'SAVE_WORK_CALENDAR',detail:'Updated work calendar / ปรับปฏิทินทำงาน'},'en'),'Updated work calendar');
});

test('historical signup details follow the selected language without mutation',()=>{
 for(const [action,detail,english] of [
  ['REVIEW_SIGNUP','PM ปฏิเสธคำขอสมัคร','PM rejected the signup request'],
  ['REVIEW_SIGNUP','PM อนุมัติสมาชิกใหม่','PM approved the new member'],
  ['REQUEST_GOOGLE_ACCESS','ส่งคำขอสมัครด้วย Google','Requested access with Google'],
  ['INVITE_MEMBER','เพิ่มบัญชีในรายชื่อที่อนุญาต','Added an account to the approved member list'],
  ['REQUEST_TASK_DUE_CHANGE','ส่งคำขอเปลี่ยนกำหนดส่งงาน','Requested a Task Due change'],
  ['DECIDE_TASK_DUE_CHANGE','อนุมัติคำขอเปลี่ยนกำหนดส่งงาน','Approved the Task Due change'],
  ['DECIDE_TASK_DUE_CHANGE','ปฏิเสธคำขอเปลี่ยนกำหนดส่งงาน','Rejected the Task Due change'],
  ['CHANGE_TASK_DUE','เปลี่ยนกำหนดส่งงาน','Changed the Task Due date'],
 ]){
  const event=Object.freeze({action,detail});
  assert.equal(activityDetail(event,'en'),english);
  assert.equal(activityDetail(event,'th'),detail);
  assert.equal(event.detail,detail);
 }
});
test('system prefixes translate while user names and multiline titles remain exact',()=>{
 const title='งานลูกค้าไทย\nPM ปฏิเสธคำขอสมัคร';
 assert.equal(activityDetail({action:'CREATE_TASK',detail:'สร้างงาน: '+title},'en'),'Created task: '+title);
 assert.equal(activityDetail({action:'SET_WORKSTREAM_ACTIVE',detail:'ปิดใช้งานกลุ่มงาน: ทีมไทย'},'en'),'Deactivated workstream: ทีมไทย');
 assert.equal(activityDetail({action:'TRANSITION_TASK',detail:'เปลี่ยนสถานะ NOT_STARTED → IN_PROGRESS'},'en'),'Changed status from Not started to In progress');
});
test('unknown events and nonstandard details retain their original text',()=>{
 for(const event of [{action:'CUSTOM',detail:'PM ปฏิเสธคำขอสมัคร'},{action:'UPDATE_TASK',detail:'ข้อความที่ผู้ใช้เขียน'}])assert.equal(activityDetail(event,'en'),event.detail);
});
