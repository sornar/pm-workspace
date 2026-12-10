# SmartKPI Roadmap

อัปเดต 10 ธันวาคม 2026

| ลำดับ | ผลลัพธ์ | เกณฑ์ส่งมอบ |
| --- | --- | --- |
| 1 | ปิด release gates ของ SmartKPI 2.1.0 | Exact staged pair และหก startup identities ผ่านแล้ว Official preflight รอบต่อเนื่องได้ `readyToPromote=true` Production ยังเป็น 2.0.1 รอ first fence, promote และ post-release verification |
| 2 | เปิดคิวงานจาก Weekly Project Review | สมาชิกเปิดรายการ Blocked, Overdue และ In review ตามโปรเจกต์และทีมที่เลือกได้ ผล browser ของ candidate ผ่านแล้ว ตรวจ canonical Production หลัง release |
| 3 | ลดเวลาและความคลาดเคลื่อนในการตรวจ release | เก็บ read-only provider and smoke evidence ที่ผูกกับ SHA และ deployment ด้วย API/runner และ free tier เดิม |
| 4 | ลดเวลาเตรียม weekly review | เก็บ baseline ของเวลาอ่านและการเข้าถึงคิวงาน ใช้ผลวัดจัดลำดับงานใน backlog |

ข้อกำหนดเรื่อง Project Tracking และการอ่านรายงานตามสิทธิ์อยู่ใน [Architecture](docs/ARCHITECTURE.md) และ [โครงสร้าง Project และ Task](docs/PROJECT-TASKS-AND-COMPONENTS.md) สถานะ deploy และเงื่อนไขกลับมาทำต่ออยู่ใน [Release status](RELEASE_STATUS.md) และ [Backlog](BACKLOG.md)
