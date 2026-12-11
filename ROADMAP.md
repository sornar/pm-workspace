# SmartKPI Roadmap

อัปเดต 11 ธันวาคม 2026

| ลำดับ | ผลลัพธ์ | เกณฑ์ส่งมอบ |
| --- | --- | --- |
| ส่งมอบแล้ว | เปิดคิวงานจาก Weekly Project Review ใน 2.1.0 | ผล browser ยืนยัน Blocked, Overdue และ In review ตามโปรเจกต์และทีมที่เลือก Official live verifier ยืนยัน 2.1.0 บน canonical Production |
| ส่งมอบแล้ว · [2.2.0](docs/releases/2.2.0.md) | กรองคิวของ Weekly Project Review ตามผู้รับผิดชอบ | PM เห็นยอดและเปิดคิวเฉพาะผู้รับผิดชอบที่มีสิทธิ์อ่าน ตาม project/team เดิมบน desktop/mobile |
| ส่งมอบแล้ว · [2.3.0](docs/releases/2.3.0.md) | เปิดคิวงานที่ยังไม่มีกำหนดส่ง | PM เปิดงานค้างที่ยังไม่มี due date ตาม project/team/owner และตรวจยอดตรงกับ Task list |
| ฟีเจอร์ถัดไป | เพิ่มยอดงานเปิดที่ยังไม่มีกำหนดส่งใน Weekly Project Review CSV | ยอดตรงกับรายงานตาม project/team/owner ที่มีสิทธิ์อ่าน และผู้อ่าน CSV เดิมยังใช้คอลัมน์เดิมได้ |
| ฝั่ง release | ลดเวลาและความคลาดเคลื่อนในการตรวจ release | เก็บ read-only provider and smoke evidence ที่ผูกกับ SHA และ deployment ด้วย API/runner และ free tier เดิม |
| 3 | ลดเวลาเตรียม weekly review | เก็บ baseline ของเวลาอ่านและการเข้าถึงคิวงาน ใช้ผลวัดจัดลำดับงานใน backlog |

ข้อกำหนดเรื่อง Project Tracking และการอ่านรายงานตามสิทธิ์อยู่ใน [Architecture](docs/ARCHITECTURE.md) และ [โครงสร้าง Project และ Task](docs/PROJECT-TASKS-AND-COMPONENTS.md) สถานะ deploy และเงื่อนไขกลับมาทำต่ออยู่ใน [Release status](RELEASE_STATUS.md) และ [Backlog](BACKLOG.md)
