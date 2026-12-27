# SmartKPI Production release host

ใช้ Node.js 24 บน release host เดียวที่ PM อนุมัติ เรียกจาก checkout ของตัวควบคุม release ที่ review แล้ว ให้ checkout ของ application candidate เป็น clean checkout แยกต่างหาก GitHub Actions ทำ Verify และ Preview packaging ตามเดิม เก็บ Vercel และฐานข้อมูล Production ไว้กับ release host ภายใต้ lease ที่ครอบคลุม operation และ deployment pair จริง

## ตั้งค่า release host

กำหนด `SMARTKPI_PRODUCTION_HOST_FILE` เป็น absolute path ของ JSON นอก checkouts ให้สิทธิ์อ่านและเขียนเฉพาะผู้ดูแล release host และเก็บ `stateDirectory` ในพื้นที่เดียวกัน เตรียมไฟล์ trust policy สำหรับ release verifier ตาม [Release verification](release-verification.md) และ pin ไฟล์ `package.json` กับ `dist/vc.js` ของ Vercel CLI ที่ตรวจแล้ว ติดตั้ง CLI ในพื้นที่ที่ candidate แก้ไขไม่ได้

| Field | Value |
| --- | --- |
| `schema` | `smartkpi.production-host.v1` |
| `provider` | Vercel `project`, `projectName`, `team`, `teamId`, canonical `domain`, `region`, Supabase `databaseProject`, `databasePooler` และ SHA-256 ของ workspace scope ใน `scopeSha256` |
| `authorities` | รายการ `{ keyId, publicKeyPem, operations }` โดย public key เป็น Ed25519 SPKI และ scope เป็น `stage-fallback`, `stage-primary`, `promote`, `rollback` หรือ `recover-lock` ที่ authority มีสิทธิ์จริง |
| `stateDirectory` | Absolute path ของไดเรกทอรีที่สร้างไว้สำหรับ lock และ operation journals |
| `releaseTrustFile` | Absolute path ของ trusted release policy ซึ่ง pin candidate และ Hosted CI |
| `vercelPackageDirectory` | Absolute path ของ pinned Vercel npm package |
| `vercelPackageSha256`, `vercelEntrySha256` | SHA-256 ของ `package.json` และ `dist/vc.js` ตามลำดับ |
| `packagingWorkflow` | `.github/workflows/verify.yml` สำหรับ packaged releases ปัจจุบัน หรือ path ของ workflow แบบเดิมที่ host เคยตรวจแล้ว |
| `useExistingProjectStageCredential` | Optional boolean เริ่มต้นปิด ตั้งเป็น `true` เมื่อมีสิทธิ์อ่าน Vercel Automation Bypass เดิมของ project นี้สำหรับ Stage GET เท่านั้น |

ใช้บัญชี Vercel CLI ของ host ที่มีสิทธิ์กับ project นี้และ `GITHUB_TOKEN` ที่อ่าน Actions ของ repository ได้ โหลดเฉพาะ database URLs ของ stage slot ปัจจุบันจาก secret store ของ host เข้า process environment ได้แก่ `SUPABASE_DB_URL`, `SUPABASE_KPI_DB_URL` และ `SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL` ตัวควบคุมส่งค่าเหล่านี้ให้ Vercel CLI child process ระหว่าง Stage เท่านั้น `SMARTKPI_STAGE_PROBE_BYPASS` เป็นทางเลือกสำหรับ credential ที่มีอยู่แล้วและได้รับอนุญาตให้ใช้กับ GET ของ deployment ที่กำลังตรวจ หรือใช้ Vercel Authentication เข้าถึง endpoint เดียวกันแล้วเรียก `reconcile`

## เตรียม inputs ของ operation

1. เก็บ absolute path และ SHA-256 ของ raw Git manifest, signed release bundle, Hosted CI locator และ sanitized database witness แยกจาก source ใช้ G6 ที่ยังอยู่ภายในเวลาของ evidence ตาม [Release verification](release-verification.md)
2. สำหรับ Stage ให้ตรวจ GitHub Production package ภายใต้ tooling commit ที่ review แล้ว ดาวน์โหลด exact artifact ID และตรวจ SHA-256 ตาม provider จากนั้นตรวจและเตรียม Vercel Build Output API v3 ซึ่ง build แบบ Production บน Linux จาก exact source tree เก็บเฉพาะ `.vercel/output` ใน upload directory และ materialize links จากภายใน archive ไปยังไฟล์ปลายทางที่เทียบเนื้อหาแล้ว เก็บ directory นี้ในพื้นที่ trusted ของ host ระหว่างตรวจและ deploy
3. เก็บ packaging provenance JSON fields `candidate`, `tree`, `ref`, `toolingCommit`, `packagerSha256`, `run`, `attempt`, `artifactId`, `artifactSha256` ของ GitHub ZIP และ `archiveSha256` ของ Vercel archive Workflow Verify ใช้ชื่อ `smartkpi-prebuilt-production-<slot>-<candidate>-<attempt>` ส่วน packaging workflow แบบเดิมใช้ชื่อที่ไม่มี attempt suffix ตัวควบคุมตรวจ workflow path, run, attempt, artifact digest และ expiry กับ GitHub ก่อน Stage
4. เก็บ sanitized database witness จาก approved Supabase project ใน schema `smartkpi.production-host-database-witness.v1` พร้อม `releaseId`, `operation`, `databaseProject`, `scopeSha256`, `observedAt`, `database`, `sessionUser`, `effectiveUser`, `phase`, `epoch` และ `writers` จาก catalog จริง ใช้ `postgres` สำหรับ database/session และ `pm_cutover_owner` สำหรับ effective user แปลง writer ของทั้งสอง slots เป็น `slot`, `store`, `oid` แบบ decimal string, `identitySha256`, `eligible`, `passwordExpiresAt` และ `activatedEpoch` hash คำนวณจาก UTF-8 ของ JSON array `[store, database, startupLogin]` ใช้ UTC ISO timestamps ที่มี milliseconds
5. Stage หลัง native cutover ใช้ phase `open` และ `activeDeployment` ตรงกับ canonical predecessor พร้อม writer ใหม่สองชุดที่ยัง inactive การเริ่มต้น native ครั้งแรกใช้ compatibility epoch 0 และ `legacyWritesPreserved=true` สำหรับ Promote หรือ Rollback ให้ operator ที่มีสิทธิ์ทำ native fence และเก็บ readback สดภายในห้านาที โดยเพิ่ม `activeDeployment: null`, `cutoff` ที่มี `epoch`, `highWater`, `closedAt`, `unresolvedAdmissions: 0`, `unresolvedDispatches: 0` และ `{ lane, held }` ของ `auth`, `automation`, `bau`, `classic`, `google_groups`, `limiter`, `period`, `scim`, `team`, `workspace` พร้อม deployment ID จริงในแต่ละ writer ตรวจ reconciliation ของ native และผลกระทบค้างจาก legacy ก่อนยืนยันว่า lane เปิดได้

ตัวอ่าน [Production DB witness](../scripts/production-host-witness.sql) ใช้ PostgreSQL client ใน read-only transaction ให้ operator ตรวจ Supabase project ตาม lease ก่อนเชื่อมต่อ ตั้งค่า libpq service ใน host secret store แล้วส่งค่า `writers` เป็น JSON array ของ `{ slot, store, login }` สำหรับหกบัญชีของ release นี้ ผลลัพธ์มี role fingerprints กับ OIDs

```text
psql -X -qAt --set=release_id=<release-id> --set=operation=<operation> --set=database_project=<supabase-project> --set='writers=<six-role-json>' --file=scripts/production-host-witness.sql
```

Native operator ใช้ `pm_cutover.register_writer` ผูก cohort หลังมี Stage binding, `pm_cutover.close_generation` เพื่อหยุด admission ของ incumbent, และ `pm_cutover.reopen` หลังยืนยัน canonical route แล้ว ค่า `scope` และ deployment IDs ต้องมาจาก plan ที่ได้รับอนุมัติ การ reopen เพิ่ม epoch หนึ่งขั้นและเปิด writer ของ target ที่ตรงกัน ตรวจ readback หลังแต่ละ transition และหยุดหากผลจาก DB หรือ routing ยังไม่ชัดเจน

ดาวน์โหลด ZIP ตาม GitHub artifact ID ผ่าน `GET /repos/sornar/pm-workspace/actions/artifacts/<artifact-id>/zip` แบบรักษา binary bytes แล้วใช้ตัวตรวจและ materializer ที่อยู่ใน repository ไฟล์ binding ของ packaging runs แบบเดิมต้องเพิ่ม `toolingRef` ที่อ่านยืนยันจาก GitHub ส่วน workflow Verify ใช้ candidate ref เดียวกัน

```text
python scripts/materialize-production-artifact.py <verified-provider-zip> <packaging-binding-json> --output <fresh-absolute-directory>
```

คำสั่งตรวจ archive, inventory, compiled SHA และ bytes หลัง materialize ก่อนคืน `inputSha256` ใช้ผล fingerprint ต่อไปนี้ตรวจค่าเดียวกันกับไฟล์ที่เตรียมส่งจริง

```text
node --experimental-strip-types scripts/operate-production-release.ts fingerprint <absolute-output-directory> <exact-sha>
```

ถือ `inputSha256` จากผล fingerprint เป็น digest ของ normalized input และใส่ใน operation permit

## ลงนาม permit และดำเนินการ

ผู้มี scope ตาม host policy ออก permit สำหรับ operation เดียว ใช้ schema `smartkpi.production-host-permit.v1` โดยใส่ `operation`, `releaseId` แบบ 8–32 lowercase hex เดียวตลอดรอบ, `provider` จาก host policy, `pair: { primary, fallback }` ที่มี SHA 40 ตัว, `predecessor: { deployment, candidate }` ของ canonical ปัจจุบัน และ `lease: { reference, operator, startsAt, expiresAt }` จากการจองช่วงดำเนินการจริง

- `verification` ใช้ `{ candidateRepo, manifest, bundle, hostedCi }` โดยสามไฟล์หลักฐาน และ `databaseWitness` มีรูปแบบ `{ file, sha256 }`
- `stage-fallback` และ `stage-primary` ใช้ `artifact: { directory, inputSha256, archiveSha256, packaging, writers }` โดย `packaging` เป็น `{ file, sha256 }` และ `writers` มี `{ store, identitySha256 }` สามรายการของ slot นั้น
- `promote` และ `rollback` ใช้ `staged: { primary, fallback }` แต่ละ slot มี `{ deployment, candidate }` ที่ตรวจ runtime binding แล้ว

ให้ signer ของ host สร้าง envelope `{ keyId, payload, signature }` โดย `payload` เป็นข้อความ JSON ที่ลงนามด้วย Ed25519 บน UTF-8 bytes ตรงตัว และ `signature` เป็น Base64 ใช้ key custody ที่ได้รับอนุญาตนอก repository ตัวอย่างสำหรับ host ที่ใช้ OS-restricted key file ซึ่ง `<operation-payload.json>` มีข้อมูลข้างต้น

```js
const { readFileSync, writeFileSync } = require('node:fs');
const { createPrivateKey, sign } = require('node:crypto');
const [payloadPath, keyPath, keyId, outputPath] = process.argv.slice(2);
const payload = readFileSync(payloadPath, 'utf8');
const key = createPrivateKey(readFileSync(keyPath));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 key required');
const signature = sign(null, Buffer.from(payload), key).toString('base64');
writeFileSync(outputPath, JSON.stringify({ keyId, payload, signature }) + '\n', { flag: 'wx', mode: 0o600 });
```

ตรวจบน Vercel ว่า Git auto-deploy link ถูกตัดแล้ว, Deployment Protection ปกป้อง generated hosts และ auto-assignment ปิดอยู่ตาม lease ก่อนทำ Stage รัน fallback ก่อน primary และรอ `STAGED_AND_BOUND` ทั้งสองงาน ตัวควบคุมบันทึก intent ก่อนส่งคำสั่งและทำ post-readback กับ alias ของจริง ใช้ `reconcile` กับ permit เดิมหาก timeout หรือยังรอ runtime evidence

```text
node --experimental-strip-types scripts/operate-production-release.ts apply <absolute-stage-fallback-envelope>
node --experimental-strip-types scripts/operate-production-release.ts reconcile <absolute-stage-fallback-envelope>
node --experimental-strip-types scripts/operate-production-release.ts apply <absolute-stage-primary-envelope>
node --experimental-strip-types scripts/operate-production-release.ts reconcile <absolute-stage-primary-envelope>
node --experimental-strip-types scripts/operate-production-release.ts apply <absolute-promote-envelope>
node --experimental-strip-types scripts/operate-production-release.ts reconcile <absolute-promote-envelope>
```

เมื่อได้ `READY_AWAITING_BINDING` ให้ใช้ `host`, `deployment` และ `expiresAt` จากผลล่าสุด เปิด `https://<host>/api/health` โดยพิมพ์ URL ของ generated deployment ตรงใน address bar ของเบราว์เซอร์ที่ผ่าน Vercel Authentication แล้ว SmartKPI อาจตอบ `403 ORIGIN` เพราะ generated host อยู่นอก canonical app origin เรียก `reconcile` ภายในช่วงดังกล่าวเพื่อเก็บผล TLS runtime จาก Vercel logs และตรวจ binding หากมี bypass credential ที่อนุมัติไว้แล้ว ตัวควบคุมจะลอง GET ได้หนึ่งครั้งภายใน lease และ challenge เดิม เมื่อเปิด `useExistingProjectStageCredential` ตัวควบคุมค้นหา credential เดิมที่ active เพียงรายการเดียวจาก authenticated project GET ผ่าน management token ที่มีอยู่หรือ Vercel CLI session เดิม แล้วใช้เฉพาะใน request header ของ `/api/health` บน immutable host [Vercel Authentication](https://vercel.com/docs/deployment-protection/automated-agent-access), [Runtime Logs](https://vercel.com/docs/logs/runtime)
เมื่อได้ `ROUTE_VERIFIED_AWAITING_NATIVE_REOPEN` ให้ DB operator เปิด generation ที่สอดคล้องกับ deployment ที่ canonical domain เสิร์ฟจริง เก็บหลักฐาน Production alias, build source, API readiness และ business smoke หลังเปิดใน signed final bundle ใช้ `verify` กับ envelope ใหม่ที่มี final bundle, readback ล่าสุดของ native generation และ lease ที่ยัง valid คำสั่งตรวจ epoch หลัง reopen, official evidence, canonical และ health ก่อนรายงาน `PRODUCTION_RELEASE_VERIFIED` จึงปิด lease และคืน auto-assignment ตาม release plan

```text
node --experimental-strip-types scripts/operate-production-release.ts verify <absolute-final-promote-envelope>
node --experimental-strip-types scripts/operate-production-release.ts apply <absolute-authorized-rollback-envelope>
node --experimental-strip-types scripts/operate-production-release.ts reconcile <absolute-authorized-rollback-envelope>
node --experimental-strip-types scripts/operate-production-release.ts verify <absolute-post-rollback-envelope>
```

ใช้ rollback permit ที่ระบุ verified fallback และ fence readback สดเมื่อ primary ที่ยืนยัน alias แล้ว unhealthy หลัง route กลับให้เปิด native generation ของ fallback และเก็บ recovery evidence ตาม incident plan ผล `PRODUCTION_ROLLBACK_VERIFIED` ยืนยัน canonical fallback และ readback ของ generation ที่เพิ่งเปิด หาก outcome ยัง `UNCONFIRMED` ให้เก็บ journal และอ่าน provider ด้วย `reconcile` จนได้หลักฐานชัดเจน แม้ lease เดิมหมดแล้ว

ถ้า process หยุดและทิ้ง lock ใช้ `inspect` เพื่ออ่าน release ID, operation และ digest ของ lock ให้ authority ที่มี `recover-lock` ลงนาม payload `smartkpi.production-host-lock-recovery.v1` พร้อม `operation: 'recover-lock'`, `project`, `releaseId`, `lockedOperation`, `lockSha256`, `approvalReference`, `startsAt` และ `expiresAt` หลังตรวจว่า PID บน host เดิมจบจริง เครื่องมือจะเก็บ lock เดิมไว้ใน archive และรักษา intent สำหรับ reconciliation

### ปิด Stage intent หลังคืน Auto-assign

ใช้เมื่อ Stage Fallback อยู่ที่ `READY_AWAITING_BINDING` และ assignment window เดิมอ่านยืนยัน `abort/RESTORED` แล้ว ขั้นนี้ต้องได้รับคำอนุมัติแยกจาก Stage และใช้ authority ที่อนุญาตเฉพาะ `retire-partial-stage` ภายใต้ lease ที่มีผล Host ต้อง pin public key ของ authority นี้ใน `authorities` และ public key ของผู้ลงนาม Stage เดิมใน `stageHistoryAuthorities`

เตรียม signed payload `smartkpi.production-stage-retirement.v1` ให้ผูกกับ project, pair, incumbent, epoch, exact immutable Fallback, SHA-256 ของ Stage journal และ window archive, permit เดิมทั้ง Stage และ abort และหลักฐานฐานข้อมูลแบบอ่านอย่างเดียวอายุไม่เกินห้านาที ใช้ schema `smartkpi.production-stage-retirement-witness.v1` สำหรับ witness ของ incumbent ที่ยังเปิดเขียน

```text
node --experimental-strip-types scripts/operate-production-release.ts retire-partial-stage <signed-retirement-envelope>
```

ตัวควบคุมถือ host lock ขณะตรวจ Auto-assign เปิดอยู่, canonical และ health ของ incumbent ถูกต้อง, Fallback เดิมยังมี protection และไม่มี deployment intent หรือ native cutover ขั้นถัดไปในรอบเดิม จากนั้นเขียน `STAGE_RETIRED_UNBOUND` เป็น receipt แยกที่ตรวจย้อนกลับถึงหลักฐานเดิมได้ Release ID ใหม่จึงผ่านตัวตรวจ intent ของรอบก่อนเมื่อ receipt ยังตรงกับหลักฐานที่ลงนาม การกู้คืนแบบนี้คงเงื่อนไข runtime binding และการอนุมัติ Stage/Promote ของรอบใหม่

ให้เก็บหลักฐานต้นฉบับและ pin public key สำหรับตรวจ receipt ไว้ในโปรไฟล์ที่ใช้ Stage รอบถัดไป สำหรับผู้ลงนามเดิม ให้คง scope `assignment-window` ใน `stageHistoryAuthorities` เฉพาะเมื่อ key เดิมได้รับสิทธิ์นั้นจริง Window archive รุ่นเดิมยืนยันผลคืนค่า ส่วน signed abort permit ที่ตรวจแยกยืนยันสิทธิ์ของรอบและ lease ที่ตรงกัน

```text
node --experimental-strip-types scripts/recover-production-host-lock.ts inspect
node --experimental-strip-types scripts/recover-production-host-lock.ts archive <absolute-recovery-envelope>
```

## ตรวจหลักฐานโดยไม่ทำ deployment

ตั้ง `SMARTKPI_RELEASE_TRUST_FILE` และ read-only GitHub credential ตาม host policy แล้วใช้ `gate` กับ paths แบบ absolute คำสั่งนี้ตรวจ signed bundle และ exact hosted CI จาก provider โดยอ่านอย่างเดียว

```text
node --experimental-strip-types scripts/operate-production-release.ts gate <stage-preflight|preflight|enforce> <exact-primary-sha> <manifest> <clean-candidate-repo> <signed-bundle> <hosted-ci-locator>
```

ขอบเขตคำสั่ง `apply` ครอบคลุม Stage และ routing เท่านั้น เตรียม schema, writer grants, native fence, egress reconciliation, reopen และ restore project settings ภายใต้สิทธิ์ของ operator ที่เกี่ยวข้อง Verification รับเฉพาะ actual evidence จาก operations เหล่านั้น GitHub Free, Vercel Hobby และ Supabase Free ใช้ resource policy เดียวกับ G6 ของ release verifier

- [Vercel CLI deploy](https://vercel.com/docs/cli/deploy)
- [Vercel CLI promote](https://vercel.com/docs/cli/promote)

## ช่วงสลับรุ่นบน Vercel

Production packaging ทำงานต่อจาก Preview บน GitHub Actions สำหรับ release branch ที่ลงท้าย `-primary` หรือ `-fallback` โดยใช้ commit และ runtime เดียวกัน GitHub เก็บ artifact แยกตาม SHA และ run attempt เป็นเวลา 3 วัน สำหรับ workflow นี้ให้ระบุ `.github/workflows/verify.yml` ใน host config

ก่อน Stage ให้เพิ่ม `assignment-window` ในขอบเขตของ signing authority ที่ PM อนุมัติ และระบุ `assignmentWindow: ["open", "abort"]` ใน signed Stage Fallback permit ส่วน final promote หรือ rollback permit ระบุ `assignmentWindow: ["restore"]` ตัวควบคุมตรวจ project, canonical, การตัด Git link, สถานะ promotion, inventory, native witness และ lease ก่อนเปลี่ยนการตั้งค่า

ตัวควบคุมแยก `BLOCKED` ที่เกิดก่อน lease ออกจากงานที่ยังค้างเฉพาะรายการที่ Vercel ยืนยันตัวตนตรงกันและปฏิเสธการเริ่ม build ด้วยสิทธิ์ทีมของผู้เขียนหรือข้อมูลผู้เขียน commit ที่ขาด รายการต้องเคยข้าม build, ไม่มี build หรือคิว และไม่มี domain ถูก assign ตัวควบคุมอ่าน inventory และเส้นทาง canonical อีกครั้งก่อนใช้ผล รายการที่ผ่านการตรวจต้องยังอยู่ใน inventory ด้วยสถานะและตัวตนเดิม ส่วน deployment ที่เกิดใน lease ยังใช้การตรวจตามเดิม สิทธิ์ที่ Vercel ปฏิเสธยังมีผล

```text
node --experimental-strip-types scripts/operate-production-window.ts open <stage-fallback-envelope>
node --experimental-strip-types scripts/operate-production-release.ts apply <stage-fallback-envelope>
```

เมื่อ `verify` ยืนยัน Primary หรือ Fallback ที่เปิดเขียนบนโดเมนจริงแล้ว ให้ส่ง final envelope พร้อม native witness สดเพื่อคืน Auto-assign

```text
node --experimental-strip-types scripts/operate-production-window.ts restore <final-envelope>
```

กรณีหยุดก่อน cutoff ใช้ `abort` พร้อม signed Stage Fallback permit และหลักฐานสดว่า deployment เดิมยังเปิดเขียนอยู่ หากผู้ให้บริการตอบไม่ครบให้รัน `reconcile` ก่อน ตัวควบคุมจะอ่านผลจาก Vercel และบันทึกผลใน release journal หากผลยังเป็น `REQUEST_NOT_APPLIED` ใช้ `retry` ภายใต้ lease ที่ยังมีผล เมื่อหมดเวลาต้องมีสิทธิ์ช่วงใหม่สำหรับการเปลี่ยนค่าครั้งถัดไป

```text
node --experimental-strip-types scripts/operate-production-window.ts reconcile <same-operation-envelope>
node --experimental-strip-types scripts/operate-production-window.ts retry <fresh-operation-envelope>
```

### ใช้ staged pair เดิมใน lease ใหม่

รอบที่ทำ Stage ทั้งสอง slot แล้วคืน Auto-assign ด้วย `abort` สามารถใช้ release ID เดิมกับ lease ใหม่ที่ PM อนุมัติ หลังปิด window เดิม ให้เก็บ archive `production-assignment-window-<release-id>.json`, stage journals สองไฟล์, signed Stage permits เดิม และหลักฐานที่ permits อ้างถึง รวมผลอ่าน PostgreSQL และ packaging proofs

ตั้ง `stageHistoryAuthorities` ใน host config ให้มี public keys ที่ได้รับอนุมัติสำหรับตรวจ Stage เดิม พร้อม operations `stage-fallback` และ `stage-primary` ตาม scope เดิม Lease ใหม่ใช้ operational authority ใน `authorities` สำหรับการลงนามคำขอใหม่

ผู้ลงนามที่มี scope `resume-stage-window` ใช้ schema `smartkpi.production-stage-window-resume.v1` และระบุ `operation: "resume-stage-window"`, `approvalReference`, `releaseId`, `provider`, `pair`, `predecessor`, `lease`, `verification`, `databaseWitness`, `baseEpoch` และ `staged: {primary, fallback}` พร้อม exact deployment และ candidate ของแต่ละ slot ใส่ SHA-256 ของ original archive ใน `originalWindowSha256` และระบุ `originalStages: {primary, fallback}` โดยแต่ละรายการมี `permit` เป็น evidence `{file, sha256}` ของซองเดิม และ `journalSha256` ของ journal เดิม

ใช้ official `--preflight` ฉบับปัจจุบันที่อนุมัติให้ promote สอง immutable IDs ภายใต้ lease ใหม่ SQL witness แบบอ่านอย่างเดียวใช้ `operation: "stage-fallback"` และต้องยืนยัน incumbent ที่ `baseEpoch` ยัง open พร้อม OIDs และ writer fingerprints เดิมทั้งหกยัง eligible และยังไม่ activated ตัวควบคุมยืนยันลายเซ็นและ digest ของ Stage เดิมทั้งสอง ตรวจ Vercel ว่าสอง deployment ยัง READY และมี SSO และยืนยัน canonical ของ incumbent ก่อนเปิด window รอบใหม่ เมื่อมี route หรือ native intent ของรอบนี้ให้ตรวจผลของ intent นั้นก่อนดำเนินงานอื่น

```text
node --experimental-strip-types scripts/operate-production-stage-resume.ts apply <signed-resume-envelope>
node --experimental-strip-types scripts/operate-production-stage-resume.ts reconcile <same-signed-resume-envelope>
```

เมื่อ `apply` ส่งคำขอแล้ว ตัวควบคุมบันทึก `REQUESTED` และยืนยัน `OPEN` จาก readback เดิม `reconcile` ใช้ซองเดิมเพื่ออ่านผล หากได้ `REQUEST_NOT_APPLIED` ใช้ `retry` ได้หนึ่งครั้งเมื่อ lease และ witness ในซองยังมีผล หลังได้ `OPEN` ทำ native close, promote, reopen, verify และ restore ด้วย permits ของ lease ใหม่ ถ้าจบก่อน cutover ใช้ signed `abort` ตามขั้นตอน assignment window หลักฐานเดิมคงอยู่ใน archive เดิม โดยการคืน window ครั้งนี้จะบันทึกที่ `production-assignment-window-<release-id>-resumed.json`

### ใช้คู่เดิมหลัง native close ไม่เกิดผล

ใช้ได้ครั้งเดียวเฉพาะคู่ที่เคย resume แล้ว `abort` จนได้ `RESTORED` และมีหลักฐานอิสระว่า `native-close-primary` หมดอายุโดยไม่เกิด cutoff ห้ามใช้เมื่อมี route, retry ของ native, งานค้างใน readback, การลงทะเบียน writer ของคู่ที่เตรียมไว้ หรือหลักฐานไม่ครบ ห้ามเริ่มด้วย `fallback` หรือสร้าง Stage ซ้ำ การเพิ่ม code ใน repository ไม่มีผลต่อสิทธิ์หรือ pin บน host

- หลังอนุมัติแยก ให้ host ผูก `unappliedHistory` กับ `releaseId`, `windowSha256` ของไฟล์ `-resumed.json`, `signedReadbackSha256` ของซองผลอ่าน และ `authorities` สำหรับตรวจลายเซ็นเก่าเท่านั้น คง `stageHistoryAuthorities` สำหรับ Stage ต้นฉบับ ผู้ตรวจผล SQL Editor ต้องแยกจากผู้ลงนาม close เก็บไฟล์และค่าเหล่านี้บน host ส่วนตัว
- ผู้ลงนามรอบใหม่ต้องมีทั้ง `resume-stage-window` และ `resume-after-not-applied` ใช้ approval และ lease ใหม่หลัง lease เดิมสิ้นสุดและยืนยัน RESTORED แล้ว ผูกคู่เดิมทุกประการ เพิ่ม `afterNotApplied` ใน signed resume permit ซึ่งประกอบด้วย `windowSha256`, `intentSha256`, `signedReadbackSha256` และ `resumePermit`, `closePermit`, `abortPermit` แบบ `{file, sha256}` ของซองที่ลงนามจริงทั้งสาม
- เก็บ checkpoint OPEN, intent, SQL ทั้งสองไฟล์และ readback เดิมไว้ครบ ตัวตรวจสร้าง SQL จาก permit เพื่อเทียบ digest ตรวจลายเซ็น เวลาหมดอายุ ผล NOT_APPLIED และ witness ก่อน abort คำขอ abort ต้องเกิดใน lease แม้ผลยืนยันจะมาทีหลัง จากนั้นตรวจ witness สดของ incumbent, epoch และหก OID เดิม พร้อม G1–G6, preflight, SSO, inventory และ health ใหม่
- ใช้ `primary-resume` กับ inbox ใหม่และ permits เฉพาะ lease ปัจจุบัน เก็บไฟล์ native ใหม่ใต้ชื่อ `<release-id>-after-not-applied-native-*` และบันทึกตอนคืน Auto-assign ใน `production-assignment-window-<release-id>-resumed-after-not-applied.json` เก็บ archive สองชุดก่อนหน้าและผลอ่านเดิมไว้เสมอ หากตรวจไม่ผ่านให้หยุดและตรวจสถานะจริง ห้ามแก้ไขหลักฐานเพื่อรันซ้ำ

รอบนี้ใช้ผลอ่านสดตาม `scripts/production-host-witness.sql` ที่ระบุชัดว่าไม่มี cutoff ไม่มีงานค้าง ทุก lane ว่าง และ writer ที่เตรียมไว้ทั้งหกมี `deployment` และ `activatedEpoch` เป็น null ตรวจ selection ของ Issue จาก close และ Stage ทั้งสอง slot เมื่อ route ด้วยผลแรก ต้องอ้างไฟล์ witness และ digest ของ close ที่ pipeline เพิ่งตรวจผ่านโดยตรง หลัง reopen อนุญาตให้อ่านสถานะใหม่ได้ใน epoch เดิม ตรวจ OID เดิมครบทั้งตอน route, verify, restore และ abort

หากต้องอ่านผลซ้ำขณะปิด writer ให้คง close checkpoint, intent, SQL และผลลงนามเดิมทุกไฟล์ ใช้ SQL อ่านอย่างเดียวของ challenge เดิมกับผู้สังเกตการณ์อิสระที่ได้รับอนุญาต เขียนซองผลใหม่แยกเป็น `<stem>-<challenge 24 ตัวแรก>-refresh-<observationSha256>.json` ใน state ของ host ใส่ `closeRefresh` ใน signed route permit โดยระบุ `envelopeSha256` ของไฟล์ permit ของ native close ที่ pipeline เก็บ และ `observationSha256` ของไฟล์ผลใหม่นี้ ระบุ `databaseWitness` เป็นผล witness ที่ตัวตรวจ SQL Editor ได้จากซองใหม่เท่านั้น ต้องยืนยัน SQL และลายเซ็นทั้งสองครั้ง มี cutoff และ OID เดิม ผลใหม่กว่า อยู่ในห้านาทีและ lease เดิม ห้ามรันคำสั่งปิดซ้ำ ห้ามใช้ผลก่อนหน้าเพื่อ abort เมื่อมีคำสั่ง native รอบใหม่แล้ว

หาก lease หมดก่อนเริ่ม native รอบใหม่ ใช้ `cleanup-stage-resume` ที่อนุมัติแยกตามขั้นตอนด้านล่างโดยคง `unappliedHistory` เฉพาะรอบนั้นไว้ ต้องไม่มีไฟล์ native ใหม่หรือ route ใด ๆ ตรวจทั้งตอน apply, reconcile และ retry ก่อนคืน Auto-assign และเก็บ archive ใหม่แยกจากสองชุดเดิม

### คืน Auto-assign เมื่อ resumed window ค้างก่อน cutover

หาก lease ของ resumed window หมดอายุขณะ Auto-assign ยัง OFF หรือบัญชี standby ถูกปิดจน `abort` ปกติใช้ไม่ได้ ให้ใช้สิทธิ์ `cleanup-stage-resume` ที่ PM อนุมัติแยก เริ่ม lease ใหม่ไม่เกิน 30 นาที ผูกกับ `releaseId`, `provider`, `pair`, `predecessor`, `baseEpoch`, `verification`, `databaseWitness` และ `approvalReference` ใน schema `smartkpi.production-stage-resume-cleanup.v1` ใส่ `previousResumeLease` และ `previousResumePermitSha256` จาก `resumedFrom` และคำนวณ `previousWindowSha256` จากไบต์ของ window journal ปัจจุบัน ขั้นตอนปกติใช้ได้ก่อนมี route หรือ native intent ของรอบนี้เท่านั้น กรณีคำสั่งปิด writer หมดอายุโดยไม่มีผลหนึ่งหรือสองครั้ง ให้ใช้เงื่อนไขเฉพาะด้านล่าง

อ่าน witness จาก Supabase SQL Editor ของ Production project ที่ได้รับอนุมัติ แทน `<release-id>` และ `<project-ref>` ด้วยค่าจากขอบเขต PM เก็บ JSON object ในคอลัมน์ `cleanup_witness` เป็นไฟล์ และอ้าง SHA-256 ของไฟล์นั้นใน `databaseWitness`

```sql
begin read only;
set local role pm_cutover_owner;
select jsonb_build_object(
  'schema', 'smartkpi.production-stage-resume-cleanup-witness.v1',
  'operation', 'cleanup-stage-resume', 'releaseId', '<release-id>',
  'databaseProject', '<project-ref>', 'scopeSha256', encode(sha256(convert_to(s.scope, 'UTF8')), 'hex'),
  'database', current_database(), 'sessionUser', session_user, 'effectiveUser', current_user,
  'phase', s.phase, 'epoch', s.epoch, 'activeDeployment', s.deployment,
  'cutoff', (select jsonb_build_object('epoch', c.epoch) from pm_cutover.cutoff c where c.epoch = s.epoch),
  'observedAt', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
) as cleanup_witness
from pm_cutover.state s where s.singleton;
commit;
```

```text
node --experimental-strip-types scripts/operate-production-stage-resume-cleanup.ts apply <signed-cleanup-envelope>
node --experimental-strip-types scripts/operate-production-stage-resume-cleanup.ts reconcile <same-signed-cleanup-envelope>
```

Controller ตรวจว่า Production ยังเสิร์ฟ incumbent ที่ healthy และ PostgreSQL ยัง open ใน epoch เดิมโดยมี `cutoff: null` ใช้ witness อายุไม่เกินห้านาที และตรวจ inventory ตั้งแต่เริ่ม resumed lease ก่อนคืน Auto-assign เป็น ON หากอ่านพบ ON อยู่แล้วจะบันทึกผลจาก readback จาก `REQUEST_NOT_APPLIED` ใช้ `retry` ได้หนึ่งครั้งภายใน lease และอายุ witness เดิม ไฟล์ `production-assignment-window-<release-id>-before-cleanup-<sha256>.json` เก็บไบต์ journal ที่ลงนามไว้เพื่อใช้ตรวจครั้งต่อไป

### คืน Auto-assign เมื่อปิด writer ครั้งเดียวและได้ `NOT_APPLIED`

ใช้ได้เฉพาะรอบที่ PM อนุมัติให้คืน Auto-assign แยก หลัง lease ของ `resume / OPEN` แรกหมดอายุ โดยมีคำสั่งปิด Primary เพียงครั้งเดียวและผลอ่านที่ผู้สังเกตอิสระลงนามหลังคำสั่งหมดเวลา ต้องมี Stage และประวัติเปิดรอบที่ตรวจได้ครบ ห้ามมี retry, cutoff, route หรือการกู้อื่น เก็บหลักฐานต้นฉบับไว้ทั้งหมด ขั้นตอนนี้ไม่มีสิทธิ์ปิดหรือเปิด writer เปลี่ยน alias ออก permit เพื่อ Promote หรือเปิดรอบเดิมซ้ำ

รอบที่รองรับต้องมีไฟล์ประวัติ Stage ทั้งสองชุดและมี checkpoint ในกลุ่ม `<release-id>-pipeline-*` เพียงไฟล์เดียว คือ `resume-window` ที่ตรงกับ lease เดิม หากมี `open-window`, `stage-fallback` หรือ `stage-primary` จากการทำ Stage ผ่าน primary pipeline ให้หยุดและเก็บทุกไฟล์ไว้เพื่อประเมินแยก ห้ามลบหรือเปลี่ยนชื่อหลักฐานให้ผ่านตัวตรวจ ซอง Resume และ Stage ต้องมี `releaseCenter` ตรงกับข้อมูลรุ่นและผู้ดำเนินการในคำสั่งปิดเดิม หากพบหลักฐาน `-recover-*` แม้เพียงไฟล์เดียวให้หยุด

1. ใช้โปรไฟล์แยกบน host ที่เชื่อถือ ให้ผู้ลงนามปัจจุบันรายเดียวถือเฉพาะ `cleanup-stage-resume` และ `cleanup-after-first-unapplied-close` ใช้กุญแจคนละชุดกับประวัติทั้งหมด คง `stageHistoryAuthorities` สำหรับตรวจ Stage ทั้งคู่ ห้ามรวม `unappliedHistory` หรือ `routedReopen` ในโปรไฟล์นี้
2. สร้าง permit cleanup ตามหัวข้อก่อนหน้าด้วยคำอนุมัติใหม่และ lease ใหม่ไม่เกิน 30 นาที ใส่เฉพาะ `firstUnappliedClose` สำหรับหลักฐานการปิดครั้งแรก มี `resumePermit` และ `closePermit` เป็นคู่ `file` กับ `sha256` ของซองเดิม รวมถึง `intentSha256` และ `signedReadbackSha256` ของไฟล์เดิม ห้ามใส่ `unappliedClose`, `releaseCenter` หรือ `assignmentWindow` ใน permit นี้
3. ใช้ผลอ่านสดจาก SQL Editor ด้วยวิธีและส่วน SELECT ในหัวข้อถัดไป โดยใช้สำเนา **readback ของการปิดครั้งแรกเท่านั้น** ตรวจทุกค่าของเก้าบัญชีเทียบกับผลลงนามครั้งนั้น ยกเว้นเวลาอ่าน ต้องเปิดเขียนที่ incumbent และ epoch เดิม ไม่มี cutoff, งานค้างหรือ binding ของ standby ผลอ่านต้องอยู่ใน lease ใหม่และมีอายุไม่เกินห้านาทีเมื่อเขียนค่า
4. ผูก `firstCloseCleanup` ในโปรไฟล์ที่ป้องกันไว้กับ `releaseId`, `baseEpoch`, `approvalReference`, `permitSha256` ของข้อความ payload ที่ลงนามหลังรวม digest ผลอ่านสด, `checkpointSha256` ของไฟล์เปิดรอบเดิม และ `rosterSha256` จาก `nativeRosterDigest` ของคำสั่งปิดเดิม กำหนด `authorities` ย้อนหลังสองรายการ ผู้ลงนามเดิมตรวจได้เฉพาะ `resume-stage-window` กับ `native-close-primary` และผู้สังเกตเดิมตรวจได้เฉพาะ `native-sql-editor-observe`
5. ใช้คำสั่ง cleanup และกติกา reconcile กับ retry เดิม ก่อนและหลังคืน Auto-assign เป็น ON ให้ตรวจว่า deployment ทั้งคู่ยัง READY และ nonce ตรง ตรวจรายละเอียดสดของทั้งคู่เทียบกับ ID, host, region, SHA และหลักฐานแพ็กเกจที่ลงนามไว้ ตรวจเส้นทางและสุขภาพของรุ่นเดิมด้วย ก่อนส่งคำขอ เครื่องมือจะตรวจเวลาอีกครั้งหลังบันทึกไฟล์ โดยหยุดทันทีเมื่อครบห้านาทีจากเวลาที่อ่านฐานข้อมูลหรือเมื่อ lease หมดอายุ แล้วแต่ว่าอย่างใดถึงก่อน หากมีหลักฐานขัดกัน ให้หยุดและเก็บสถานะไว้ เมื่อสำเร็จจะได้ `cleanup / RESTORED` ซึ่งปิดรอบนี้ถาวร ห้ามนำไปแทนบันทึก `abort` เพื่อขอเปิดรอบซ้ำ

### คืน Auto-assign เมื่อคำสั่งปิด writer ทั้งสองครั้งเป็น `NOT_APPLIED`

ใช้เฉพาะรอบที่ PM ระบุและอนุมัติแยก หลัง lease ที่สองหมดอายุและ window เดิมยังเป็น `resume / OPEN` เท่านั้น เครื่องมือจะตรวจลายเซ็นของ Stage ทั้งคู่ การปิดครั้งแรกและ abort รวมถึง resume และการปิดครั้งที่สอง ต้องมีผลอ่านลงนามโดยผู้สังเกตอิสระหลังคำสั่งหมดเวลาทั้งสองครั้ง checkpoint เปิดรอบตรงสองรายการ และไม่มี cutoff, route, การลองปิดซ้ำหรือคำสั่งถัดไป เก็บไฟล์ต้นฉบับทุกชุดไว้ในพื้นที่ที่ host ป้องกัน

1. ใช้โปรไฟล์เฉพาะที่มีผู้ลงนามปัจจุบันรายเดียว แยกกุญแจจากประวัติทั้งหมด ให้เฉพาะ `cleanup-stage-resume` และ `cleanup-after-unapplied-close` คง `stageHistoryAuthorities` และ `unappliedHistory` เดิม เพิ่ม `unappliedHistory.cleanupOnly` พร้อม `authorities` สำหรับตรวจลายเซ็นย้อนหลังของรอบที่สอง และ SHA-256 ของไบต์จริงทั้งห้ารายการ ได้แก่ `windowSha256` ของ OPEN, `resumePermitSha256`, `closePermitSha256` ของซองลงนาม, `intentSha256` และ `signedReadbackSha256` ของการปิดครั้งที่สอง
2. ใช้ permit cleanup ตามหัวข้อก่อนหน้า คงคู่รุ่น ผู้ให้บริการ การตรวจสอบ และ epoch เดิม ใช้ lease ใหม่ไม่เกิน 30 นาที เพิ่ม `unappliedClose` ที่มี `resumePermit` และ `closePermit` เป็นคู่ `file` กับ `sha256` ของซองเดิม พร้อม `intentSha256` และ `signedReadbackSha256` ที่ตรงกับโปรไฟล์ ห้ามนำหลักฐานนี้กลับไปเปิด Stage, ปิด writer หรือ Promote
3. ก่อนลงนาม ให้เก็บ `databaseWitness` สดจาก SQL Editor ในธุรกรรมอ่านอย่างเดียว ใช้สำเนาไฟล์ **readback** ที่ตรวจ hash แล้วของครั้งที่สอง เก็บส่วนเปิด transaction, role, ขอบเขตฐานข้อมูล, subquery `facts(result)` และ commit ไว้ครบ แทนเฉพาะ `select result as native_editor_readback from` ด้วยส่วนด้านล่าง ห้ามใช้ไฟล์เปลี่ยนสิทธิ์หรือแก้ไฟล์ต้นฉบับ ผล `nativeReadback` ต้องตรงกับผลลงนามครั้งที่สองทุกค่านอกจากเวลาที่อ่าน ตรวจทั้งเก้าบัญชีและการผูก standby ข้าม deployment จาก snapshot เดียวกัน เก็บผลและคำสั่งไว้เฉพาะใน host

```sql
select jsonb_build_object(
  'schema','smartkpi.production-stage-resume-cleanup-witness.v1',
  'operation','cleanup-stage-resume','releaseId',result->'releaseId',
  'databaseProject',result->'databaseProject','scopeSha256',result->'stateScopeSha256',
  'database',result->'database','sessionUser',result->'sessionUser','effectiveUser',result->'effectiveUser',
  'phase',result->'phase','epoch',result->'epoch','activeDeployment',result->'activeDeployment',
  'cutoff',result->'cutoff','observedAt',result->'observedAt','nativeReadback',result,
  'standbyBindings',(
    select count(*) from jsonb_array_elements(result->'cohorts') as c(cohort)
    cross join lateral jsonb_array_elements(cohort->'writers') as a(writer)
    join pg_roles p on p.oid::text = writer->>'oid'
    join pm_cutover.writer w on w.login_oid = p.oid or w.login_name::text = p.rolname::text
    where cohort->>'name' in ('primary','fallback')
  )
) as cleanup_witness from
```

ใช้คำสั่ง cleanup เดิมด้านบน ตรวจ alias, SHA, health, readiness และ inventory ก่อนคืน Auto-assign เป็น ON และตรวจซ้ำหลังเปลี่ยน หากผลยังไม่ชัดให้ `reconcile` ด้วยซองเดิมเท่านั้น เมื่อยืนยัน OFF จึงใช้ `retry` ได้ครั้งเดียวในช่วงที่ lease และผลอ่านห้านาทียังใช้ได้ หากค้างที่ `REQUESTED` จนหมดเวลาและยัง OFF ให้หยุด เก็บ OPEN เดิมกับบันทึกคำขอและผลอ่านล่าสุดไว้ ขอสิทธิ์กู้คืนกรณีนี้แยก ห้ามเปลี่ยนซอง รีเซ็ตจำนวน retry หรือเขียนค่าโดยตรง

## รัน pipeline ตามลำดับด้วยคำสั่งเดียว

ผู้ดูแล release host เปิดใช้ `scripts/run-production-pipeline.ts` ด้วยบัญชีของ host ที่ได้รับอนุมัติ ใช้ไดเรกทอรี input นอก checkout และ state directory ที่อนุญาตเฉพาะ operator ตัวรันใช้ signed envelope ของแต่ละขั้นจาก authority ที่กำหนดใน host config ชื่อไฟล์เรียงตามงานดังนี้

| Primary | Compatible fallback |
| --- | --- |
| `open-window.json`, `stage-fallback.json`, `stage-primary.json` | ใช้ staged pair และ window เดิม |
| `close-primary.json`, `route-primary.json`, `reopen-primary.json` | `close-fallback.json`, `route-fallback.json`, `reopen-fallback.json` |
| `verify-primary.json`, `restore-primary.json` | `verify-fallback.json`, `restore-fallback.json` |

ใช้ release ID เดียวกันทั้งรอบ ใส่ envelope ใหม่จาก release authority เมื่อได้หลักฐานจริงจาก stage หรือ database witness ขั้นก่อนหน้า โหมดรออ่านได้สูงสุด 7,200 วินาที ทุกการเปลี่ยนสถานะยังตรวจอายุ lease ของตัวเอง เมื่อรันซ้ำ ตัวรันอ่าน journal ของ mutation ที่อาจถูกส่งไปแล้ว

```text
node --experimental-strip-types scripts/run-production-pipeline.ts primary <release-id> <absolute-signed-input-directory> 1800
node --experimental-strip-types scripts/run-production-pipeline.ts primary-resume <release-id> <absolute-signed-input-directory> 1800
node --experimental-strip-types scripts/run-production-pipeline.ts fallback <release-id> <absolute-signed-input-directory> 1800
node --experimental-strip-types scripts/run-production-pipeline.ts recovery <new-release-id> <absolute-signed-input-directory> 1800
```

### กู้การเปิดเขียนที่ Primary หลังสลับเส้นทางแล้ว

ใช้เฉพาะกรณีที่ host ตรวจ `ROUTE_VERIFIED` แล้ว window แบบ resume ยัง OPEN และคำสั่งเปิดเขียนทั้งต้นฉบับและคำสั่งทดแทนมีผลอ่านลงนาม `NOT_APPLIED` หลังหมดเวลาทั้งคู่ ต้องมี PM อนุมัติแยกสำหรับ release ID คู่เดิม, cutoff เดิม และ lease ใหม่ไม่เกินหนึ่งชั่วโมงที่เริ่มหลัง lease เก่าหมดอายุ ห้ามสลับเส้นทาง ปิด writer สร้างบัญชี หรือส่งคำสั่งเดิมอีกครั้ง ห้ามใช้ pipeline ปกติสำหรับขั้นตอนกู้นี้

1. เก็บ host profile แยกนอก Git ใช้ `routedReopen` ตาม `ReopenPolicy` ผูก SHA-256 ของคำอนุมัติ หลักฐานเก่า และไฟล์ permit ใหม่ ตรวจซอง Stage กับ `stageHistoryAuthorities` และตรวจประวัติ Promote กับ `routedReopen.authorities` เท่านั้น ให้ operator ใหม่มีเฉพาะ `recover-routed-primary`, `native-reopen-primary`, `promote` สำหรับ verify และ `assignment-window` สำหรับ restore เท่านั้น อีกกุญแจหนึ่งมีเฉพาะ `native-sql-editor-observe` แยกจากทุกกุญแจเดิม
2. ตรวจ G1–G6 ใหม่ ใช้ SQL อ่านผลเดิมของขั้น close ใน SQL Editor อ่านสถานะปิดสด แล้วให้ observer ลงนาม `freshClose` ผูกผลกับ challenge และ digest เดิม เก็บ permit `native-reopen-primary` ที่มี `routedReopen` ผูก cutoff ทุกค่า, approvalReference, SHA-256 ของ JSON.stringify(history) และ freshClose คงรายชื่อ OID และวันหมดอายุเดิมทั้ง 9 บัญชี
3. ใช้ `scripts/operate-production-native.ts recover-routed` กับไฟล์ permit เมื่อพร้อมยืนยันจริงเท่านั้น เครื่องมือทวน preflight, Issue, canonical, health และ inventory ย้อนถึงจุดเริ่ม lease เดิม สำรอง journal และ window แล้วออกคำสั่งเพียงครั้งเดียว ตรวจ SHA-256 และเวลาใน SQL Editor ก่อน Run ตามสิทธิ์ที่อนุมัติ อ่านผลด้วยไฟล์ readback คู่กัน ให้ observer ลงนามแล้วใช้ `reconcile-routed` กับ permit เดิม หยุดหากผลไม่ชัดเจน ไม่มี retry อัตโนมัติ
4. ใช้ซอง `promote` ใหม่ผูก witness ที่เปิดเฉพาะ Primary ที่ epoch เดิมบวกหนึ่ง ใช้ `scripts/operate-production-release.ts verify` พร้อมหลักฐาน enforce และตรวจ `releaseReady=true` อ่านผล SQL สดอีกครั้ง ลงนามและอ้างไฟล์ใน `routedObservation` ของ permit คืนค่า พร้อม `assignmentWindow: ["restore"]` ใช้ `scripts/operate-production-window.ts restore` เพื่อคืน Auto-assign หลังตรวจ writer สด หากขาดการตอบกลับ ใช้ `reconcile` ตรวจสถานะ ห้ามส่งคำสั่งซ้ำ
5. ตรวจ Auto-assign ON, alias, คู่ deployment และ health สดหลังคืนค่า เฝ้าดูอย่างน้อย 10 นาที ตรวจหลักฐานการเปิดเขียนอีกครั้งแล้วส่งผลด้วย `reconcile-issue-release.ts deliver` เก็บหลักฐานทุกชุดแยกจาก source และ CI

### การตรวจ Issue และบันทึกผลการปล่อยรุ่น

ให้ผู้มีสิทธิ์ลงนาม `releaseCenter` โดยผูก version, actorId ของผู้ดูแลที่ยัง active และ issueIds กับคู่ commit ก่อนเริ่ม Stage ทั้งสอง slot ต้องใช้รายการเดียวกัน ตัวรันส่ง `WORKSPACE_SCOPE_ID` และ URL บัญชี workspace ตาม slot ให้ตัวตรวจอ่านข้อมูลเฉพาะตอน Stage ก่อนปิด writer และก่อนเปลี่ยนเส้นทางไป Primary หรือ Fallback ในรอบกู้คืน เก็บค่าใน secret store ของ host ห้ามส่งให้ CI

กรณี Primary ผ่าน health แต่พบปัญหาหลังคืน Auto-assign แล้ว ให้ใช้โหมด `recovery` ด้วย release ID และ lease ใหม่ พร้อมคำอนุมัติ `prepare-rollback` แยกต่างหากในแพ็กเกจ `smartkpi.fallback-preparation.v1` ที่ผูกคู่เดิม ผู้ดูแล เวอร์ชัน Fallback และ digest ของผล Promote เดิมที่ลงนามแล้ว ตรวจเทียบกับ journal และ window ที่เก็บบน host ก่อนเปิดรอบ ทุก permit ในรอบต้องอ้างไฟล์เดียวกันด้วย `releaseCenter.recovery` และ SHA-256 เดียวกัน ยืนยัน G1–G6 และสิทธิ์แยกทุกขั้นเช่นเดิม ใช้ชุดเปิด window และ Stage ทั้งสอง slot ตามด้วย `close-primary.json` แล้วใช้ชุด Fallback ทั้งหมดบน fence เดิม ตรวจ Critical ของเวอร์ชัน Fallback ซ้ำขณะปิด writer ด้วยบัญชี workspace ที่ผูกกับคู่รุ่น ห้าม Promote หรือเปิด writer ของ Primary ในรอบนี้ หากระบบเดิมไม่ผ่าน health ให้หยุดตามขั้นตอน incident เดิม

หลังยืนยัน route, writer epoch, health, Auto-assign และเฝ้าดูครบแล้ว ใช้ `scripts/reconcile-issue-release.ts deliver` บน host ด้วย permit ส่งผลที่ยังมีอายุ, Stage permit ของ writer และหลักฐานที่ลงนามตรงกับ journal และ window หากต้องส่งซ้ำด้วย lease ใหม่ ให้คง proof เดิมและแนบ permit ที่ครอบคลุมช่วงเฝ้าดูใน `releaseCenter.observationPermit` ตรวจช่วงเวลาของการเตรียมกู้คืนจาก Stage ทั้งสอง slot, route และ window ที่เสร็จแล้วเท่านั้น สิทธิ์ย้อนหลังใช้เพื่อยืนยันหลักฐานเท่านั้น การเขียนใช้ lease และ witness ปัจจุบัน

### การทำงานต่อจาก Stage

โหมด `primary-resume` เริ่มด้วย `resume-window.json` แล้วใช้ `close-primary.json`, `route-primary.json`, `reopen-primary.json`, `verify-primary.json` และ `restore-primary.json` หลัง window เปิด ตัวรันผูก checkpoints กับ digest ของ resumed lease และซอง resume และยืนยัน canonical, API health, readiness และ Auto-assign ON สดหลัง restore ก่อนรายงานผลสุดท้าย

ระหว่าง Stage ให้ secret store ตั้งตัวแปร runtime ทั้งสามด้วย prefix `SMARTKPI_PRIMARY_` หรือ `SMARTKPI_FALLBACK_` ตาม slot เช่น `SMARTKPI_PRIMARY_SUPABASE_DB_URL` ตัวรันส่งเฉพาะค่าของ slot นั้นไปยัง subprocess ที่อัปโหลด ขั้น native ใช้ Supabase SQL Editor ตามนโยบายของ PM ตัวรันคืนไฟล์ SQL ที่ตรวจ hash พร้อมคำสั่งอ่านยืนยัน ผลจาก observer ที่ลงนามและตรงกับ transaction จึงปลดล็อกขั้นถัดไป

เมื่อ Primary ถูกสลับจริงและทั้ง provider กับ health ยืนยัน `ROUTED_UNHEALTHY` ตัวรันเลือกเส้นทาง fallback ที่มี signed authority ของตัวเอง หากขาด signed input หรือหลักฐานยังไม่ครบ ผลลัพธ์จะบอกชื่อขั้นที่ค้าง หลักฐานจาก release เดิมและ synthetic tests ใช้ทดสอบตัวควบคุมได้ การเปิด permit หรือสิทธิ์ DB สำหรับ release ใหม่ยังต้องอยู่ในขอบเขตที่ PM อนุมัติ
