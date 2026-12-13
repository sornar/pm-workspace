# SmartKPI Roadmap

อัปเดต 13 ธันวาคม 2026

| ลำดับ | ผลลัพธ์ | เกณฑ์ส่งมอบ |
| --- | --- | --- |
| ส่งมอบแล้ว | เปิดคิวงานจาก Weekly Project Review ใน 2.1.0 | ผล browser ยืนยัน Blocked, Overdue และ In review ตามโปรเจกต์และทีมที่เลือก Official live verifier ยืนยัน 2.1.0 บน canonical Production |
| ส่งมอบแล้ว · [2.2.0](docs/releases/2.2.0.md) | กรองคิวของ Weekly Project Review ตามผู้รับผิดชอบ | PM เห็นยอดและเปิดคิวเฉพาะผู้รับผิดชอบที่มีสิทธิ์อ่าน ตาม project/team เดิมบน desktop/mobile |
| ส่งมอบแล้ว · [2.3.0](docs/releases/2.3.0.md) | เปิดคิวงานที่ยังไม่มีกำหนดส่ง | PM เปิดงานค้างที่ยังไม่มี due date ตาม project/team/owner และตรวจยอดตรงกับ Task list |
| ส่งมอบแล้ว · [2.4.0](docs/releases/2.4.0.md) | ส่งออกยอดงานที่ยังไม่มีกำหนดส่ง | PM ดาวน์โหลดจำนวนงานเปิดจาก Weekly Project Review CSV ตาม Project, Team และ Owner ที่เลือก |
| ส่งมอบแล้ว · [2.4.1](docs/releases/2.4.1.md) | ลดเวลาประมวลผล Action Center และ Search | ยืนยันลำดับและสิทธิ์บนข้อมูลจำลอง 10,000 งาน p50 ต่ำกว่า 250 ms ทั้งสองส่วน และตรวจ Production ผ่าน |
| ส่งมอบแล้ว · [2.5.0](docs/releases/2.5.0.md) | เปิดคิวงานที่ยังเปิดและงานเสร็จจาก Weekly Project Review | ตรวจยอดและ ID ตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก รวมการใช้คีย์บอร์ดและมือถือ |
| ส่งมอบแล้ว · [2.5.0](docs/releases/2.5.0.md) | ทำให้การตรวจ Saved view เชื่อถือได้ | ตรวจคำขอที่เกิดหลังคลิกและตัวกรองที่คืนค่า ผ่านซ้ำ 10/10 และ E2E ทั้งชุด |
| ส่งมอบแล้ว · [2.6.0](docs/releases/2.6.0.md) | กดตัวเลขเพื่อเปิดคิวงานจาก Weekly Project Review | ชื่อและจำนวนเปิดรายการเดียวกันและคงตัวกรอง ผ่าน E2E 212 รายการและตรวจโดเมนจริงแล้ว |
| ฝั่ง release | ลดเวลาและความคลาดเคลื่อนในการตรวจ release | เก็บ read-only provider and smoke evidence ที่ผูกกับ SHA และ deployment ด้วย API/runner และ free tier เดิม |
| ส่งมอบแล้ว · [2.6.1](docs/releases/2.6.1.md) | ลดเวลาจากเลือกคิวจนเห็นรายการ | คิว Open และ Done แสดงรายการแรกเร็วขึ้นตามผลทดสอบทั้งสองขนาดจอ ผ่าน E2E 215 รายการและตรวจโดเมนจริงแล้ว |
| ส่งมอบแล้ว · [2.6.2](docs/releases/2.6.2.md) | ลดคำขอซ้ำตอนเริ่ม Weekly Project Review | เริ่มตรวจ session หนึ่งครั้งต่อการเปิดหน้าเมื่อบันทึกภาษาอังกฤษไว้ คงการอ่านใหม่เมื่อเปลี่ยนภาษา ยังไม่พบว่าเวลารอโดยรวมลดลง |

ข้อกำหนดเรื่อง Project Tracking และการอ่านรายงานตามสิทธิ์อยู่ใน [Architecture](docs/ARCHITECTURE.md) และ [โครงสร้าง Project และ Task](docs/PROJECT-TASKS-AND-COMPONENTS.md) สถานะ deploy และเงื่อนไขกลับมาทำต่ออยู่ใน [Release status](RELEASE_STATUS.md) และ [Backlog](BACKLOG.md)
