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

## Iframe error status follow-up

The separately approved local follow-up displays iframe errors in the host viewport, including when the iframe itself is outside it. The host accepts status messages only from the same-origin current iframe. Distinct errors are shown in arrival order, each until its localized dismiss button is activated; a repeated identical pending message is combined with the existing one, and non-error status messages do not dismiss errors. When a KPI dialog is open, the current message and a synchronized dismiss control also appear inside the dialog, keeping keyboard focus within the modal. When that control is fully visible in the top-level viewport, the duplicate host notice is hidden so it cannot cover the dialog; the host notice returns if the control leaves the viewport. Long notices are height-bounded and their text can be scrolled with the keyboard. The status uses a polite live region and keyboard-operable controls. Access reset or leaving the KPI page clears the host state.

The host advertises this status capability through the existing same-origin handshake. With an older host that does not advertise it, the iframe queues local, dismissible persistent errors using the same ordering and duplicate handling; that fallback remains constrained by the iframe's visible area. Success, warning and informational iframe statuses keep their existing 5.2-second timer. CSV parsing, preview/confirm, request-ID correlation, and authorization behavior remain unchanged.

The original 24 October G3 encoding delivery only verified its toast after scrolling to the iframe bottom. The follow-up is a new local candidate; it does not retroactively change that historical result or establish Hosted CI, physical-device PM UAT, or Production acceptance.

## Release limits

This package changes only the approved five source/test/doc paths in a separate development copy. It does not publish a Git candidate, enroll a trust policy, authorize PM UAT, change a database, alter a schedule or deploy. Local fixture results do not certify Hosted CI, Production build-root identity, full G3 acceptance or G1–G5 release readiness.
