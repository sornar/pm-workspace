# SmartKPI Release Status

## 13 ธันวาคม 2026 · Production verified 2.6.2

[SmartKPI](https://smartkpi.vercel.app/) ให้บริการ `57dfb8d` ที่ epoch 9 ผ่าน Stage 29/29, Promote 33/33 และ enforce 36/36 ยืนยันการเปิดงานเขียนเวลา 07:05 น. คืน auto-assignment แล้ว ตรวจโดเมนจริงซ้ำเวลา 07:13 น. ผ่าน

[ผลการทดสอบ ช่วงพักงานเขียน และ Fallback 2.6.1](docs/releases/2.6.2.md) · [CI บน main](https://github.com/sornar/pm-workspace/actions/runs/49044508503) · [การใช้ทรัพยากร](RESOURCE_BUDGET.md)

## 13 ธันวาคม 2026 · Production verified 2.6.1

[SmartKPI](https://smartkpi.vercel.app/) ใช้แพ็กเกจ `f142868` แล้ว ผ่าน Stage 29/29, Promote 33/33 และ enforce 36/36 เปิด writer ที่ epoch 8 ไม่มีรายการค้างตอนปิดและเปิดงานเขียน คืน Auto-assign และปลดล็อกแล้ว ตรวจโดเมนซ้ำเวลา 03:29 น. ผ่าน

[ผลทดสอบและวิธีกลับไป 2.6.0](docs/releases/2.6.1.md) · [CI บน main](https://github.com/sornar/pm-workspace/actions/runs/49022590723) · [งบใช้งาน](RESOURCE_BUDGET.md)

## 13 ธันวาคม 2026 · Production verified 2.6.0

[SmartKPI](https://smartkpi.vercel.app/) ให้กดตัวเลขคิวงานใน Weekly Project Review ได้แล้ว ยืนยันแพ็กเกจ `6d9ff0b` และ writer ที่ epoch 7 หลังพักงานเขียนประมาณ 6 นาที 25 วินาที ไม่พบรายการค้างตอนปิดและเปิดงานเขียน ผ่าน Stage 29/29, Promote 33/33 และ enforce 36/36 คืน Auto-assign และปลดล็อกแล้ว

[หลักฐานและแผน rollback ไปที่ 2.5.0](docs/releases/2.6.0.md) · [CI บน main](https://github.com/sornar/pm-workspace/actions/runs/49005479483) · [งบใช้งาน](RESOURCE_BUDGET.md)

## 12 ธันวาคม 2026 · Production verified 2.5.0

[SmartKPI](https://smartkpi.vercel.app/) ใช้ `8980a55` ที่ writer epoch 6 ผู้ใช้เปิดงานที่ยังเปิดและงานเสร็จจาก Weekly Project Review ได้โดยคงโปรเจกต์ ทีม และผู้รับผิดชอบเดิม ผ่าน Stage preflight 29/29, Promote preflight 33/33 และ Production enforce 36/36 [รายละเอียดและแผน rollback](docs/releases/2.5.0.md) · [งบใช้งาน](RESOURCE_BUDGET.md)

อัปเดต `main` ไปที่ SHA เดียวกับ Production ด้วย fast-forward หลังตรวจการคืน Auto-assign และ smoke ซ้ำผ่านแล้ว [ดูสถานะ CI บน main](https://github.com/sornar/pm-workspace/actions/runs/48983376444)

## 12 ธันวาคม 2026 · Production verified 2.4.1

[SmartKPI](https://smartkpi.vercel.app/) และ GitHub `main` ใช้ `82b4597` แล้ว รุ่นนี้ลดเวลาประมวลผลใน Action Center และ Search สำหรับพื้นที่ทำงานขนาดใหญ่ ตรวจ Stage 29/29, Promote 33/33 และ Production 36/36 ผ่าน เปิด writer ที่ epoch 5 และคืน Auto-assign แล้ว [รายละเอียดและแผน rollback](docs/releases/2.4.1.md) · [CI ของ main](https://github.com/sornar/pm-workspace/actions/runs/48968383002)

## 12 ธันวาคม 2026 · Production verified 2.4.0

Weekly Project Review CSV ดาวน์โหลดจำนวนงานเปิดที่ยังไม่มีกำหนดส่งตามตัวกรอง Project, Team และ Owner ของรายงาน GitHub `main` และ canonical Production ใช้ commit `2a6f3c6` [Production](https://smartkpi.vercel.app/) · [รายละเอียด release](docs/releases/2.4.0.md) · [CI ของ main](https://github.com/sornar/pm-workspace/actions/runs/48939305518)

G1–G6 ผ่านครบ 36/36 ใน Production enforcement ฐานข้อมูลยืนยัน writer epoch 4 และคืน Auto-assign เป็น ON แล้ว เก็บ 2.3.0 `dd0b65b` ที่ผ่าน Stage ของรอบนี้เป็น Fallback [ทรัพยากรที่ตรวจ](RESOURCE_BUDGET.md)

## 11 ธันวาคม 2026 · การเตรียม 2.3.0

Weekly Project Review เปิดคิวงานที่ยังไม่มีกำหนดส่งตามโปรเจกต์ ทีม และผู้รับผิดชอบที่เลือก Task list ใช้เงื่อนไขเดียวกันกับยอดในรายงาน เริ่มเตรียมรุ่นนี้ขณะ Production ใช้ 2.2.0 แล้วนำ 2.3.0 ขึ้น Production ก่อนรอบ 2.4.0 [ขอบเขตและการตรวจ](docs/releases/2.3.0.md)

## 11 ธันวาคม 2026 · Production verified 2.2.0

โดเมนหลักใช้ Primary `b041757149696ed294588b7843a47af3ec47c0f6` บน `dpl_AbTW1NR4vZCVopEdb4b46dRPeNAX` ที่สิงคโปร์ ผู้ใช้เลือกผู้รับผิดชอบใน Weekly Project Review แล้วเปิดคิวงานด้วยตัวกรองเดิมได้ [Production](https://smartkpi.vercel.app/) · [รายละเอียด release](docs/releases/2.2.0.md)

Preflight ผ่าน 33/33 และ official live enforce ผ่าน 36/36 ฐานเปิด epoch 2 ให้ Primary สามบัญชี เวลา 18:30 น. คืน Auto-assign เป็น ON ยืนยันอีกครั้งเวลา 18:31 น. ว่า canonical ยังชี้ Primary และ health/readiness ผ่าน ติดตาม 10 นาทีหลังเปิดเขียน พบ error/fatal 0 รายการ

Fallback 2.1.0 `38675ca` บน `dpl_64wHrDjQa6rB89AmuF6XJ9JXwiAk` เก็บถึง 25 ธันวาคม เวลา 18:30 น. เขตเวลาไทย ฟีเจอร์ลำดับถัดไปคือคิวงานที่ยังไม่มีกำหนดส่ง [Backlog](BACKLOG.md)

## ประวัติก่อน release 2.2.0 · 11 ธันวาคม 2026

ฟีเจอร์ที่เลือกคือกรอง Weekly Project Review ตามผู้รับผิดชอบ โดยใช้ตัวกรอง owner ของ Task list และสิทธิ์ project/team เดิม. รุ่น Production ที่ใช้งานระหว่างเตรียม candidate คือ 2.1.0.

PM ให้ทดสอบรุ่นนี้ในเครื่องและ GitHub CI และให้เตรียม Preview ก่อนรออนุมัติ Production. รอบ 2.2.0 ต้องมีหลักฐานของ candidate และ approval ของตนเอง. ผลการทดสอบของ 2.1.0 ด้านล่างเป็นประวัติของรุ่นนั้น. [Backlog](BACKLOG.md) · [Release gates](docs/release-verification.md)

## 10 ธันวาคม 2026

**PRODUCTION_VERIFIED · SmartKPI 2.1.0** วันที่ 10 ธันวาคม 2026 Canonical ให้บริการ `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` จาก `dpl_E8cstXQSXsvfojB7tsWieNtg7vkW` Official live verifier ให้ `releaseReady=true` หลังตรวจหลักฐานที่ลงนาม 34 รายการและ raw Git 638 paths. [Production](https://smartkpi.vercel.app/) · [Candidate commit](https://github.com/sornar/pm-workspace/commit/4e5e98ec4aa4eff3cc7ebfd07af629380563cee9)

### Verification ของ 2.1.0

- Primary `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` (tree `49916b3682bc4b157309c21d6336ddef19c015f6`) เปิดคิว Blocked, Overdue และ In review จาก Weekly Project Review โดยคงโปรเจกต์ ทีม และขอบเขตสิทธิ์เดิม Compatible fallback คือ `6e7565704f3650470888e347bc3589adbe2437fd`. [Changelog](CHANGELOG.md)
- Hosted CI ผ่าน 8 checks บน primary ตรง SHA, attempt 1 ได้แก่ Unit, Classic KPI, Lint, Typecheck, Build, PostgreSQL, CSV repeat และ Browser E2E. Hosted dependency audit พบ 0 advisories. ในเครื่อง Windows Native E2E ผ่าน 207/207 และ serial PostgreSQL ผ่าน 118/118 เวลา 14:16:16 ICT. Runner คืน exit 0 และปิด PostgreSQL fixture แล้ว. [GitHub Actions Verify](https://github.com/sornar/pm-workspace/actions/runs/48483862108)
- Preview artifacts ตรง SHA คือ `16372808074` (primary) และ `16367060882` (fallback). Production-target archives คือ `16372118886` และ `16370546131` ตามลำดับ ตรวจ Build Root `.` และ Windows upload tree ของทั้งคู่แล้ว. [Primary Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48486635029) · [Fallback Production packaging](https://github.com/sornar/pm-workspace/actions/runs/48480661757)
- Protected Preview e23 R3 ที่ Singapore (`sin1`) ยืนยัน exact primary `dpl_DqTf34nPfdp9bzRb38Fk23NqYowb` และ fallback `dpl_4Z8A3SJJ4WGoSCC7xuQavb3EBNJG`. Provider runtime logs ยืนยัน Workspace, KPI และ ingress ครบสาม startup identities ต่อ deployment ผ่าน TLS 1.3. Shared Preview alias ตอบ `/api/ready` สำเร็จทั้งสอง deployment ก่อนเปิด native epoch ของแต่ละฝั่ง
- ผล automated workflows ของ Primary epoch 2 เวลา 19:41:49 ICT ครบ 5 lanes ตามขอบเขต R3. Classic KPI, KPI Period, Workspace และ Recurring BAU มีผล commit และตรวจ receipt. Team ใช้สิทธิ์ operator ที่กำหนด ทดลอง rename ใน transaction แล้ว rollback พร้อมยืนยันข้อมูลเดิม. รอบนี้ใช้ synthetic actors และอ่าน role visibility กับ privilege metadata. Google role sign-in และ active authorization denial probes อยู่นอกผลการรันนี้
- Hosted clean rollback ผ่านในขอบเขต Classic KPI และ Workspace. Primary ปิด writer pools ก่อน cutoff. Fallback อ่านและ replay ผลเดิม แล้ว commit และ replay รายการใหม่. Primary receipts ได้ ordinal 40 และ 41 ใน epoch 2 และ Fallback ได้ 42 และ 43 ใน epoch 3. Native cutoff high-water คือ 41 และ 43 ตามลำดับ. รอบปิดสุดท้ายเป็น `closed/3` โดยไม่มี reserved, quarantined, unknown outbox หรือ held lanes ค้าง
- Passive monitor อ่าน identity และ backend PID เดิมของ Primary ทั้งสาม store ก่อน cutoff หลัง cutoff และหลังเปิด Fallback แล้วปิด clients ครบ. Metadata ของ writer รุ่นก่อนถูกอ่านยืนยันแยกต่างหาก. ผล current-writer predicate ยัง unverified และการลองเขียนจาก retained sessions มีสถานะ `NOT_RUN` ใน R3. Synthetic PostgreSQL loopback ของคู่เดียวกันเคยตรวจ active stale-write denial และ fresh Classic replay ผ่าน โดยใช้ cutoff high-water 3
- เวลา 19:49:20 ICT shared Preview alias คืนไปที่ `dpl_4VbLXmkv3rTUhDTKK9jKyY7bbNLS` และยืนยัน Vercel SSO. คืนสิทธิ์ชั่วคราวทั้งเก้าบัญชีและปิดฐาน fixture ทั้งสาม. ตรวจซ้ำพบ 0 temporary logins, sessions และ guards รวมถึงตรวจว่าไฟล์ credential ชั่วคราวทั้งสี่รายการถูกล้างแล้ว

Checkpoint ก่อน R3 เวลา 13:57 ICT บันทึกว่ารอบ e23 ก่อนหน้าหยุดที่ Primary readiness ขณะ native state เป็น `closed/1`. รอบนั้นทำ role workflows ไป 0/5 และคืนสิทธิ์ครบตาม `e23-r2-browser-stop-restoration-20261210.json`

### Production preparation

- เวลา 19:49 ICT Vercel ยังผูกกับ `sornar/smartkpi:main` และ Supabase มี migration เดิม 27 รายการ เวลา 20:19:51 ICT อ่านยืนยันการตัด Git link เดิมตามอนุมัติ Production release ใช้ gated pipeline ของ `sornar/pm-workspace` และ canonical ยังชี้ไป 2.0.1
- ผู้ใช้อนุมัติการดำเนินการแบบ sole operator และส่ง PGP ciphertext ของ Production 6 รายการไปยัง release host ด้วย Windows DPAPI ก่อนส่งเฉพาะ runtime values ของแต่ละ slot ให้ Vercel Production อ่านยืนยัน `autoAssignCustomDomains=false` เวลา 20:23:04 ICT ในรอบ `c9da2510` ภายใต้ lease ถึง 21:34 ICT มีคำอนุมัติให้คืนค่าเดิมเมื่อปิดช่วง release
- SQL Editor ใช้ compatibility migrations `20261202000100` ถึง `20261202000700` แยก 7 transactions โดยตรวจ ledger หลังแต่ละรายการ เวลา 20:41:22 ICT ตรวจครบ 34 migration records และยืนยัน raw source SHA-256 ของทั้ง 7 รายการ Native state เป็น `compatibility/0`, `legacyWriteHold=false` และ writers, admissions, cutoffs เป็น 0 ทั้งหมด ฐานยังรองรับ write path ของ 2.0.1 ตาม compatibility mode.
- Staged Production `sin1` มี Primary `dpl_E8cstXQSXsvfojB7tsWieNtg7vkW` และ Fallback `dpl_Q479nXHSJZsDEE7u8zfsZMv4NKUj` ตรงคู่ SHA และ archive ทั้งสอง ตรวจ provider runtime bindings ของ Workspace, KPI และ ingress ผ่าน TLS 1.3 ทั้งสอง slot
- เวลา 21:28:18 ICT ตรวจ fresh TLS 1.3 และ SCRAM-SHA-256 พร้อม effective startup OIDs เดิมครบหกบัญชี แผนเดิมเริ่ม 10 ธันวาคม 2026 เวลา 21:19:29.335 ICT กำหนดอายุบัญชี 90 วันถึง 10 มีนาคม 2027 เวลา 21:19:29.335 ICT และรักษา Fallback 14 วันถึง 24 ธันวาคม 2026 เวลา 21:19:29.335 ICT ผู้รับผิดชอบ rotation คือ `PM`
- ผู้ใช้อนุมัติหน้าต่างต่อเนื่องถึง 23:00 ICT รอบ `c9da2510` สำหรับ immutable pair และหก OIDs เดิม ตรวจ official preflight ใหม่ก่อนเริ่ม write hold หรือย้าย canonical และคืนค่า auto-assignment ตามขอบเขตเมื่อปิดช่วง

### Production cutover และการตรวจหลังปล่อย

| เวลา ICT | ผลที่ตรวจได้ |
| --- | --- |
| 21:46:32.096 | Supabase บันทึก cutoff ของ epoch 0, high-water 0 และปิดทางเขียนเดิมที่อยู่ใต้ native guard |
| 21:55:38.896–22:03:17.247 | ส่งคำขอย้าย canonical ไป Primary และตรวจ alias ยืนยันจาก provider หลัง 7 นาที 38.351 วินาที |
| 22:04:28.102 | การอ่านฐานจากอีก session ยืนยัน native `open/1` ของ Primary มี writer 3 รายการ และ held lanes, quarantined admissions กับ unknown outbox เป็น 0 ครบ เวลานี้เป็นเวลาอ่านผล ระยะ cutoff ถึงอ่านยืนยันการเปิดเท่ากับ 17 นาที 56.006 วินาที |
| 22:05:13–22:05:30 | JavaScript จาก canonical ยืนยันเวอร์ชัน `2.1.0` และ SHA ตรง Git, `/api/health` กับ `/api/ready` ตอบ 200 และ `/api/bootstrap` แบบ anonymous ตอบ 401 `UNAUTHENTICATED` |
| 22:08:30.231 | Vercel ยืนยันคืน `autoAssignCustomDomains=true` แล้ว Git link เดิมยังถูกตัด, pending promotion เป็น false, alias ยังชี้ Primary และ health/readiness ตอบ 200 |

ช่วงเวลาที่บันทึกวัดระหว่างเหตุการณ์ควบคุม cutover และการอ่านยืนยัน การตรวจ Production เป็น smoke แบบอ่านอย่างเดียว การทดสอบ writer และ rollback ของ compatible Fallback ใช้ fixture แยกตามขอบเขตด้านบน

หากต้อง rollback ให้ปิด native epoch ที่ใช้งาน ตรวจผลของ cutoff และรายการค้าง ย้าย canonical ไป compatible Fallback ที่ตรวจไว้ ยืนยัน alias แล้วเปิด epoch ถัดไปด้วย writer ของ Fallback เท่านั้น แผนนี้เก็บ compatibility migrations ไว้และใช้ Fallback ของ `6e7565704f3650470888e347bc3589adbe2437fd`. [Release verifier](docs/release-verification.md)

Canonical smoke เวลา 22:48:38 ICT เปิด `/project-review` ได้ HTTP 200 และการเรียก `/api/project-review` แบบไม่ลงชื่อเข้าใช้ได้ HTTP 401 `UNAUTHENTICATED` ตามนโยบายสิทธิ์ หลักฐานอยู่ใน `production-cutover-operation/project-review-canonical-smoke-c9da2510.json`.

Vercel logs ของ immutable Primary พบ 0 รายการตามตัวกรอง `level:(error OR fatal)` ช่วง 22:04:29–22:26:02 ICT และของ legacy ก่อน cutoff พบ 0 รายการช่วง 21:35:00–21:46:30 ICT หลักฐานอยู่ใน `production-cutover-operation/post-release-runtime-levels-c9da2510.json`.

GitHub `main` fast-forward จาก `70419ec` ถึง exact Primary `4e5e98e` แล้ว Main Verify รอบหลัง fast-forward มี E2E ผ่าน 206 รายการและไม่ผ่าน 1 รายการใน CSV import การซ้อมบน Native Next ตรง SHA ยืนยันว่า test เริ่ม concurrent update ก่อนจบ preview ได้ เมื่อรอ preview พร้อม ระบบปฏิเสธ import ด้วย HTTP 409 และคงข้อมูลใหม่ไว้ ชุดทดสอบ CSV และ import recovery หลังแก้ลำดับผ่านในเครื่อง 16/16. [Main Verify](https://github.com/sornar/pm-workspace/actions/runs/48576261943)

### Release gates

| Gate | สถานะล่าสุด | หลักฐาน |
| --- | --- | --- |
| G1 Functional | PASS | Hosted preflight v5 ตรวจ signed candidate-bound scope และ automated acceptance จาก scoped e23 R3 ทั้ง 5 lanes |
| G2 Engineering | PASS | Hosted 8 checks, Windows Native E2E 207/207, serial PostgreSQL 118/118 และ automated BAU Preview + Confirm และ recovery ผ่าน |
| G3 Security and data | PASS | Hosted preflight v5 ตรวจ signed authorization และ data-integrity evidence ตามขอบเขต R3 รวม TLS startup bindings, privilege metadata, native receipt accounting และการคืนสิทธิ์. Active retained-write denial ยังเป็น `NOT_RUN` ใน Hosted R3 |
| G4 UX and compatibility | PASS | Hosted preflight v5 ตรวจ exact automated evidence สำหรับ desktop/mobile, TH/EN, accessibility และ performance |
| G5 Deployment | PASS | Official preflight รอบต่อเนื่องเวลา 21:33:18 ICT ยอมรับ signed observations 31 รายการและได้ `readyToPromote=true` หลัง cutover ตัวตรวจโหมด enforce ยอมรับหลักฐานรวม 34 รายการและได้ `releaseReady=true` |
| G6 Cost | PASS ณ การตรวจ 21:27–21:30 ICT | Fresh dashboards ยืนยัน GitHub Free, Vercel Hobby และ Supabase Free ค่าใช้จ่ายเพิ่ม USD 0 และ ARSA API 0 requests หลักฐานใช้ได้ถึง 23:00 ICT วันที่ 10 ธันวาคม. [Resource budget](RESOURCE_BUDGET.md) |

Official live report `production-cutover-operation/production-official-verified-c9da2510.json` มี SHA-256 `306e40902f43f580489d5369765af1853e9640d4f0b90b5715ea6aaca80082bb` หลักฐาน cutover เพิ่มเติมอยู่ใน `production-routing-c9da2510-primary.json`, `post-open-database-c9da2510.json`, `post-promote-live-source-c9da2510.json`, `post-promote-smoke-c9da2510.json` และ `post-promote-alias-c9da2510.json` ในโฟลเดอร์เดียวกัน ผลคืน auto-assignment อยู่ใน `production-g5-preparation/production-assignment-window-c9da2510.json`. [Backlog](BACKLOG.md) · [Release verifier](docs/release-verification.md)

หลักฐานอยู่ใน workspace `.data/smartkpi-cicd-20261209/`. ผล R3 อยู่ใน `r3/e23-r2-business-authorized-primary-proof.json`, `r3/e23-r2-writer-clean-fallback.json`, `r3/e23-r2-retained-observation-result.json` และ `r3/restoration-20261210.json`. Pre-cutover canonical และ signed continuation อยู่ใน `production-cutover-operation/production-continuation-assignment-c9da2510.json` และ `production-cutover-operation/production-window-continuation-c9da2510.json`. Immutable Production proofs อยู่ใน `production-g5-preparation/production-stage-c9da2510-primary-readback.json` และ `production-g5-preparation/production-stage-c9da2510-fallback-readback.json`. ผล migration ที่เจ็ดอยู่ใน `production-g5-preparation/production-migration-step-7-c9da2510-verified.json` ผล preflight รอบเดิมและรอบต่อเนื่องอยู่ใน `production-cutover-operation/production-official-preflight-c9da2510.json` และ `production-cutover-operation/production-continuation-official-preflight-c9da2510.json` ผลหก startup checks อยู่ใน `production-cutover-operation/continuity-readback-c9da2510.json`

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
