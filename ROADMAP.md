# SmartKPI Roadmap

[2.7.1](docs/releases/2.7.1.md) แก้ปัญหาเปิดงานหลังเปลี่ยนตัวกรองที่พบหลังเผยแพร่ 2.7.0 ให้ตรวจครบก่อนเริ่มฟีเจอร์ถัดไป

## 13 ธันวาคม 2026 · 2.7.0 เผยแพร่แล้ว

[ผลการตรวจ Production](RELEASE_STATUS.md) ผ่านทั้งหกเกณฑ์ขณะ Promote หลังย้ายระบบพบปัญหา CI บน main และคงสถานะ GATE_BLOCKED จนกว่าจะตรวจการแก้ไขครบ รุ่น 2.7.0 รองรับทางลัดหกห้องใน 2D และ 3D ติดตามเวลาที่ใช้เปิดฉากบนเครื่องที่ใช้ซอฟต์แวร์วาดภาพ และเวลาที่ใช้เปิดรายงานภาษาไทยในจอแคบ ดู [งานลำดับถัดไป](BACKLOG.md)

### เป้าหมายที่ใช้ตรวจรุ่น

เป้าหมายถัดจาก 2.6.2 คือ [สำนักงานเสมือนสำหรับติดตามงาน](docs/releases/2.7.0.md) ใช้ข้อมูลตามสิทธิ์เดิมเพื่อหางานที่ควรตรวจ เปิดรายการ และติดตามการแก้ไขได้ทั้งใน 3D และ 2D ตรวจคุณภาพบนเครื่องด้วยภาพจริงและข้อมูลจำลองก่อนใช้โควตา hosted แล้วตรวจ Preview, Stage, Promote และผลบนโดเมนจริง

อัปเดต 11 ธันวาคม 2026

| ลำดับ | ผลลัพธ์ | เกณฑ์ส่งมอบ |
| --- | --- | --- |
| ส่งมอบแล้ว | เปิดคิวงานจาก Weekly Project Review ใน 2.1.0 | ผล browser ยืนยัน Blocked, Overdue และ In review ตามโปรเจกต์และทีมที่เลือก Official live verifier ยืนยัน 2.1.0 บน canonical Production |
| ส่งมอบแล้ว · [2.2.0](docs/releases/2.2.0.md) | กรองคิวของ Weekly Project Review ตามผู้รับผิดชอบ | PM เห็นยอดและเปิดคิวเฉพาะผู้รับผิดชอบที่มีสิทธิ์อ่าน ตาม project/team เดิมบน desktop/mobile |
| 2.3.0 Candidate | เปิดคิวงานที่ยังไม่มีกำหนดส่ง | PM เปิดงานค้างที่ยังไม่มี due date ตาม project/team/owner และตรวจยอดตรงกับ Task list |
| ฝั่ง release | ลดเวลาและความคลาดเคลื่อนในการตรวจ release | เก็บ read-only provider and smoke evidence ที่ผูกกับ SHA และ deployment ด้วย API/runner และ free tier เดิม |
| 3 | ลดเวลาเตรียม weekly review | เก็บ baseline ของเวลาอ่านและการเข้าถึงคิวงาน ใช้ผลวัดจัดลำดับงานใน backlog |

ข้อกำหนดเรื่อง Project Tracking และการอ่านรายงานตามสิทธิ์อยู่ใน [Architecture](docs/ARCHITECTURE.md) และ [โครงสร้าง Project และ Task](docs/PROJECT-TASKS-AND-COMPONENTS.md) สถานะ deploy และเงื่อนไขกลับมาทำต่ออยู่ใน [Release status](RELEASE_STATUS.md) และ [Backlog](BACKLOG.md)
