# SmartKPI release verification

## CI และ Preview

`Verify PM Workspace` ทดสอบ push และ pull request บน GitHub Actions ด้วย PostgreSQL และ browser fixtures แยกจากข้อมูลจริง งานที่ถูกแทนที่บน ref เดียวกันหยุดอัตโนมัติ งาน package ทำต่อเมื่อ Verify และ runtime dependency audit ผ่านบน push ของ release branch ที่รองรับ `sornar/dev/release/*` และ branch simplification เดิม Package job ใช้ source และ SHA จาก event เดียวกันและสร้าง Preview artifact สำหรับมาตรวจรับในโปรเจกต์ที่มี Vercel Protection

ใช้ [Hosted CI provenance](hosted-ci-provenance.md) เพื่อตรวจ repository ID, workflow ID, hash ของ workflow และ receipt writer จาก trusted policy รวมถึง run/attempt, ชุดทดสอบ และ digest ของ artifact การแก้ workflow ต้องอัปเดต hash ที่ host pin หลัง review

## ตรวจความพร้อมตามช่วงด้วย release verifier

เรียกจาก verifier checkout ที่ review แล้ว พร้อม manifest และ clean candidate checkout

```text
npm run release:verify -- manifest.json candidate-repo --evidence stage-bundle.json --hosted-ci locator.json --stage-preflight
npm run release:verify -- manifest.json candidate-repo --evidence preflight-bundle.json --hosted-ci locator.json --preflight
npm run release:verify -- manifest.json candidate-repo --evidence complete-bundle.json --hosted-ci locator.json
```

- **Stage preflight** ส่งผล `stageEvidenceReady=true` และ exit 0 เมื่อ exact Git, Hosted CI, Protected Preview และหลักฐาน G1–G4/G6 ผ่าน Release host ยังต้องตรวจ Stage permit, exclusive lease และ target ก่อนสร้าง staged deployments หลักฐาน build root, Production DB, rollback และ exact promotion approval เข้าสู่ preflight รอบถัดไป
- **Preflight** ส่งผล `readyToPromote=true` และ exit 0 เมื่อ G1–G6 ที่ใช้ก่อน promote ผ่านครบ รวม Protected Preview, build identity, DB compatibility, rollback และ authorization ที่ครอบคลุม candidate โดยตรง
- **Production verification** ต้องมี preflight evidence ที่ยังใช้ได้และ observations เพิ่มจาก canonical alias, live candidate source และ Production smoke เมื่อครบจึงได้ `releaseReady=true` และ exit 0
- **Audit** ใช้ `--audit` เพื่ออ่าน raw-Git provenance ผล exit 0 ยืนยันได้เฉพาะ provenance ทั้งสอง readiness flags เป็น false

ตัวตรวจส่งออก `smartkpi.release-verification.v4` และใช้ registry ที่ล็อกไว้ใน [release acceptance](../src/domain/release-acceptance.ts) มันอ่านหลักฐานอย่างเดียว การ publish และ promote ใช้ execution lease และ credentials ของ operator แยกจาก GitHub runner

## หลักฐานที่ใช้

| Gate | หลักฐาน |
| --- | --- |
| G1 | ขอบเขตที่ตรวจได้และผล automated business workflows ที่ผูกกับ candidate |
| G2 | Manual Preview + Confirm สำหรับ BAU ซึ่งเป็นพฤติกรรมผลิตภัณฑ์ และผล unit, Classic KPI, lint, typecheck, build, Postgres, CSV repeat และ E2E |
| G3 | UTF-8 CSV, dependency audit และ automated acceptance ของ role scope, RLS, secrets และ data integrity |
| G4 | Automated acceptance สำหรับ desktop, mobile, Thai, English, accessibility และ performance |
| G5 | Git provenance, GitHub run/attempt, protected Preview, artifact identity, database compatibility, rollback และ standing authorization ที่ครอบคลุม exact candidate หลัง promote ต้องอ่าน alias, source และ smoke จาก canonical domain |
| G6 | GitHub Free และ [หลักฐาน Actions ของ Public repo](quota-aware-ci.md#g6-for-the-public-repository), Vercel Hobby eligibility/headroom, Supabase Free/headroom, ARSA eligible usage หรือหลักฐาน 0 requests และค่าใช้จ่ายเพิ่มเป็นศูนย์ |

ยืนยันต้นทุนงาน GitHub จาก repo และ SHA ที่จะใช้จริง ตรวจคิว พื้นที่ artifact แคช และส่วนสำรองก่อนส่งทีละงาน บันทึกข้อมูลระดับบัญชีที่ไม่ได้อ่านเป็น `null` ผล `REVIEW_REQUIRED` ใช้ประกอบการตรวจเท่านั้น การลงนาม G6 ทั้งห้ารายการและการตรวจอายุหลักฐานโดย release host ยังคงบังคับ

กรณี automated acceptance ผูกแต่ละ receipt กับผลทดสอบที่ตรวจย้อนกลับได้ในชุดเดียวกับ SHA รวม role workflows ที่ใช้ environment ตรงกับ release plan หลักฐานเหล่านี้แทน Manual UAT ตาม [Release status](../RELEASE_STATUS.md) สถานะ PASS, FAIL, BLOCKED และ NOT_APPLICABLE รายงานตามสิ่งที่ทดสอบได้จริง G6 ต้องผ่านเสมอ

## Trust policy และ receipt

ตั้ง `SMARTKPI_RELEASE_TRUST_FILE` ให้เป็น absolute path นอก verifier และ candidate checkouts ใช้ `smartkpi.release-trust.v1` พร้อม `candidateSha`, `authorities` และ `hostedCi` แต่ละ authority มี `keyId`, `memberId`, `publicKeyPem` แบบ Ed25519 และรายการ `checks` ที่ได้รับอนุญาต

Bundle ใช้ `smartkpi.release-bundle.v1` แต่ละ envelope มี `keyId`, `payload` ซึ่งเป็น JSON string ที่เซ็นแล้ว และ `signature` เป็น canonical Base64 ของลายเซ็น 64 bytes Payload ใช้ `smartkpi.release-receipt.v1` พร้อม `candidateSha`, `issuedAt`, `evidenceReference` และชนิดหลักฐาน

- `kind: "lint"` ใช้ `lint` ซึ่งมีจำนวน errors, warnings, baselineWarnings, changedWarnings และ releaseCriticalWarnings ที่ได้จาก lint collector
- `kind: "checks"` ใช้รายการ `stage`, `check`, `status` และ `evidenceReference` ลงนามโดย authority ที่ได้รับ scope ตรงกับ observation นั้น
- ทุก `RESOURCE` observation ต้องมี `validUntil` แบบ ISO timestamp ตรงกับเวลาที่หลักฐาน provider ยังใช้ได้ กรณีโควตาใช้จุดหมดอายุไม่เกินรอบ quota reset หรือ expiry ของ receipt แล้วแต่ว่าอย่างใดถึงก่อน
- `LOCAL/PROVENANCE` และ `HOSTED_CI/VERIFY` มาจากการอ่าน Git และ GitHub จริงโดย verifier ส่วน `LOCAL/LINT` มาจาก lint receipt เฉพาะชนิด

หลักฐานเก่าที่มี PM UAT ให้อ่านตาม release record ของรุ่นนั้น สำหรับ v4 ให้ provision trust policy สำหรับชุด check ปัจจุบันและสร้าง bundle จาก automated observations ที่ตรวจได้ รหัสข้อผิดพลาดและ digest ในผล JSON ใช้ตามรอยการตรวจได้โดยไม่เปิดเผย private evidence references หรือ signature

## Promote และบันทึกหลักฐาน

เก็บ SHA, GitHub run/attempt, artifact digest, Preview deployment ID, staged Production ID และ rollback ID ใน release record เดียวกัน อ่าน DB compatibility และ rollback ก่อนปิด preflight จากนั้นใช้สิทธิ์เดิมของ operator โปรโมต staged Production deployment ตาม ID ที่ตรวจแล้ว อ่าน canonical alias และเรียก health/readiness ก่อนปิด release หากพบ regression ให้ใช้ rollback ที่ผ่าน compatibility ตาม release authorization และยืนยัน health หลังสลับกลับ

- [Hosted CI provenance](hosted-ci-provenance.md)
- [GitHub environment secrets สำหรับ private repositories](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#environment-secrets)
- [Vercel promoting a deployment](https://vercel.com/docs/deployments/promoting-a-deployment)
ขั้นตอน Stage, Promote และ Rollback จาก trusted host อยู่ใน [Production release host](production-release-host.md)
