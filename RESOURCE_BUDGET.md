# SmartKPI Resource Budget

ผลอ่าน dashboard วันที่ 9 ธันวาคม 2026 ตามเวลาไทย

| Provider | แผนและผลอ่าน | ผลต่อ release |
| --- | --- | --- |
| GitHub | Free, Actions compute ใช้ USD 0.57 จาก USD 12 ที่รวมในแผน, dashboard แสดง storage 0 GB จาก 0.5 GB ยอด metered ที่แสดงได้รับส่วนลดเท่ากัน | มี headroom สำหรับ Verify 25 นาทีและ Package Preview 15 นาทีบน standard Linux runner หนึ่งชุด ตรวจยอดอีกครั้งก่อน retry [GitHub Billing](https://github.com/settings/billing) |
| Vercel | Hobby, Fluid Active CPU 7m 17s, Fluid Provisioned Memory 0.28 GB-hrs, Function Invocations 2.8K, Fast Data Transfer 159.82 MB, Build CPU 1h 34m | ผู้ใช้ยืนยัน personal/non-commercial ใช้แพ็กเกจ prebuilt และโปรเจกต์เดิมเมื่อผ่านเงื่อนไข [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) |
| Supabase | Free, ใช้ database quota สูงสุดที่ dashboard สรุปไว้ 0.053 จาก 0.5 GB, uncached egress 0.011 จาก 5 GB, Auth 13 จาก 50,000 MAU รอบ 21 พ.ย.–21 ธ.ค. 2026 | ใช้ฐาน e23 เดิมเมื่อสิทธิ์ทดสอบพร้อม เก็บข้อมูลจริงใน Production แยกจาก fixtures [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | เครื่องมือ benefit แสดง monthly benefit สูงสุด USD 100 ถึง 26 ธ.ค. 2026 เวลา 22:45 น. ไทย ยอดเครดิตที่ใช้ได้จริงและ model eligibility สำหรับรอบนี้ยังไม่ยืนยัน | รอบนี้ใช้ Codex และคำสั่ง deterministic การใช้ ARSA API 0 requests / USD 0 |

ใช้ GREEN ต่ำกว่า 70%, AMBER 70–<85%, RED 85–<95% และ CRITICAL ตั้งแต่ 95% ตามนโยบายโครงการ เก็บ reserve สำหรับการตรวจที่จำเป็นและ rollback ใช้ค่าสูงสุดของกลุ่มที่เกี่ยวข้องเมื่อประเมินช่วงความเสี่ยง

ก่อนจัดคิวงานให้ตรวจยอดปัจจุบันและขอบเขตงานใน provider ของโครงการ หลักฐาน G6 ผูกกับ SHA ที่จะ promote และใช้เวลาหมดอายุจากช่วงที่ตรวจสอบได้

- [GitHub included usage](https://docs.github.com/en/billing/reference/product-usage-included)
- [Vercel Hobby limits](https://vercel.com/docs/plans/hobby) และ [Vercel Terms of Service](https://vercel.com/legal/terms)
- [Supabase billing and quotas](https://supabase.com/docs/guides/platform/billing-on-supabase)
