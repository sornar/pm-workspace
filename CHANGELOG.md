# SmartKPI Changelog

## 2.6.2 — 13 ธันวาคม 2026

- เมื่อเปิด SmartKPI ระบบอ่านภาษาที่บันทึกไว้ก่อนเริ่มตรวจ session จึงไม่ยกเลิกคำขอแรกแล้วเรียกซ้ำเมื่อเคยเลือกภาษาอังกฤษ
- การเปลี่ยนภาษาขณะใช้งานยังโหลดข้อมูลใหม่ตามเดิม [ผลการทดสอบและการปล่อยรุ่น](docs/releases/2.6.2.md)

## 2.6.1 — 13 ธันวาคม 2026

- เปิดรายการงานจาก Weekly Project Review ได้เร็วขึ้น หลังตรวจ session ระบบจะเตรียมรายการงานพร้อมกับข้อมูลที่ใช้แสดงผล คงตัวกรองโปรเจกต์ ทีม และผู้รับผิดชอบเดิม
- หากเปลี่ยนคิวระหว่างโหลด ผลจากคิวเก่าจะไม่แสดงทับคิวใหม่ [ผลทดสอบและการปล่อยรุ่น](docs/releases/2.6.1.md)

## 2.6.0 — 13 ธันวาคม 2026

- แตะตัวเลขหรือชื่อคิวงานใน Weekly Project Review เพื่อดูรายการตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือกได้ในครั้งเดียว กด Tab หนึ่งครั้งต่อคิว ยอดศูนย์และยอดรวมยังเป็นข้อความ
- ลดการคำนวณวันที่กรุงเทพฯ ซ้ำ และแก้จังหวะรอข้อมูลในชุดทดสอบรายงานกับ Work Map [ผลทดสอบและการปล่อยรุ่น](docs/releases/2.6.0.md)

## 2.5.0 — 12 ธันวาคม 2026

- คลิกชื่อรายการ **งานที่ยังเปิด (Open tasks)** หรือ **งานเสร็จ (Done tasks)** ใน Weekly Project Review เพื่อดู Task list ตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก ยอดศูนย์และยอดรวมยังเป็นข้อความ
- ลดการอ่านกำหนดส่งซ้ำในรายงาน แก้การทดสอบ Saved view ให้รอคำขอหลังคลิก และอัปเดตเครื่องมือ lint [ผลทดสอบและการปล่อยรุ่น](docs/releases/2.5.0.md)

## 2.4.1 — 12 ธันวาคม 2026

- ลดเวลาที่ PostgreSQL ใช้เตรียมรายการงานใน Action Center และ Search โดยคงฟิลด์ ลำดับ และขอบเขตสิทธิ์เดิม
- เพิ่มการตรวจผลลัพธ์และลำดับงานบนข้อมูลจำลอง 10,000 งาน [ผลทดสอบและการปล่อยรุ่น](docs/releases/2.4.1.md)

## 2.4.0 — 12 ธันวาคม 2026

- Weekly Project Review CSV เพิ่มคอลัมน์ `taskUnscheduled` ต่อท้าย แสดงจำนวนงานเปิดที่ยังไม่มีกำหนดส่งตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก
- ผู้อ่าน CSV เดิมยังใช้ชื่อและตำแหน่งคอลัมน์เดิมได้ แถว PM แสดงจำนวนรวมค่า 0 และแถวจากแหล่งอื่นเว้นช่องนี้ว่าง

[ผลตรวจ Production และแผน rollback](docs/releases/2.4.0.md)

## 2.3.0 — 11 ธันวาคม 2026

[ขอบเขตและการตรวจ](docs/releases/2.3.0.md)

- Weekly Project Review แสดงจำนวนงานเปิดที่ยังไม่มีกำหนดส่งและเปิด Task list ตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก
- Task list เลือกหรือเคลียร์คิวงานที่ยังไม่มีกำหนดส่งได้จากตัวกรอง รองรับภาษาไทยและอังกฤษ
- อัปเดต cross-spawn ในเครื่องมือ lint บน Windows เป็น 7.1.2 เพื่อแก้ advisory ด้านความปลอดภัย

## 2.2.0 — 11 ธันวาคม 2026

[ผลตรวจ Production และ rollback](docs/releases/2.2.0.md)

- ใน Weekly Project Review เลือกผู้รับผิดชอบเพื่อดูยอด Blocked, Overdue และ In review ของคนนั้น และเปิด Task list ด้วยตัวกรองเดียวกัน
- ล้างตัวกรองผู้รับผิดชอบเพื่อกลับไปดูทั้งโปรเจกต์หรือทีม โดยคงสัปดาห์ FTE ที่เลือกไว้

## 2.1.0 — 10 ธันวาคม 2026

- Weekly Project Review เปิดคิว Blocked, Overdue และ In review ของโปรเจกต์และทีมที่กำลังทบทวนได้จากตัวเลขสรุป รองรับ TH/EN และ keyboard
- GitHub Actions ใช้ action pins และ package Preview ต่อเมื่อ Verify ของ SHA เดียวกันผ่าน เพิ่มการตรวจ advisory ของ runtime dependencies
- Release verifier ใช้ automated acceptance และ G6 ที่หมดอายุได้ ตรวจความพร้อมก่อน promote และยืนยัน canonical Production ในขั้นปิด release

Production ยืนยัน `4e5e98e` บน `dpl_E8cstXQSXsvfojB7tsWieNtg7vkW` ผ่าน release gates G1–G6, Hosted CI 8 checks, Windows Native E2E 207/207, serial PostgreSQL 118/118 และ Protected Preview e23 R3 ครบ 5 lanes ตามขอบเขตการทดสอบ Official live verifier ให้ `releaseReady=true` หลังตรวจ canonical, build identity, health, readiness และขอบเขต anonymous. [Production](https://smartkpi.vercel.app/) · [Release status](RELEASE_STATUS.md)

## 2.0.1

บันทึก release เดิมและหลักฐาน build อยู่ใน [Release verification](docs/release-verification.md) และ [Release status](RELEASE_STATUS.md)
