# SmartKPI Resource Budget

## 10 ธันวาคม 2026

ผลอ่าน provider เวลา 13:35–13:37 ICT หลัง Hosted Verify และ Preview packaging ของ candidate `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` เสร็จแล้ว ค่าใช้จ่ายเพิ่มที่ตรวจพบรวม **USD 0**. ขอบเขตล่าสุดของผู้ใช้คือทำงานบนเครื่อง หลักฐาน G6 ของรอบนี้ใช้ได้ถึง **21:37:13 ICT** ของวันเดียวกัน. [Hosted CI run](https://github.com/sornar/pm-workspace/actions/runs/48483862108) · [Release status](RELEASE_STATUS.md)

| Provider | ผลอ่านตามรอบ | Headroom และผลต่อ release |
| --- | --- | --- |
| GitHub Free | รอบ 1–31 ธ.ค. Actions gross USD 1.72 และส่วนลด USD 1.72 จาก included compute allowance USD 12. ใช้ Linux 287 นาที. Dashboard สรุป storage usage 0 GB จาก 0.5 GB และแสดง usage สะสม 2.84 GB-hours ค่าที่เรียกเก็บ compute/storage รวม USD 0 | Gross เทียบ included compute allowance อยู่ที่ 14.3% ตามมูลค่าที่ dashboard แสดง Verify จำกัด 35 นาทีและ Preview Package 15 นาทีต่อ run. [GitHub Actions usage](https://github.com/settings/billing/usage?group=2&period=3&query=product%3Aactions) · [Included usage](https://docs.github.com/en/billing/reference/product-usage-included) |
| Vercel Hobby | รอบเลื่อน 30 วัน Active CPU 515 วินาทีจาก 4 ชั่วโมง, provisioned memory 0.3 จาก 360 GB-hours, invocations ประมาณ 3,000 จาก 1,000,000 และ Fast Data Transfer 162.79 MB จาก 100 GB. Build CPU 108 นาที | Active CPU 3.6% และตัวชี้วัดอื่นที่มี quota ในผลอ่านต่ำกว่า 1%. ผู้ใช้ยืนยัน personal/non-commercial. Production packaging เตรียม prebuilt archives ไว้. [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) · [Hobby limits](https://vercel.com/docs/plans/hobby) |
| Supabase Free | รอบ 21 พ.ย.–21 ธ.ค. quota dashboard แสดง database 0.066 จาก 0.5 GB, uncached egress 0.013 จาก 5 GB และ Auth 13 จาก 50,000 MAU | Database 13.2%, egress 0.26% และ Auth 0.026%. Readback ของ e23 หลังซ้อมยืนยัน fixture databases ปิดและไม่มี temporary logins/sessions. [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | Candidate requests 0, USD 0 จาก ARSA API | ยอดเครดิตที่ใช้ได้จริงและ model eligibility สำหรับ candidate ยังรอยืนยัน งานรอบนี้ใช้ Codex และเครื่องมือ deterministic |

ตัวชี้วัดที่มี quota และตรวจได้อยู่ในระดับ GREEN ณ เวลาที่อ่าน ผลอ่านเป็นของช่วงก่อน e23 R2 เสร็จสิ้น เก็บ headroom สำหรับ mandatory acceptance, live verification และ compatible rollback และอ่าน provider budget ใหม่ก่อนงาน hosted รอบถัดไปหลังหลักฐานหมดอายุ. หลักฐานอยู่ใน `.data/smartkpi-cicd-20261209/candidate-resource-observation-4e5e98e-post-ci-20261210.json`.

## 9 ธันวาคม 2026

ผลอ่าน dashboard วันที่ 9 ธันวาคม 2026 ตามเวลาไทย

| Provider | แผนและผลอ่าน | ผลต่อ release |
| --- | --- | --- |
| GitHub | Free, Actions compute ใช้ USD 0.57 จาก USD 12 ที่รวมในแผน, dashboard แสดง storage 0 GB จาก 0.5 GB ยอด metered ที่แสดงได้รับส่วนลดเท่ากัน | เพดานต่อ run คือ Verify 35 นาทีและ Package Preview 15 นาทีบน standard Linux runner ตรวจยอดอีกครั้งก่อน retry [GitHub Billing](https://github.com/settings/billing) |
| Vercel | Hobby, Fluid Active CPU 7m 17s, Fluid Provisioned Memory 0.28 GB-hrs, Function Invocations 2.8K, Fast Data Transfer 159.82 MB, Build CPU 1h 34m | ผู้ใช้ยืนยัน personal/non-commercial ใช้แพ็กเกจ prebuilt และโปรเจกต์เดิมเมื่อผ่านเงื่อนไข [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) |
| Supabase | Free, ใช้ database quota สูงสุดที่ dashboard สรุปไว้ 0.053 จาก 0.5 GB, uncached egress 0.011 จาก 5 GB, Auth 13 จาก 50,000 MAU รอบ 21 พ.ย.–21 ธ.ค. 2026 | ใช้ฐาน e23 เดิมเมื่อสิทธิ์ทดสอบพร้อม เก็บข้อมูลจริงใน Production แยกจาก fixtures [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | เครื่องมือ benefit แสดง monthly benefit สูงสุด USD 100 ถึง 26 ธ.ค. 2026 เวลา 22:45 น. ไทย ยอดเครดิตที่ใช้ได้จริงและ model eligibility สำหรับรอบนี้ยังไม่ยืนยัน | รอบนี้ใช้ Codex และคำสั่ง deterministic การใช้ ARSA API 0 requests / USD 0 |

ใช้ GREEN ต่ำกว่า 70%, AMBER 70–<85%, RED 85–<95% และ CRITICAL ตั้งแต่ 95% ตามนโยบายโครงการ เก็บ reserve สำหรับการตรวจที่จำเป็นและ rollback ใช้ค่าสูงสุดของกลุ่มที่เกี่ยวข้องเมื่อประเมินช่วงความเสี่ยง

ก่อนจัดคิวงานให้ตรวจยอดปัจจุบันและขอบเขตงานใน provider ของโครงการ หลักฐาน G6 ผูกกับ SHA ที่จะ promote และใช้เวลาหมดอายุจากช่วงที่ตรวจสอบได้

- [GitHub included usage](https://docs.github.com/en/billing/reference/product-usage-included)
- [Vercel Hobby limits](https://vercel.com/docs/plans/hobby) และ [Vercel Terms of Service](https://vercel.com/legal/terms)
- [Supabase billing and quotas](https://supabase.com/docs/guides/platform/billing-on-supabase)
