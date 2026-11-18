type ActivityDetail = {action:string;detail:string};

// Display-only translations for historical system messages. Never rewrite audit
// data or translate user-authored names embedded in those messages.
const messages:Record<string,Record<string,string>>={
 LOGIN_SUCCESS:{'เข้าสู่ระบบสำเร็จ':'Signed in successfully'},
 BIND_GOOGLE_ACCOUNT:{'เชื่อมบัญชี Google ที่ได้รับอนุญาต':'Linked an approved Google account'},
 REQUEST_GOOGLE_ACCESS:{'ส่งคำขอสมัครด้วย Google':'Requested access with Google'},
 REVIEW_SIGNUP:{'PM อนุมัติสมาชิกใหม่':'PM approved the new member','PM ปฏิเสธคำขอสมัคร':'PM rejected the signup request'},
 INVITE_MEMBER:{'เพิ่มบัญชีในรายชื่อที่อนุญาต':'Added an account to the approved member list'},
 UPDATE_MEMBER:{'ปรับสิทธิ์หรือข้อมูลสมาชิก':'Updated member permissions or details'},
 APPROVE_TASK:{'PM อนุมัติงาน':'PM approved the task'},
 RETURN_TASK:{'PM ส่งกลับให้แก้ไข':'PM returned the task for changes'},
 REQUEST_TASK_DUE_CHANGE:{'ส่งคำขอเปลี่ยนกำหนดส่งงาน':'Requested a Task Due change'},
 DECIDE_TASK_DUE_CHANGE:{'อนุมัติคำขอเปลี่ยนกำหนดส่งงาน':'Approved the Task Due change','ปฏิเสธคำขอเปลี่ยนกำหนดส่งงาน':'Rejected the Task Due change'},
 CHANGE_TASK_DUE:{'เปลี่ยนกำหนดส่งงาน':'Changed the Task Due date'},
 ADD_UPDATE:{'เพิ่มบันทึกความคืบหน้า':'Added a progress update'},
 SET_LINKS:{'ปรับงานที่เชื่อมโยง':'Updated linked tasks'},
 ARCHIVE_PROJECT:{'เก็บโปรเจกต์เข้าคลัง':'Archived the project','นำโปรเจกต์ออกจากคลัง':'Restored the project from the archive'},
};
const prefixes:Record<string,Record<string,string>>={
 CREATE_TASK:{'สร้างงาน: ':'Created task: '},CREATE_SUBTASK:{'สร้างงาน: ':'Created subtask: '},
 UPDATE_TASK:{'แก้ไขงาน: ':'Updated task: '},
 CREATE_PROJECT:{'สร้างโปรเจกต์: ':'Created project: '},UPDATE_PROJECT:{'แก้ไขโปรเจกต์: ':'Updated project: '},
 CREATE_WORKSTREAM:{'สร้างกลุ่มงาน: ':'Created workstream: '},UPDATE_WORKSTREAM:{'แก้ไขกลุ่มงาน: ':'Updated workstream: '},
 SET_WORKSTREAM_ACTIVE:{'เปิดใช้งานกลุ่มงาน: ':'Activated workstream: ','ปิดใช้งานกลุ่มงาน: ':'Deactivated workstream: '},
};
const statuses:Record<string,string>={NOT_STARTED:'Not started',IN_PROGRESS:'In progress',BLOCKED:'Blocked',IN_REVIEW:'In review',DONE:'Done',CANCELLED:'Cancelled'};
export function activityDetail(event:ActivityDetail,language:'th'|'en'):string {
 const planning:Record<string,[string,string]>={SAVE_PROJECT_TEMPLATE:['บันทึกแม่แบบโครงการ','Saved project template'],SUBMIT_PROJECT_TEMPLATE:['ส่งแม่แบบให้ PM ตรวจ','Submitted project template'],ARCHIVE_PROJECT_TEMPLATE:['เก็บแม่แบบเข้าคลัง','Archived project template'],DECIDE_PROJECT_TEMPLATE:['PM พิจารณาแม่แบบ','PM reviewed project template'],TEMPLATE_FROM_PROJECT:['สร้างแม่แบบจากโครงการ','Created template from project'],CREATE_PROJECT_PLAN:['สร้างแผนโครงการ','Created project plan'],SAVE_PROJECT_PLAN:['บันทึกแผนโครงการ','Saved project plan'],SUBMIT_PROJECT_PLAN:['ส่งแผนให้ PM ตรวจ','Submitted project plan'],DECIDE_PROJECT_PLAN:['PM พิจารณาแผนโครงการ','PM reviewed project plan']};
 const prefix=`${event.action}: `;
 if(planning[event.action]&&event.detail.startsWith(prefix))return `${planning[event.action][language==='th'?0:1]}: ${event.detail.slice(prefix.length)}`;
 if(event.action==='PROPOSE_DEFAULT_TEMPLATES'&&event.detail==='Proposed default templates for PM review')return language==='th'?'สร้างแม่แบบเริ่มต้นเพื่อให้ PM ตรวจ':'Proposed default templates for PM review';
 if(event.action==='SAVE_WORK_CALENDAR'&&event.detail==='Updated work calendar / ปรับปฏิทินทำงาน')return language==='th'?'ปรับปฏิทินทำงาน':'Updated work calendar';
 if(language==='th')return event.detail;
 const exact=messages[event.action]?.[event.detail];if(exact)return exact;
 for(const [prefix,english] of Object.entries(prefixes[event.action]??{})){
  if(event.detail.startsWith(prefix))return english+event.detail.slice(prefix.length);
 }
 if(event.action==='TRANSITION_TASK'){
  const match=/^เปลี่ยนสถานะ ([A-Z_]+) → ([A-Z_]+)$/.exec(event.detail);
  if(match)return `Changed status from ${statuses[match[1]]??match[1]} to ${statuses[match[2]]??match[2]}`;
 }
 return event.detail;
}
