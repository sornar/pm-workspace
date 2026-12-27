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
 releases:ReleaseNote[];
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
 date:null,
 th:[
  'SmartKPI NEXUS เปิดภาระงานและ KPI จากวาระประชุมทั้งในสำนักงาน 3D และรายการ 2D ดูทีม ผู้รับผิดชอบ แผน เวลาที่ใช้จริง และความจุรายสัปดาห์ แล้วเปิด FTE ตามทีมและสัปดาห์เดิม',
  'แยก KPI ที่ผูกกับงานโดยตรงออกจากรายการที่เชื่อมผ่านโปรเจกต์ แสดงเฉพาะรายการที่มีสิทธิ์ดู',
  'พื้นไม้ พรม กระจก และเงาใต้เฟอร์นิเจอร์มีรายละเอียดมากขึ้น ห้องต่าง ๆ ใช้พื้นผิวร่วมกัน และหยุดคำนวณท่าทางเมื่อพนักงานอยู่นอกมุมกล้องในโหมดที่ไม่ใช้เงาแบบเรียลไทม์',
 ],
 en:[
  'Open Workload and KPIs from the SmartKPI NEXUS meeting agenda in 3D or 2D. See the team, owner, planned and actual hours, and weekly capacity. Open the FTE report for the same team and week.',
  'See which KPIs link directly to a task and which come through its project. Only links you can access appear.',
  'Oak, rugs, glass and contact shadows add depth to the office. Rooms share surface textures. When live shadows are off, the worker skips pose calculations outside the camera view.',
 ],
};

const meetingStudio:ReleaseNote={
 version:'2.11.0',
 date:'2026-12-26',
 th:[
  'เลือกวาระจากโต๊ะประชุม 3D หรือรายการ 2D ดูงานติดปัญหา เกินกำหนด และรอตรวจในหน้าที่โหลด ยอดรวมไม่นับงานซ้ำ แล้วเปิด Weekly Project Review ตามโปรเจกต์ ทีม และสัปดาห์ที่เลือก',
  'กรองผล KPI ที่ประกาศแล้วตามกลุ่มต่ำกว่าเป้า ถึงเป้า และไม่มีคะแนน ดูผลต่างเมื่อมีงวดที่เทียบกันได้ แล้วเปิดงานที่เชื่อมโยง',
  'ย้ายมุมกล้องผ่านทางเดิน จัดปุ่มให้พ้นจอบนโต๊ะในแนวตั้ง และเพิ่มรายละเอียดแสง เงา กระจก และเฟอร์นิเจอร์',
 ],
 en:[
  'Open the meeting agenda at the 3D table or in the 2D list. Find tasks that are blocked, overdue or awaiting review on the loaded page. The total counts each task once. Open Weekly Project Review for the selected project, team and week.',
  'Filter published KPIs by results below target, at or above target, or without a score. Compare compatible periods and open linked work.',
  'Travel between rooms through the gallery. Portrait controls leave the table visible. Lighting, shadows, glazing and furniture have more detail.',
 ],
};
const meetingBrief:ReleaseNote={
 version:'2.10.0',
 date:'2026-12-26',
 th:[
  'สร้างและคัดลอกสรุปประชุมจาก Weekly Project Review ได้ทั้งไทยและอังกฤษ เมื่อเปิดใช้ ARSA ระบบจะส่งเฉพาะจำนวนงานเพื่อแนะนำคำถามสำหรับประชุม หากใช้ ARSA ไม่ได้ ยังสรุปจากรายงานได้',
  'ปรับมุมมองสำนักงาน 3D ให้เห็นป้ายห้อง Team และ Operations ชัดขึ้น โดยคงตำแหน่งในโหมดเดินและทางเลือก 2D',
 ],
 en:[
  'Create and copy a meeting brief in Thai or English from Weekly Project Review. When enabled, ARSA uses only task counts to suggest a discussion question. A local brief remains available without ARSA.',
  'In the 3D office, the Team and Operations signs are easier to read. Your walking position and the 2D option are unchanged.',
 ],
};

const officeWalk:ReleaseNote={
 version:'2.9.1',
 date:'2026-12-20',
 th:['ในโหมดเดินของสำนักงาน 3D เมื่อขยายหรือย่อมุมมอง ปรับขนาดหน้าจอ หรือปรับคุณภาพกราฟิก คุณจะอยู่ที่เดิมและหันไปทางเดิม'],
 en:['In the 3D office, Walk mode keeps your position and viewing direction when you expand or shrink the view, resize the window or change graphics quality.'],
};

const issueCenter:ReleaseNote={
 version:'2.9.0',
 date:'2026-12-19',
 th:['บันทึกปัญหาและติดตามผู้รับผิดชอบกับเวลา SLA ใน Issue Log','เปิด Change Log เพื่อดูสิ่งที่เปลี่ยนไปในแต่ละรุ่นและปัญหาที่คุณมีสิทธิ์ดู'],
 en:['Report problems and track owners and SLA deadlines in Issue Log.','Open Change Log to see each release and the linked issues you can access.'],
};

const officeFocus:ReleaseNote={
 version:'2.8.2',
 date:'2026-12-17',
 th:['ในสำนักงาน 3D เมื่อเปิดงานจากรายการ 2D แล้วกด Escape โฟกัสจะกลับไปยังงานเดิมหากยังอยู่ในรายการที่กรองไว้ กด Enter เพื่อเปิดอีกครั้งได้ทันที'],
 en:['In the 3D workspace, open a task from the 2D list and press Escape. Focus returns to the same row if it still matches your filters. Press Enter to reopen it.'],
};

const officeGpu:ReleaseNote={
 version:'2.8.1',
 date:'2026-12-16',
 th:['สำนักงาน 3D ระดับ Low เตรียมแสงและวัสดุพร้อมกันเพื่อให้เปิดห้องได้เร็วขึ้น รายการ 2D ยังคงตัวกรองงานเดิม'],
 en:['The 3D office prepares lighting and materials together on Low quality to open rooms faster. Your task filter stays in place in the 2D list.'],
};

const officeDaylight:ReleaseNote={
 version:'2.8.0',
 date:'2026-12-15',
 th:['สำนักงาน 3D ปรับแสงกลางวัน เงา และวัสดุของแต่ละห้อง จอแนวตั้งเห็นโต๊ะทำงานได้ทั่วขึ้น และสลับไปใช้รายการ 2D ได้โดยคงตัวกรองงานเดิม'],
 en:['The 3D office has new daylight, shadows and materials. A wider portrait view keeps more of each desk in sight. Switch to the 2D list without losing your task filter.'],
};

const officeStartup:ReleaseNote={
 version:'2.7.2',
 date:'2026-12-15',
 th:['สำนักงาน 3D ใช้ลายพื้นร่วมกันเพื่อลดงานวาดตอนเปิดฉาก โดยยังคงเงาของเฟอร์นิเจอร์ในแต่ละห้องและรายการ 2D ไว้'],
 en:['The 3D office reuses floor patterns to reduce drawing work on startup. Each room keeps its furniture shadows, and the 2D list remains available.'],
};

const officeFilters:ReleaseNote={
 version:'2.7.1',
 date:'2026-12-13',
 th:['เมื่อเปลี่ยนตัวกรองในสำนักงาน 3D ระบบจะเก็บฉากเดิมไว้และซ่อนงานชุดเก่าจนกว่าจะโหลดเสร็จ ใช้ Enter เพื่อเปิดงานจากฉากหรือรายการ 2D ได้'],
 en:['Changing filters in the 3D workspace keeps the scene open and clears the previous tasks while the next list loads. Press Enter to open a task in the scene or the 2D list.'],
};

const immersiveOffice:ReleaseNote={
 version:'2.7.0',
 date:'2026-12-13',
 th:['สำนักงาน 3D เชื่อม 6 ห้องกับงาน โปรเจกต์ KPI และงานประจำ เปิดข้อมูลได้จากผัง 2D เช่นกัน','เลือกโหมดเดินหรือหมุนดู ปรับแสงและคุณภาพตามอุปกรณ์'],
 en:['Explore six rooms in the 3D workspace or open the same tasks, projects, KPIs and BAU workflows in 2D.','Walk or orbit, switch lighting and adjust graphics for your device.'],
};

const savedLanguage:ReleaseNote={
 version:'2.6.2',
 date:'2026-12-13',
 th:['เมื่อบันทึกภาษาอังกฤษไว้ ระบบจะเปิดพื้นที่ทำงานด้วยภาษาที่เลือกโดยไม่เริ่มโหลดข้อมูลเริ่มต้นซ้ำ'],
 en:['With English saved, the workspace now opens in your chosen language without starting a second session request.'],
};

const weeklyTaskList:ReleaseNote={
 version:'2.6.1',
 date:'2026-12-13',
 th:['เปิดรายการงานจาก Weekly Project Review ได้เร็วขึ้นโดยคงโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือกไว้'],
 en:['Task lists open faster from Weekly Project Review and keep the selected project, team, and assignee.'],
};

const weeklyCounts:ReleaseNote={
 version:'2.6.0',
 date:'2026-12-13',
 th:['กดชื่อหรือจำนวนงานใน Weekly Project Review เพื่อเปิดรายการตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก ระบบคำนวณยอดงานเกินกำหนดได้เร็วขึ้นสำหรับโปรเจกต์ขนาดใหญ่'],
 en:['Select a queue name or task count in Weekly Project Review to see tasks for the selected project, team, and assignee. Overdue totals are faster to calculate for large projects.'],
};

const weeklyOpenDone:ReleaseNote={
 version:'2.5.0',
 date:'2026-12-12',
 th:['เปิดรายการงานที่ยังเปิดและงานเสร็จจาก Weekly Project Review โดยคงโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก'],
 en:['View open and completed tasks from Weekly Project Review with the selected project, team, and assignee.'],
};

const operationalReads:ReleaseNote={
 version:'2.4.1',
 date:'2026-12-12',
 th:['ลดเวลาประมวลผลงานใน Action Center และ Search สำหรับพื้นที่ทำงานที่มีงานจำนวนมาก'],
 en:['Reduce task processing time in Action Center and Search for large workspaces.'],
};

const weeklyCsv:ReleaseNote={
 version:'2.4.0',
 date:'2026-12-12',
 th:['ดาวน์โหลดจำนวนงานเปิดที่ยังไม่มีกำหนดส่งใน CSV ของ Weekly Project Review ตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก'],
 en:['Export the count of open tasks without a due date in the Weekly Project Review CSV using the selected project, team, and assignee.'],
};

const weeklyUndated:ReleaseNote={
 version:'2.3.0',
 date:'2026-12-11',
 th:['เปิดคิวงานที่ยังไม่มีกำหนดส่งจาก Weekly Project Review ด้วยโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก'],
 en:['Open tasks without a due date from Weekly Project Review using the selected project, team, and assignee.'],
};

const weeklyAssignee:ReleaseNote={
 version:'2.2.0',
 date:'2026-12-11',
 th:['เลือกผู้รับผิดชอบใน Weekly Project Review เพื่อดูยอดและเปิดคิวงานติดปัญหา เกินกำหนด หรือรอตรวจของคนนั้นในโปรเจกต์และทีมที่เลือก'],
 en:['Filter Weekly Project Review by assignee to see their blocked, overdue, and in-review totals and open the matching task queues.'],
};

const weeklyQueues:ReleaseNote={
 version:'2.1.0',
 date:'2026-12-10',
 th:['เปิดคิวงานติดปัญหา เกินกำหนด และรอตรวจจาก Weekly Project Review โดยใช้โปรเจกต์และทีมที่เลือก'],
 en:['Open blocked, overdue, and in-review task queues directly from the selected project and team in Weekly Project Review'],
};

const operationalHotfix:ReleaseNote={
 version:'2.0.1',
 date:null,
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
 releases:[current,meetingStudio,meetingBrief,officeWalk,issueCenter,officeFocus,officeGpu,officeDaylight,officeStartup,officeFilters,immersiveOffice,savedLanguage,weeklyTaskList,weeklyCounts,weeklyOpenDone,operationalReads,weeklyCsv,weeklyUndated,weeklyAssignee,weeklyQueues,operationalHotfix,platform,...history]
};
