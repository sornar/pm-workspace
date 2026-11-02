# PM Workspace — v2 source checkout

เว็บติดตามงานสำหรับหลายทีม รวม Master Data, Ordering และ Allocation Management

**Source architecture:** PM and KPI use server-only Supabase PostgreSQL connections in Google mode. Google Identity Services provides sign-in, account approval and 72-hour sessions. See the [architecture ADR](docs/ARCHITECTURE.md) and [onboarding guide](docs/ONBOARDING.md). The deployed commit, schema readiness and access cutover mode require separate operator verification; local source does not establish production state.

## สิ่งที่อยู่ในรุ่นนี้

- UTF-8 CSV-only import, export and templates across data menus for the G3=B reduced release candidate; XLSX is disabled. Existing preview, row-level results and resumable imports remain. See [Import/export guide](docs/import-export.md).
- Dashboard, My Tasks, Team Tasks, Projects, Reviews และ Settings เป็นภาษาไทย
- Team → Workstream เป็น taxonomy กลางร่วมกันของ Task และ KPI; Task derive Team จาก Workstream ส่วน KPI รองรับ Team-wide หรือ Workstream ภายใน Team เดียวกัน
- FTE ที่ `/fte` ใช้ convention **Actual | Plan** สำหรับ Capacity รายสัปดาห์, Work Type (BAU/PROJECT/ADHOC), owner 1 คน + supporters หลายคน, Actual รายวัน, review/close workflow และ read-only CSV reporting; legacy member อาจยังไม่มี default capacity, Actual แก้ได้ตามปกติถึง 7 วันหลังสัปดาห์สิ้นสุด และหลังจากนั้นใช้ PM-controlled Exceptional Backfill โดยไม่ปลดล็อก historical Plan; dashboard derives สัญญาณจาก ledger เดียวกันและไม่เก็บยอดรวมซ้ำ
- ตารางและบอร์ดสถานะ พร้อมค้นหาและกรองทีม กลุ่มงาน เจ้าของ โปรเจกต์ ประเภท ความสำคัญ และกำหนดส่ง
- งานประจำและงานโปรเจกต์; งานเชื่อมโยงแยก owner / deadline / status / history
- สิทธิ์มี COMPATIBILITY (legacy PM/Member) และ ENFORCED (Workspace Admin/Team PM/Team Member); ENFORCED จำกัดการอ่านและจัดการตาม Team และ Project scope ดู [ตารางสิทธิ์](docs/ONBOARDING.md#2-สิทธิ์หลัก)
- งานที่ต้องตรวจ: ส่งตรวจ → PM อนุมัติ หรือส่งกลับพร้อม feedback; ปิดงานข้ามขั้นตอนผ่าน API ไม่ได้
- Supabase PostgreSQL สำหรับ production; Google Identity Services สำหรับ Gmail และ Workspace พร้อม PM approval
- Sidebar ดัดแปลงจากไฟล์ที่ผู้ใช้ให้: desktop 60/300 px, ขยายเมื่อ hover, mobile แบบเต็มหน้าจอ พร้อมการใช้งานด้วยแป้นพิมพ์
- ธีมสว่าง/มืด; วันและกำหนดส่งใช้ Asia/Bangkok

## เปิดโหมดสาธิต

ต้องใช้ Node.js 22.16 ขึ้นไปภายในช่วงที่ระบุใน `package.json` และเครื่องที่เชื่อม npm registry ได้

```sh
npm install
npm run demo
```

จากนั้นเปิด `http://localhost:3000` และเลือกบัญชีสาธิต PM หรือสมาชิก ไม่มี Google credentials ที่ต้องตั้งสำหรับ demo

**Demo ไม่ใช่ฐานข้อมูล production:** ใช้ข้อมูลสมมติ 3 บัญชี / 2 โปรเจกต์ / 12 งานใน `.data/demo.json` มีแถบ DEMO ชัดเจน ไม่เชื่อม Google และเปิดได้เฉพาะเครื่อง local ห้ามใช้เก็บข้อมูลจริงของบริษัท ถ้าต้องการเริ่ม demo ใหม่ ให้หยุด server แล้วลบเฉพาะ `.data/demo.json` ที่ยืนยันว่าเป็นข้อมูลทดสอบ

## ตรวจสอบระบบหลังติดตั้ง dependencies

```sh
npm test
npm run demo:api
```

คำสั่งแรกใช้ Node test runner ในตัว คำสั่งที่สองเปิดเฉพาะ API สำหรับการตรวจระบบ ไม่ได้แสดง React UI โดย `/api/health` จะตอบสถานะและ mode

## Production configuration

Set `APP_MODE=google`, `APP_URL`, `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, `SUPABASE_DB_URL`, `SUPABASE_KPI_DB_URL`, and `SUPABASE_CA_CERT`.

Set `WORKSPACE_SCOPE_ID` to the **exact original value** of `GOOGLE_SPREADSHEET_ID`. This identifies the migrated Supabase workspace, not a live Sheets connection. The legacy variable remains a compatibility alias. When both are non-empty, they must match or startup fails. Never substitute the Supabase project reference or generate a new identifier.

If the old variable was deleted, recover its original value from your deployment configuration history and set `WORKSPACE_SCOPE_ID`. The scope and browser recovery hash are unchanged by the rename. Keep the old alias during a future rollout if the previous build might be restored; older builds still require that name. See [operational hardening](docs/operational-hardening.md) for the migration and local verification instructions.

`GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_PRIVATE_KEY` are not required for normal production operation and can remain deleted. Keep `GOOGLE_CLIENT_ID`, which is still required for Google sign-in.

Use `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e` for local verification. PostgreSQL integration tests require an explicitly configured `PM_TEST_DATABASE_URL` pointing only to an approved loopback database named `pm_workspace_test*`; never point the integration harness at production. If no safe local test database is configured, report that gate as not executed rather than substituting `SUPABASE_DB_URL`. Vercel uses the native Next API runtime. `npm start` runs the standalone Node server. Both use the same PostgreSQL store in Google mode. `npm run demo` remains a local file-backed demonstration.

`GET /api/health` is liveness only. `GET /api/ready` checks database/schema readiness and returns 503 when unavailable; intended read-only maintenance remains ready. A server-generated `X-Request-ID` correlates safe structured logs. The pending migrations must be applied in order before the matching application release: `20260916183000_team_workstream_model.sql` first, then `20260916230000_fte_plan_actual.sql`. Readiness verifies the stable Team/Workstream model and the FTE relational tables. No production migration is performed by builds or tests, and this source review does not authorize deployment.

`npm run db:migrate -- --check` is a historical migration-validation tool for the legacy Sheet and saves a private backup. The PostgreSQL cutover is documented historically; do not rerun migration/cutover procedures as normal startup. Sheets credentials are needed only for explicitly invoked migration/archive tools. See [the architecture ADR](docs/ARCHITECTURE.md) and [operational hardening](docs/operational-hardening.md).

## Source / local / production evidence

- Source baseline: commit `df658172c7e46518c2b725fecb9c1bedfeea62d0`, committed `2026-09-24T12:56:50+07:00`; this checkout also contains uncommitted local improvements. Package version `2.0.0` identifies source, not a deployment.
- Historical local verification evidence is retained in the private release review. Run the checks above for the current checkout; historical results do not establish current acceptance.
- Read-only REL-01 provenance audit: `npm run release:evidence -- "<trusted-manifest.json>" "<clean-git-checkout-path>"`. Supply both paths explicitly; the candidate-specific manifest may remain in a private evidence store rather than Git. Missing inputs fail closed; old release manifests must not be reused for a new candidate. A successful provenance command does **not** prove Hosted CI, candidate-bound PM UAT or Production authorization; inspect `releaseReady` and its missing evidence separately.
- Production deployment commit/time, schema readiness and COMPATIBILITY/ENFORCED mode are **unverified in this review** (decision D14). Confirm them with the operator before rollout. About displays a Git commit when available, otherwise a validated Vercel deployment ID; local development remains `local`, and builds without an identifiable source display that the build ID is unavailable. These labels are not signed provenance evidence.
- `npm run lint` is the configured ESLint check. Structured request logs use exact bounded route labels (plus existing KPI asset/SCIM prefixes), server-generated correlation IDs, status and duration; query strings, request bodies, raw private notes and exception messages are excluded.

## โครงสร้าง source

```text
src/app/                  Next.js pages, layout และ CSS
src/components/ui/        Sidebar ต้นฉบับที่ปรับใช้ และ dialog
src/components/workspace/ หน้าจอและฟอร์มทั้งหมด
src/domain/               Types, validation, กติกาสิทธิ์, status และตัวคำนวณ
server/                   HTTP, sessions, transactional PostgreSQL repository
scripts/                  Migration, verification and historical recovery tools
tests/                   Node unit/integration tests (ไม่ติดต่อ Google จริง)
e2e/                      Playwright browser regression tests
docs/                     คู่มือปัจจุบัน, ADR และ historical archive
```

## เอกสารหลัก

- [Project templates, Calendar and FTE planning](docs/project-templates-planning.md) — แม่แบบ แผนรายสัปดาห์ การอนุมัติ และปฏิทินทำงาน
- [Production architecture / ADR](docs/ARCHITECTURE.md) — แหล่งอ้างอิงสถาปัตยกรรม production ปัจจุบัน
- [User onboarding](docs/ONBOARDING.md) — คู่มือเริ่มใช้งานสำหรับ PM และสมาชิก
- [Import/export guide](docs/import-export.md) — template, preview, row results และ recovery
- เอกสาร verification/setup/cutover รุ่นเก่าเก็บแยกไว้ใน private operator archive เป็น historical evidence
