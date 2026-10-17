# คู่มือเริ่มใช้งาน PM Workspace

Production: `https://smartkpi.vercel.app`

คู่มือนี้อธิบายสิทธิ์ที่ source รองรับ ผู้ดูแลต้องยืนยัน access mode และ release ที่ใช้งานจริงแยกต่างหาก รายละเอียดเชิงเทคนิคอยู่ใน [Production architecture](ARCHITECTURE.md)

## 1. เข้าสู่ระบบ

- **สมาชิกที่ได้รับอนุมัติแล้ว:** เลือก **Sign in with Google** และใช้บัญชี Google เดิมที่ผูกกับ Workspace
- **ผู้ใช้ใหม่:** เลือก **Sign up with Google** ระบบจะขึ้นสถานะรออนุมัติ จากนั้นผู้ดูแล Workspace (legacy PM ใน COMPATIBILITY) ไปที่ **Settings → คำขอสมัครสมาชิก** เพื่ออนุมัติหรือปฏิเสธ
- หลังอนุมัติ ให้ผู้สมัครตรวจสอบสถานะ/เข้าสู่ระบบอีกครั้งด้วยบัญชีเดิม ระบบไม่ได้ส่งอีเมลเชิญอัตโนมัติ
- บัญชีที่ถูกระงับหรือปฏิเสธจะเข้า Workspace ไม่ได้ แม้เคยมี session มาก่อน

Session ปกติมีอายุสูงสุด 72 ชั่วโมง หากระบบขอให้เข้าสู่ระบบใหม่ ให้ใช้บัญชี Google เดิม

## 2. สิทธิ์หลัก

**COMPATIBILITY:** เมื่อยังไม่ได้ enforce Team access และไม่มี explicit role override ระบบใช้ legacy PM/Member: PM มี Workspace Admin capabilities; Member อ่านงานร่วมกันและสร้าง/แก้ไขงานของตนเองตามกติกาเดิม KPI CRUD ใช้ได้สำหรับบัญชี active ที่ได้รับอนุมัติ ขณะที่ recovery actions ตรวจสิทธิ์แยกตามเดิม

**ENFORCED:** legacy `PM` ไม่ทำให้ได้ Workspace Admin โดยอัตโนมัติ สิทธิ์มาจาก Workspace role และ active Team memberships

| บทบาท | อ่านข้อมูล | จัดการตามสิทธิ์ |
| --- | --- | --- |
| Workspace Admin | ทุก Team/Project ที่ระบบรองรับ | สมาชิก/สิทธิ์/Teams/Projects, review และ governance; KPI writes/audit/recovery |
| Team PM | Task และ KPI ของ Team ที่เป็นสมาชิก; Project ที่ผูกกับ Team ที่มองเห็น | จัดการ Task/review/FTE/planning/governance/automation เฉพาะ Team ที่เป็น Team PM; Project management ต้องผูกเพียง Team เดียวที่จัดการได้ |
| Team Member | Task/KPI ของ Team ที่เป็นสมาชิกและ Project ใน scope; Portfolio ตาม scope | งานของตนเองและ progress/Actual ตามกติกาเดิม; ไม่มี Team management, PM review/governance decision หรือ KPI writes |

Project หลาย Team อาจอ่านได้จาก Team membership เพียงบางส่วน แต่การอ่าน Workspace/Project ไม่ได้ให้สิทธิ์จัดการทุก Task หรือ Project ข้าม Team และไม่เปิด raw FTE notes ของผู้อื่น สิทธิ์ FTE participant details และ exceptional backfill ตรวจแยกตาม workflow เดิม

สิทธิ์จริงถูกตรวจที่ server ทุกครั้ง การเห็นปุ่มในหน้าจอไม่ใช่การข้ามกติกาสิทธิ์

## 3. เมนูที่ใช้บ่อย

- **Overview** — ภาพรวมงาน โปรเจกต์ และตัวชี้วัด
- **My Tasks** — งานที่เกี่ยวข้องกับตนเอง; สลับ List / Board / Gantt / Roadmap ได้
- **Team Tasks** — ดูงานของทีมและใช้ตัวกรองร่วมกัน
- **Projects** — ดูโปรเจกต์ งานในโปรเจกต์ และสถานะ archive
- **Reviews** — คิวงานที่ต้องตรวจและ feedback
- **Governance** — Risks และ Decisions ของโปรเจกต์
- **KPI** — KPI, SMART details, rating, comments, import/export และ recovery ตามสิทธิ์
- **Activity Log** — ประวัติการเปลี่ยนแปลงแบบ read-only
- **Settings** — บัญชี ภาษา/ธีม; จัดการสมาชิกสำหรับ Workspace Admin และกลุ่มงานตาม Team management scope

## 4. Workflow งาน

1. สร้างงานจาก **Create Task** หรือเพิ่ม subtask จากรายละเอียดงาน
2. อัปเดตสถานะและบันทึก **Progress / Blocker / Follow-up** ตามจริง
3. งานที่กำหนดให้ review ต้อง **ส่งตรวจ** ก่อนปิด
4. ผู้มีสิทธิ์ review (Workspace Admin หรือ Team PM ของงานนั้นใน ENFORCED) เลือก **Approve** หรือ **Return** พร้อม feedback ตาม workflow
5. ถ้าแก้ไขเนื้อหางานที่กำลังรอตรวจ ระบบอาจนำงานกลับไปสถานะ In progress เพื่อให้ review จากข้อมูลล่าสุด

งานเชื่อมโยงและ subtask มีสถานะ/owner/deadline ของตัวเอง อย่าใช้ relationship เป็นตัวแทนการเปลี่ยนสถานะของอีกงานหนึ่ง

## 5. Import / Export

Release Candidate ตาม G3=B รองรับการ Import / Export เฉพาะไฟล์ UTF-8 CSV; ไม่รองรับ Excel (`.xlsx`) ในรุ่นนี้

- เริ่มจาก **Import → Download CSV template**
- เลือกไฟล์แล้วตรวจ **Preview** ก่อนบันทึก; การเลือกไฟล์อย่างเดียวยังไม่เขียนข้อมูล
- **Import valid rows / retry** ส่งแต่ละแถวผ่าน API และตรวจสิทธิ์/version อีกครั้ง
- แถวที่สำเร็จจะไม่ถูก rollback เพราะอีกแถวล้มเหลว
- ถ้าปิดหน้า/รีโหลดระหว่าง batch ให้ใช้ **Import / resume** เพื่อกลับมาทำต่อ
- อย่าล้าง browser storage ขณะที่มี pending write หรือ import ที่ยังไม่จบ เพราะ recovery state ของ browser จะหาย

รายละเอียด field, limits และวิธีแก้ row error: [Import and export](import-export.md)

## 6. เมื่อการบันทึกไม่ทราบผล

ถ้าเจอข้อความว่า request ยัง pending, outcome ไม่ชัดเจน หรือระบบให้ retry:

- **อย่าสร้างคำขอใหม่ซ้ำเอง** สำหรับการเปลี่ยนแปลงเดียวกัน
- ใช้ปุ่ม retry/resume เดิม ระบบจะใช้ request ID เดิมและตรวจ receipt ฝั่ง server
- หลัง network กลับมา ให้ refresh ข้อมูลก่อนแก้ต่อ
- หากยัง reconcile ไม่ได้ ให้หยุดการบันทึกซ้ำและแจ้ง PM/ผู้ดูแล พร้อมชื่อรายการและเวลาที่เกิดเหตุ

## 7. การตั้งค่าหน้าจอ

- เปลี่ยนภาษาไทย/อังกฤษได้จากเมนูบัญชี/Settings
- Appearance รองรับ **Light / Dark / System**
- วันที่ กำหนดส่ง และ activity ของ Workspace ใช้บริบทเวลา Asia/Bangkok
- บนมือถือ sidebar เปิดแบบเต็มหน้าจอ; บน desktop แถบเมนูย่อ/ขยายได้

## คู่มือเพิ่มเติม

- [Gantt](GANTT.md)
- [Governance](GOVERNANCE.md)
- [Activity Log](activity-log.md)
- [Workstreams](WORKSTREAMS.md)
- [Workstream lifecycle](WORKSTREAM-LIFECYCLE.md)
