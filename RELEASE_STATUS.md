# SmartKPI Release Status

## 9 ธันวาคม 2026

**Production HOLD** สำหรับการเปลี่ยนรุ่น หน้า Production ตอบ health และ readiness เป็น HTTP 200 ในการอ่านตรวจ baseline

- Production alias `smartkpi.vercel.app` ชี้ไปที่ Vercel deployment `dpl_6QutUBck3WTrD7HS1SXnUpMswrgB` ซึ่งสร้างเมื่อ 2 ธันวาคม 2026
- Candidate 2.1.0 บน branch `sornar/dev/release/smartkpi-20261209` ต่อยอดจาก `45c99557e23a3f69289be141fb4e3571dd6f64f0` โดยใช้ Weekly Project Review และตัวตรวจ release หลักเดิม
- Candidate ฐานมี GitHub Actions success ใน runs [47650700348](https://github.com/sornar/pm-workspace/actions/runs/47650700348) และ [47650700321](https://github.com/sornar/pm-workspace/actions/runs/47650700321) หลักฐานนี้ผูกกับ candidate ฐาน
- Verify ของ 2.1.0 รอบแรกหยุดที่เพดานงาน 25 นาทีหลัง PostgreSQL และ CSV repeat ผ่าน รอบถัดไปใช้เพดาน 35 นาทีพร้อม checks เดิม [GitHub Actions run 48311846632](https://github.com/sornar/pm-workspace/actions/runs/48311846632)
- รอบถัดมายืนยันว่า KPI Period browser assertions ผ่านแล้ว แต่ PostgreSQL fixture cleanup ใช้ forced drop ขณะที่ backend ยังปิดไม่เสร็จ แก้ให้รอ session ของ fixture ปิดครบก่อน drop [GitHub Actions run 48317134843](https://github.com/sornar/pm-workspace/actions/runs/48317134843)
- Protected Preview ฐาน `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` ยังได้ผล role acceptance 0/5 ตาม checkpoint 7 ธันวาคม การทดสอบบน e23 รอบใหม่ต้องใช้หน้าต่างสิทธิ์ทดสอบที่ยืนยันกับผู้ใช้ก่อนเปลี่ยน role หรือ grant
- G3/G5 ยังต้องมีผลทดสอบบทบาทบน Preview และหลักฐานผูก deployment กับ writer controls, drain และ rollback ที่ใช้กับ candidate จริง

| Gate | สิ่งที่ต้องตรวจสำหรับ release branch |
| --- | --- |
| G1 | Automated acceptance ของ flow งานและ business rules |
| G2 | Unit, Classic KPI, lint, typecheck, build, PostgreSQL, CSV repeat และ browser E2E |
| G3 | Dependency audit, ขอบเขตสิทธิ์, RLS, secrets และ data integrity |
| G4 | Desktop/mobile, TH/EN, accessibility และ performance |
| G5 | Exact hosted run, protected Preview, artifact, compatibility, rollback และ canonical smoke หลัง promote |
| G6 | สถานะแผนและโควตาปัจจุบันใน [Resource budget](RESOURCE_BUDGET.md) พร้อม signed, candidate-bound evidence |

ใช้ [release verifier](docs/release-verification.md) สำหรับตรวจ preflight และปิด release record เมื่อ health, canonical alias และ source ตรงกับ deployment ที่ promote แล้ว
