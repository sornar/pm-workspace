# CSV import encoding — G3-UTF8-01

Approved scope: `SKPI-G3-UTF8-01-SCOPE-20261024-v1` (24 October 2026). Applies to the shared `readImportFile()` used by PM imports (200 rows) and the Smart KPI iframe (2,000 rows).

## Validation contract

The existing case-insensitive `.csv` extension check and 5,242,880-byte size check run before reading bytes. XLSX remains disabled. The reader uses `File.arrayBuffer()` and native `TextDecoder('utf-8', {fatal:true})`; malformed, truncated, overlong, surrogate and out-of-range sequences fail before any rows are returned. No encoding guessing, repair, transliteration or Unicode normalization is performed. UTF-16/32 inputs are not converted.

After decoding, the approved content policy rejects U+0000–0008, U+000B, U+000C, U+000E–001F and U+007F. TAB (U+0009), LF (U+000A) and CR (U+000D) are allowed. This catches the specified NUL/control and representative binary fixtures; it is not a universal binary-file detector. A correctly encoded U+FFFD is valid data and is not rejected.

Thai text, emoji, combining characters, a leading UTF-8 BOM and interior U+FEFF retain existing behavior. The existing `parseCsv()` still owns quoting, multiline fields, headers, column counts and row limits. The reader does not parse CSV differently or alter preview/confirm, authorization, iframe request IDs, origin/source checks or recovery state.

MIME metadata is not authoritative. Valid CSV remains accepted with blank MIME or `application/vnd.ms-excel`; invalid bytes fail even when the MIME claims UTF-8. Export behavior is unchanged.

## Safe bilingual errors / ข้อความแจ้งข้อผิดพลาด

- Read failure: `อ่านไฟล์ CSV ไม่ได้ กรุณาเลือกไฟล์อีกครั้ง / Could not read the CSV file. Please choose it again.`
- Encoding failure: `ไฟล์ต้องเป็น CSV แบบ UTF-8 ที่ถูกต้อง / Invalid UTF-8 CSV. Save as UTF-8 and retry.`
- Content control: `ไฟล์ CSV มีอักขระควบคุมที่ไม่รองรับ / Unsupported control characters in CSV.`

The fixed Thai/English text is bounded and contains neither file content nor the underlying read/decoder error. Existing extension, size and parser errors remain unchanged. Save a fresh UTF-8 CSV and select it again; do not rename an Excel/binary file to `.csv`. ตรวจสอบการเข้ารหัสไฟล์เป็น UTF-8 แล้วเลือกไฟล์ใหม่ ไม่ใช้การเปลี่ยนนามสกุลแทนการส่งออก CSV

## Regression coverage

`tests/g3-utf8-import.test.ts` maps UTF8-P01–P07, N01–N10 and B01–B07 to 24 test groups. Raw malformed fixtures use bytes, not lone-surrogate JavaScript strings. Parameterized assertions cover every forbidden control in headers/data, exact size bounds and both row limits.

The two existing E2E files add G3 tests for direct/iframe rejection and valid retry, TH/EN desktop/mobile, safe error output, preservation of a separate draft and absence of import writes before confirmation. An iframe correlation test rejects stale request IDs, foreign origins and wrong message sources, then accepts the current response once. Existing CSV/XLSX/recovery tests remain unchanged.

Evidence is recorded outside product source under `.data/g3-utf8-work-20261024`. Test definitions are not a PASS claim: consult the actual terminal receipts and delivery report. Full-suite tests that create temporary Git repositories/commits or require a new Git boundary are NOT RUN under this package's explicit prohibition of protected Git operations. No assertions are weakened and no Git boundary is created to hide that limitation.

## Existing iframe presentation limitation

The unchanged KPI `.app-status` is fixed 24px above the bottom of its auto-sized iframe, not the first visible host-page viewport; it also retains its existing 5.2-second dismissal timer. Browser checks verify the text is readable and horizontally contained after real host-page `Control+End` navigation, and verify keyboard file selection, retry and correlation. This is not a claim of immediate on-screen error placement. Thai mobile direct/iframe screenshots are saved with local synthetic test evidence. Changing toast positioning/timing requires a separate scope covering iframe CSS/behavior; this package does not alter it or waive PM mobile acceptance.

## Release limits

This package changes only the approved five source/test/doc paths in a separate development copy. It does not publish a Git candidate, enroll a trust policy, authorize PM UAT, change a database, alter a schedule or deploy. Local fixture results do not certify Hosted CI, Production build-root identity, full G3 acceptance or G1–G5 release readiness.
