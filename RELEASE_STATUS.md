# SmartKPI Release Status

## 10 ธันวาคม 2026

**Production HOLD · SmartKPI 2.0.1** การอ่านเวลา 13:38 ICT ยืนยันว่า `smartkpi.vercel.app` ชี้ไปที่ `dpl_6QutUBck3WTrD7HS1SXnUpMswrgB` จาก build `db086ab1c307dce7275e1dacb7592ece4dd71fff`. `/api/health` และ `/api/ready` ตอบ HTTP 200 ณ เวลาที่อ่าน ผู้ใช้กำหนดขอบเขตงานล่าสุดว่า “ทำเฉพาะงานบนเครื่องก่อน”.

### Candidate 2.1.0

- Primary `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` (tree `49916b3682bc4b157309c21d6336ddef19c015f6`) เปิดคิว Blocked, Overdue และ In review จาก Weekly Project Review โดยคงโปรเจกต์ ทีม และขอบเขตสิทธิ์เดิม Compatible fallback คือ `6e7565704f3650470888e347bc3589adbe2437fd`. [Changelog](CHANGELOG.md)
- Hosted CI ผ่าน 8 checks บน primary ตรง SHA, attempt 1 ได้แก่ Unit, Classic KPI, Lint, Typecheck, Build, PostgreSQL, CSV repeat และ Browser E2E. Hosted dependency audit พบ 0 advisories. ในเครื่อง Windows Native E2E ผ่าน 207/207 และ serial PostgreSQL ผ่าน 118/118 เวลา 14:16:16 ICT. Runner คืน exit 0 และปิด PostgreSQL fixture แล้ว. [GitHub Actions Verify](https://github.com/sornar/pm-workspace/actions/runs/48483862108)
- Preview artifacts ที่ตรวจตรง SHA คือ `16372808074` (primary) และ `16367060882` (fallback). Production-target archives คือ `16372118886` และ `16370546131` ตามลำดับ ตรวจ Build Root `.` และ Windows upload tree ในเครื่องแล้ว การ stage ใน Vercel Production ยังรอ G5 prerequisites. [Primary Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48486635029) · [Fallback Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48480661757)
- Protected Preview ที่ Singapore (`sin1`) ผูก exact primary `dpl_5JihXw5EV2GMUC1YZnDKGZiF5pY2` และ fallback `dpl_829Sza1NSbcRQZ9Ab2u4PLNdyCGq` กับฐานทดสอบ e23. Provider runtime logs เวลา 13:53 ICT ยืนยัน Workspace, KPI และ ingress เป็น startup identities แยกสามบัญชีต่อ deployment ผ่าน TLS 1.3.
- รอบ e23 หยุดที่ primary readiness หลังอ่าน fence เป็น `closed/1`. ทดสอบ role workflows ไป 0/5 และยังค้าง retained-writer/fallback rollback. เวลา 13:57 ICT ตรวจว่า shared Preview alias กลับไปที่ `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` และยังใช้ Vercel SSO. ฐานทดสอบทั้งสามปิดแล้ว เหลือ 0 temporary logins, sessions และ guards. การตรวจสถานะไฟล์ local credential ชั่วคราวยืนยันการ cleanup ทั้งสี่รายการ.
- ใน synthetic PostgreSQL loopback การสลับ Classic จาก exact primary ไป fallback ผ่านแล้ว ทั้งสองฝั่งยืนยันผลและ replay ตรงกัน ส่วน connection ของ primary เดิมทั้งสามยังถูกกั้นการเขียนเมื่อสลับเสร็จ. Cutoff high-water 3 อยู่ระหว่าง primary ordinal 1 และ fallback ordinal 4. Hosted rollback ของคู่เดียวกันยังค้าง.

### Release gates

| Gate | สถานะล่าสุด | หลักฐานและสิ่งที่ยังค้าง |
| --- | --- | --- |
| G1 Functional | BLOCKED | Scope ของ Weekly Review ผ่าน รอ automated role workflows ของ exact pair |
| G2 Engineering | PASS ณ การตรวจ | Hosted 8 checks, Windows Native E2E 207/207, serial PostgreSQL 118/118 และ automated BAU Preview + Confirm และ recovery ผ่าน |
| G3 Security and data | BLOCKED | Hosted audit และ scoped security checks มีผลแล้ว รอ role authorization และ data-integrity acceptance ของ e23 |
| G4 UX and compatibility | PASS ณ การตรวจ | Exact automated evidence สำหรับ desktop/mobile, TH/EN, accessibility และ performance |
| G5 Deployment | BLOCKED | มี exact CI, archives และ Preview runtime bindings รอ role/rollback rehearsal, Production compatibility และ staged fallback, exclusive operator lease และ exact preflight/promotion evidence |
| G6 Cost | PASS ณ การตรวจ 13:37 ICT | GitHub Free, Vercel Hobby และ Supabase Free. เพิ่ม USD 0 และ ARSA API 0 requests. Snapshot มีอายุถึง 21:37:13 ICT วันที่ 10 ธันวาคม. [Resource budget](RESOURCE_BUDGET.md) |

Release verifier แบบ local-only ตรงกับ raw Git files 638/638 และยอมรับ signed observations 23 รายการ. ยังขาด 9 รายการในผล offline รวม direct Hosted CI lookup ของ verifier โดยมี receipt ของ Hosted Verify ที่ผ่านแล้วแยกอยู่. `readyToPromote=false` และ `releaseReady=false`. งาน release ถัดไปอยู่ใน [Backlog](BACKLOG.md). [Release verifier](docs/release-verification.md)

หลักฐานอยู่ใน workspace `.data/smartkpi-cicd-20261209/`. ใช้ `qa-g5-pair-20261210/local-only-preflight-4e5e98e-v4.json` และ `qa-g5-pair-20261210/release-gate-ledger-4e5e98e-v4.json` สำหรับ verifier และรายละเอียดแต่ละ gate. ผล Windows อยู่ใน `g5-primary-4e5e98e-full.result.json` และ `g5-primary-4e5e98e-postgres-serial-evidence/result.json`. ผล rollback ในเครื่องอยู่ใน `e23-clean-fallback-local-4e5e98e/clean-classic-fallback-4e5e98e.json`. ผล Preview และ Production อยู่ใน `e23-r2-primary-binding-readback.json`, `e23-r2-fallback-binding-readback.json`, `e23-r2-browser-stop-restoration-20261210.json` และ `production-g5-preparation/production-operator-readback-4e5e98e-20261210.json`.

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
