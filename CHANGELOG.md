# SmartKPI Changelog

## 2.1.0 — Candidate

- Weekly Project Review เปิดคิว Blocked, Overdue และ In review ของโปรเจกต์และทีมที่กำลังทบทวนได้จากตัวเลขสรุป รองรับ TH/EN และ keyboard
- GitHub Actions ใช้ action pins และ package Preview ต่อเมื่อ Verify ของ SHA เดียวกันผ่าน เพิ่มการตรวจ advisory ของ runtime dependencies
- Release verifier ใช้ automated acceptance และ G6 ที่หมดอายุได้ ตรวจความพร้อมก่อน promote และยืนยัน canonical Production ในขั้นปิด release

Candidate `4e5e98e` ผ่าน Hosted CI, Windows Native E2E และ serial PostgreSQL เมื่อ 10 ธันวาคม 2026. Protected Preview e23 R3 ผ่าน scoped workflows ทั้ง 5 lanes และ clean rollback ของ Classic KPI กับ Workspace. Hosted preflight v5 ยืนยัน G1–G4 และ G6. Production database อยู่ใน compatibility mode หลัง migrations 7 รายการ และ canonical ยังให้บริการ 2.0.1 ระหว่างรอ full G5 preflight. [Release status](RELEASE_STATUS.md)

## 2.0.1

บันทึก release เดิมและหลักฐาน build อยู่ใน [Release verification](docs/release-verification.md) และ [Release status](RELEASE_STATUS.md)
