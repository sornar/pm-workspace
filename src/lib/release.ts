import manifest from '../../package.json' with {type:'json'};

export interface ReleaseNote {
 version:string;
 date:string|null;
 th:string[];
 en:string[];
}

export interface ReleaseMetadata {
 version:string;
 summary:'Multi-team Platform';
 releasedAt:string|null;
 commit:string;
 deploymentId:string|null;
 buildContext:'local'|'preview'|'production'|'unknown';
 releases:ReleaseNote[];
}

export type BuildIdentity={kind:'commit'|'deployment';value:string}|{kind:'local'|'unknown';value:null};
export function resolveBuildIdentity(metadata:Pick<ReleaseMetadata,'commit'|'deploymentId'|'buildContext'>):BuildIdentity {
 if(/^[a-f0-9]{7,64}$/i.test(metadata.commit))return {kind:'commit',value:metadata.commit};
 if(metadata.deploymentId&&/^dpl_[A-Za-z0-9]{1,128}$/.test(metadata.deploymentId))return {kind:'deployment',value:metadata.deploymentId};
 return {kind:metadata.buildContext==='local'?'local':'unknown',value:null};
}

const platform:ReleaseNote={
 version:'2.0.0',
 date:null,
 th:[
  'สิทธิ์แบบ Workspace Admin, Team PM และ Team Member พร้อม Team-scoped access',
  'Project Team scope และ read model แบบ database-native สำหรับ Tasks, Actions, Search และ Portfolio',
  'Connected Outcomes เชื่อม KPI กับ Project/Task โดยตรวจสิทธิ์ทั้งสองฝั่ง',
  'Workflow Automation แบบ Team-scoped พร้อม In-app notification และ signed webhook delivery',
  'Enterprise provisioning ผ่าน SCIM หรือ Google Groups พร้อม deprovision safety และ explicit cutover'
 ],
 en:[
  'Workspace Admin, Team PM and Team Member authorization with Team-scoped access',
  'Project Team scopes and database-native read models for Tasks, Actions, Search and Portfolio',
  'Connected Outcomes link KPI delivery to Projects and Tasks with two-sided authorization',
  'Team-scoped Workflow Automation with in-app notifications and signed webhook delivery',
  'Enterprise provisioning through SCIM or Google Groups with deprovision safety and explicit cutover'
 ]
};

const current:ReleaseNote={
 version:manifest.version,
 date:process.env.NEXT_PUBLIC_RELEASED_AT||null,
 th:['Scheduled automation ยังคงตรวจสิทธิ์บนโดเมนของ production deployment','ตรวจสอบ migration ได้โดยไม่เปลี่ยน pending requests หรือสร้าง backup'],
 en:['Scheduled automation remains authenticated across production deployment URLs','Migration validation leaves pending requests and backups unchanged']
};

const history:ReleaseNote[]=[
 {version:'1.5.0',date:'2026-09-19',th:['Workflow Automation พร้อมเงื่อนไข Due/Overdue/Action Center','Notification แบบส่วนตัวและ signed webhook outbox พร้อม retry/dead-letter','Automation ปิดไว้เป็นค่าเริ่มต้นและบริหารผ่าน Settings'],en:['Workflow Automation for due, overdue and Action Center conditions','Private notifications and a signed webhook outbox with retry/dead-letter handling','Automation rules are disabled by default and administered through Settings']},
 {version:'1.4.0',date:'2026-09-19',th:['Connected Outcomes เชื่อม KPI กับ Project และ Task แบบ explicit','Portfolio แสดงความเชื่อมโยงผลลัพธ์โดยไม่อนุมานจากชื่อหรือทีม','Search รวม KPI และ PM workspace โดยยังคงขอบเขตสิทธิ์'],en:['Connected Outcomes explicitly link KPI records to Projects and Tasks','Portfolio surfaces delivery relationships without inferring links from names or Teams','Search combines KPI and PM workspace results while preserving authorization boundaries']},
 {version:'1.3.0',date:'2026-09-19',th:['ศูนย์รายการที่ต้องดำเนินการตามบทบาท','ค้นหาทั่วพื้นที่ทำงานด้วย Ctrl/Cmd+K','Saved Views ส่วนตัวสำหรับ Tasks และ FTE','Read-model API แบบแยกสำหรับงานที่ต้องติดตามและการค้นหา'],en:['Unified Action Center for role-aware follow-up work','Global workspace search with Ctrl/Cmd+K navigation','Personal Saved Views for Tasks and FTE','Additive read-model APIs for operational focus and scalability']},
 {version:'1.2.0',date:'2026-09-17',th:['Team → Workstream เป็นโครงสร้างกลางของ Task และ KPI','FTE Plan / Actual, Capacity, Requests และ Approval workflow','Project Templates, Work Calendar และ Project FTE Planning','Production persistence บน Supabase PostgreSQL พร้อม Transaction, Audit และ Request recovery','ปรับ CTA แบบ Modern Neutral พร้อมไอคอนการทำงานที่สม่ำเสมอ'],en:['Team → Workstream is the shared Task and KPI taxonomy','FTE Plan / Actual, capacity, requests and approval workflow','Project templates, work calendar and Project FTE planning','Production persistence on Supabase PostgreSQL with transactions, audit and request recovery','Modern neutral CTA hierarchy with consistent action icons']},
 {version:'1.1.0',date:'2026-09-14',th:['ทะเบียนความเสี่ยงและบันทึกการตัดสินใจของโปรเจกต์','มุมมอง Gantt รายวัน สัปดาห์ และเดือน','สร้างและแก้ไขกลุ่มงานใน Settings','สมัครผ่าน Google และรอ PM อนุมัติ','สลับภาษา TH/EN และแสดงประวัติเวลาบัญชี'],en:['Project risk register and decision log','Daily, weekly and monthly Gantt views','Create and edit workstreams in Settings','Google signup with PM approval','TH/EN language selection and account timestamps']},
 {version:'1.0.0',date:'2026-09-12',th:['จัดการงาน โปรเจกต์ การตรวจอนุมัติ และประวัติการแก้ไข','โหมดสาธิตในเครื่องและการเชื่อมต่อ Google Sheets รุ่นเดิม'],en:['Tasks, projects, approval reviews and activity history','Local demo mode and legacy Google Sheets integration']}
];

export const releaseMetadata:ReleaseMetadata={
 version:manifest.version,
 summary:'Multi-team Platform',
 releasedAt:current.date,
 commit:process.env.NEXT_PUBLIC_BUILD_SHA||'local',
 deploymentId:process.env.NEXT_PUBLIC_BUILD_DEPLOYMENT_ID||null,
 buildContext:process.env.NEXT_PUBLIC_BUILD_CONTEXT==='preview'||process.env.NEXT_PUBLIC_BUILD_CONTEXT==='production'||process.env.NEXT_PUBLIC_BUILD_CONTEXT==='unknown'?process.env.NEXT_PUBLIC_BUILD_CONTEXT:'local',
 releases:[current,platform,...history]
};
