# SmartKPI Release Status

## 10 ธันวาคม 2026

**Production HOLD · SmartKPI 2.0.1** การอ่าน canonical เวลา 19:43:58 ICT ยืนยันว่า `smartkpi.vercel.app` ชี้ไปที่ `dpl_6QutUBck3WTrD7HS1SXnUpMswrgB` จาก build `db086ab1c307dce7275e1dacb7592ece4dd71fff`. `/api/health` และ `/api/ready` ตอบ HTTP 200 และการอ่านเวลา 19:46:23 ICT ไม่พบ promotion ที่ค้างอยู่

### Candidate 2.1.0

- Primary `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` (tree `49916b3682bc4b157309c21d6336ddef19c015f6`) เปิดคิว Blocked, Overdue และ In review จาก Weekly Project Review โดยคงโปรเจกต์ ทีม และขอบเขตสิทธิ์เดิม Compatible fallback คือ `6e7565704f3650470888e347bc3589adbe2437fd`. [Changelog](CHANGELOG.md)
- Hosted CI ผ่าน 8 checks บน primary ตรง SHA, attempt 1 ได้แก่ Unit, Classic KPI, Lint, Typecheck, Build, PostgreSQL, CSV repeat และ Browser E2E. Hosted dependency audit พบ 0 advisories. ในเครื่อง Windows Native E2E ผ่าน 207/207 และ serial PostgreSQL ผ่าน 118/118 เวลา 14:16:16 ICT. Runner คืน exit 0 และปิด PostgreSQL fixture แล้ว. [GitHub Actions Verify](https://github.com/sornar/pm-workspace/actions/runs/48483862108)
- Preview artifacts ที่ตรวจตรง SHA คือ `16372808074` (primary) และ `16367060882` (fallback). Production-target archives คือ `16372118886` และ `16370546131` ตามลำดับ ตรวจ Build Root `.` และ Windows upload tree ในเครื่องแล้ว การ stage ใน Vercel Production ยังรอ G5 prerequisites. [Primary Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48486635029) · [Fallback Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48480661757)
- Protected Preview e23 R3 ที่ Singapore (`sin1`) ยืนยัน exact primary `dpl_DqTf34nPfdp9bzRb38Fk23NqYowb` และ fallback `dpl_4Z8A3SJJ4WGoSCC7xuQavb3EBNJG`. Provider runtime logs ยืนยัน Workspace, KPI และ ingress ครบสาม startup identities ต่อ deployment ผ่าน TLS 1.3. Shared Preview alias ตอบ `/api/ready` สำเร็จทั้งสอง deployment ก่อนเปิด native epoch ของแต่ละฝั่ง
- ผล automated workflows ของ Primary epoch 2 เวลา 19:41:49 ICT ครบ 5 lanes ตามขอบเขต R3. Classic KPI, KPI Period, Workspace และ Recurring BAU มีผล commit และตรวจ receipt. Team ใช้สิทธิ์ operator ที่กำหนด ทดลอง rename ใน transaction แล้ว rollback พร้อมยืนยันข้อมูลเดิม. รอบนี้ใช้ synthetic actors และอ่าน role visibility กับ privilege metadata. Google role sign-in และ active authorization denial probes อยู่นอกผลการรันนี้
- Hosted clean rollback ผ่านในขอบเขต Classic KPI และ Workspace. Primary ปิด writer pools ก่อน cutoff. Fallback อ่านและ replay ผลเดิม แล้ว commit และ replay รายการใหม่. Primary receipts ได้ ordinal 40 และ 41 ใน epoch 2 และ Fallback ได้ 42 และ 43 ใน epoch 3. Native cutoff high-water คือ 41 และ 43 ตามลำดับ. รอบปิดสุดท้ายเป็น `closed/3` โดยไม่มี reserved, quarantined, unknown outbox หรือ held lanes ค้าง
- Passive monitor อ่าน identity และ backend PID เดิมของ Primary ทั้งสาม store ก่อน cutoff หลัง cutoff และหลังเปิด Fallback แล้วปิด clients ครบ. Metadata ของ writer รุ่นก่อนถูกอ่านยืนยันแยกต่างหาก. ผล current-writer predicate ยัง unverified และการลองเขียนจาก retained sessions มีสถานะ `NOT_RUN` ใน R3. Synthetic PostgreSQL loopback ของคู่เดียวกันเคยตรวจ active stale-write denial และ fresh Classic replay ผ่าน โดยใช้ cutoff high-water 3
- เวลา 19:49:20 ICT shared Preview alias คืนไปที่ `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` และยืนยัน Vercel SSO. คืนสิทธิ์ชั่วคราวทั้งเก้าบัญชีและปิดฐาน fixture ทั้งสาม. ตรวจซ้ำพบ 0 temporary logins, sessions และ guards รวมถึงตรวจว่าไฟล์ credential ชั่วคราวทั้งสี่รายการถูกล้างแล้ว

Checkpoint ก่อน R3 เวลา 13:57 ICT บันทึกว่ารอบ e23 ก่อนหน้าหยุดที่ Primary readiness ขณะ native state เป็น `closed/1`. รอบนั้นทำ role workflows ไป 0/5 และคืนสิทธิ์ครบตาม `e23-r2-browser-stop-restoration-20261210.json`

### Production preparation

- ผลอ่านเวลา 19:49 ICT พบว่า Vercel Production project ผูก GitHub กับ `sornar/smartkpi`, Production branch `main` และ `autoAssignCustomDomains=true`. Candidate archives มาจาก `sornar/pm-workspace`. การตรวจ Supabase Production พบ 27 migration records เดิมและ native migrations ชุดใหม่ 0 รายการ
- ผู้ใช้อนุมัติให้ปิด auto-assignment ของ Production ชั่วคราวและคืนค่าเดิมเมื่อปิดงาน อนุมัติการดำเนินการแบบ sole operator และการส่ง PGP ciphertext ของ Production 6 รายการไปยัง release host เพื่อเก็บด้วย Windows DPAPI พร้อมส่งเฉพาะ runtime values ของแต่ละ slot ให้ Vercel Production. การเปลี่ยน setting, การเตรียมฐาน และการสร้าง staged Production deployments ยังรอเงื่อนไขของ G5. หลักฐาน exact signed approval, signed stage permit และ exclusive lease ที่เปิดใช้งานยังอยู่ระหว่างการยืนยัน

### Release gates

| Gate | สถานะล่าสุด | หลักฐานและสิ่งที่ยังค้าง |
| --- | --- | --- |
| G1 Functional | BLOCKED | Scope ของ Weekly Review และ automated e23 R3 workflows ทั้ง 5 lanes ผ่านตามขอบเขต รอ signed candidate-bound acceptance evidence |
| G2 Engineering | PASS ณ การตรวจ | Hosted 8 checks, Windows Native E2E 207/207, serial PostgreSQL 118/118 และ automated BAU Preview + Confirm และ recovery ผ่าน |
| G3 Security and data | BLOCKED | Hosted dependency audit, TLS/startup role bindings, passive role scope, native receipt accounting และ e23 restoration มีผลตรวจแล้ว รอ signed candidate-bound authorization และ data-integrity evidence |
| G4 UX and compatibility | PASS ณ การตรวจ | Exact automated evidence สำหรับ desktop/mobile, TH/EN, accessibility และ performance |
| G5 Deployment | BLOCKED | Exact Preview readiness, bindings และ scoped clean rollback ผ่านแล้ว ยังขาด Hosted retained-write denial, ผลอ่านยืนยันการใช้ Production approval, exclusive lease, Production compatibility และ staged pair, signed exact approval และ full preflight |
| G6 Cost | PASS ณ การตรวจ 13:37 ICT | GitHub Free, Vercel Hobby และ Supabase Free. เพิ่ม USD 0 และ ARSA API 0 requests. Snapshot มีอายุถึง 21:37:13 ICT วันที่ 10 ธันวาคม. [Resource budget](RESOURCE_BUDGET.md) |

Release verifier ที่บันทึกก่อน R3 ตรวจ raw Git files ตรง 638/638 และยอมรับ signed observations 23 รายการ. ผล offline ขาด 9 รายการ รวม direct Hosted CI lookup ของ verifier โดยมี Hosted Verify receipt แยกต่างหาก. ผลที่บันทึกคือ `readyToPromote=false` และ `releaseReady=false`. รออัปเดต signed evidence และรัน full preflight ก่อนเปลี่ยนสถานะ release. [Backlog](BACKLOG.md) · [Release verifier](docs/release-verification.md)

หลักฐานอยู่ใน workspace `.data/smartkpi-cicd-20261209/`. ผล R3 อยู่ใน `r3/e23-r2-business-authorized-primary-proof.json`, `r3/e23-r2-writer-clean-fallback.json`, `r3/e23-r2-retained-observation-result.json` และ `r3/restoration-20261210.json`. Readiness และ binding ของทั้งคู่ใช้ `r3/primary-browser-readiness.json`, `r3/fallback-browser-readiness.json`, `r3/e23-r2-primary-binding-readback.json` และ `r3/e23-r2-fallback-binding-readback.json`. ผลอ่าน Production อยู่ใน `production-g5-preparation/production-g5-entry-post-r3-readonly-20261210.json`

ผล Windows อยู่ใน `g5-primary-4e5e98e-full.result.json` และ `g5-primary-4e5e98e-postgres-serial-evidence/result.json`. ผล loopback อยู่ใน `e23-clean-fallback-local-4e5e98e/clean-classic-fallback-4e5e98e.json`. ผล verifier ก่อน R3 อยู่ใน `qa-g5-pair-20261210/local-only-preflight-4e5e98e-v4.json` และ `qa-g5-pair-20261210/release-gate-ledger-4e5e98e-v4.json`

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
