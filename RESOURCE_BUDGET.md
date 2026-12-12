# SmartKPI Resource Budget

## 11 ธันวาคม 2026 · รอบ 2.3.0 หลังยืนยัน Production

อ่านยอดระดับบัญชีหลัง Stage เวลา 21:54 น. และหลังยืนยันคืน Auto-assign เวลา 22:48:43 น. ICT ค่าใช้จ่ายเพิ่มเติมที่ตรวจพบเป็น USD 0 รอบนี้ใช้แผนเดิมและแพ็กเกจ prebuilt [Release 2.3.0](docs/releases/2.3.0.md)

| ผู้ให้บริการ | หลัง Stage | หลัง release | โควตาและความหน่วง |
| --- | --- | --- | --- |
| GitHub Free | 894 Linux นาที, storage 5.76 GB-hours | 894 นาที, storage 5.90 GB-hours | ใช้ 894/2,000 นาทีและ USD 5.36 ก่อนหักสิทธิ์เทียบวงเงิน USD 12 ยอดเรียกเก็บ compute และ storage เป็น USD 0 วันที่ 11 ธ.ค. ยังเป็นยอดระหว่างวันและอาจยังไม่รวม main CI [Actions usage](https://github.com/settings/billing/usage?group=2&period=3&query=product%3Aactions) |
| Vercel Hobby | CPU 604 วินาที, memory 0.35 GB-hours, 3,525 invocations, Fast Data Transfer 180.13 MB | CPU 608 วินาที, memory 0.36 GB-hours, ประมาณ 3,600 invocations, Fast Data Transfer 181 MB | โควตาที่ตรวจได้คือ CPU 14,400 วินาที, memory 360 GB-hours, 1,000,000 invocations และ Fast Data Transfer 100 GB ยอดย้อนหลัง 30 วันและหน้า usage ไม่แสดงยอดใบแจ้งหนี้ [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) |
| Supabase Free | Database 0.066 GB, uncached egress 0.019 GB, 13 MAU | Database 0.066/0.5 GB, egress 0.019/5 GB, 13/50,000 MAU | อยู่ภายในโควตาที่แสดง แผน Free ไม่มีการเรียกเก็บ overage ยอดสรุปอาจล่าช้าถึง 1 ชั่วโมง [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | 0 คำขอ, 0 tokens | 0 คำขอ, 0 tokens และ USD 0 ตลอดรอบ | รอบนี้ตรวจยืนยันเครดิตที่เข้าเงื่อนไขไม่ได้ จึงใช้ Codex และเครื่องมือ deterministic |

ตัวชี้วัดที่ตรวจได้และมีโควตาอยู่ในระดับ GREEN ยอดทั้งสองช่วงเป็นยอดระดับบัญชีและอาจล่าช้า เก็บ `resource-post-stage-dd0b65b.json` และ `resource-post-production-dd0b65b7.json` ไว้ใน `.data/smartkpi-2.3.0/` หลักฐานหลัง release ใช้ SHA-256 `65f09cb10d5971598b917e91545930f8f85a3fdceb49d53874cd28121ef48187`

## 11 ธันวาคม 2026 · หลังยืนยัน Production 2.2.0

อ่านยอดระดับบัญชีเวลา 18:31 น. เวลาไทย หลังคืน Auto-assign เปรียบเทียบกับยอดหลัง Stage เวลา 17:44 น. ไม่มีการเปลี่ยนแผนหรือเปิดบริการที่มีค่าใช้จ่ายในรอบนี้ [Release 2.2.0](docs/releases/2.2.0.md)

| ผู้ให้บริการ | หลัง Stage | หลัง release | โควตาและค่าใช้จ่ายที่ตรวจได้ |
| --- | --- | --- | --- |
| GitHub Free | 697 Linux นาที, storage 5.38 GB-hours | 697 นาที, 5.50 GB-hours | Actions compute USD 4.18 ก่อนหักสิทธิ์ USD 12 ยอดเรียกเก็บ compute และ storage เป็น USD 0 วันที่ 11 ยังเป็นยอดระหว่างวัน [GitHub Actions usage](https://github.com/settings/billing/usage?group=2&period=3&query=product%3Aactions) |
| Vercel Hobby | Active CPU 590 วินาที, Fast Data Transfer 174.58 MB | 593 วินาที, 175.01 MB | CPU รวม 14,400 วินาที, memory 0.34/360 GB-hours, ประมาณ 3,300/1,000,000 invocations หน้า usage เป็นยอดย้อนหลัง 30 วัน แสดงเฉพาะการใช้งาน [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) |
| Supabase Free | Database 0.066 GB, uncached egress 0.015 GB, 13 MAU | ค่าเดียวกับหลัง Stage | ฐานข้อมูล 0.5 GB, egress 5 GB, Auth 50,000 MAU ทุกค่าที่ตรวจอยู่ภายในโควตา แผน Free ปิดการเรียกเก็บ overage สรุปอาจช้าถึง 1 ชั่วโมง และ MAU 24 ชั่วโมง [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | 1 คำขอ, 336 tokens | รวม 1 คำขอ, 336 tokens | ค่า API ประเมิน USD 0.0001172 จากเครดิตโปรโมชั่น ยอดก่อนรัน USD 89.78 หมดอายุ 26 ธ.ค. 2026 เวลา 22:45 น. |

ตัวชี้วัดที่ตรวจได้อยู่ในระดับ GREEN การทดสอบฟีเจอร์ใช้ Windows และ GitHub CI การ promote ใช้แพ็กเกจที่สร้างไว้แล้วทั้งสองรุ่น

## ประวัติก่อน release 2.2.0 · 11 ธันวาคม 2026

ใช้ GitHub Actions บน standard Linux runner สำหรับ Primary และ compatible Fallback. ฟีเจอร์ใช้ Task read path และฟิลด์เจ้าของงานเดิม. การทดสอบข้อมูลสังเคราะห์ใช้เครื่อง Windows และ CI ตามขอบเขตของ PM.

เครื่องมือ OpenAI ยืนยัน benefit ที่ผูกไว้ USD 100 ต่อเดือน ถึง 26 ธ.ค. 2026 เวลา 22:45 ICT. หน้า Credit Grants เวลา 12:54 ICT แสดงเครดิตโปรโมชั่นคงเหลือ USD 89.78. การตรวจข้อกำหนดด้วย ARSA API ใช้ GPT-6 Luna ผ่าน Responses API ขององค์กรที่ได้รับเครดิต 1 คำขอ ใช้ input 127 และ output 209 tokens มูลค่าประมาณ USD 0.0001172 จากเครดิตโปรโมชั่น. หลักฐาน G6 สำหรับการ promote จะต้องอ่านจาก provider อีกครั้งภายในหน้าต่าง release.

เวลา 12:54 ICT GitHub Free แสดง Actions Linux 430 นาที ยอด gross USD 2.58 จาก USD 12 ที่รวมไว้ เรียกเก็บ USD 0. Vercel Hobby ใช้ Active CPU 9 นาที 41 วินาที และประมาณ 3,300 invocations. Supabase Free ใช้ฐานข้อมูล 0.066/0.5 GB, egress 0.015/5 GB และ Auth 13/50,000 MAU.

## 10 ธันวาคม 2026

ผลอ่าน dashboards เวลา 21:27–21:30 ICT หลัง stage ทั้งสอง Vercel deployments ของ candidate `4e5e98ec4aa4eff3cc7ebfd07af629380563cee9` ค่าใช้จ่ายเพิ่มที่ตรวจพบรวม **USD 0** หลักฐาน G6 นี้ใช้ได้ถึง **23:00 ICT** วันที่ 10 ธันวาคม 2026. [Hosted CI run](https://github.com/sornar/pm-workspace/actions/runs/48483862108) · [Release status](RELEASE_STATUS.md)

| Provider | ผลอ่านตามรอบ | Headroom และผลต่อ release |
| --- | --- | --- |
| GitHub Free | รอบ 1–31 ธ.ค. Actions gross USD 1.72 และส่วนลด USD 1.72 จาก included compute allowance USD 12 ใช้ Linux 287 นาที Dashboard สรุป storage usage 0 GB จาก 0.5 GB และ usage สะสม 3.37 GB-hours เรียกเก็บ compute/storage รวม USD 0 | Gross เทียบ included compute allowance อยู่ที่ 14.3% ตามค่าที่ dashboard แสดง. [GitHub Actions usage](https://github.com/settings/billing/usage?group=2&period=3&query=product%3Aactions) · [Included usage](https://docs.github.com/en/billing/reference/product-usage-included) |
| Vercel Hobby | รอบเลื่อน 30 วัน Active CPU 575 วินาทีจาก 4 ชั่วโมง, provisioned memory 0.32 จาก 360 GB-hours, invocations ประมาณ 3,200 จาก 1,000,000 และ Fast Data Transfer 167.35 MB จาก 100 GB Build CPU 116 นาที | Active CPU 4.0% ตัวชี้วัดอื่นที่มี quota ต่ำกว่า 1% ผู้ใช้ยืนยัน personal/non-commercial และทั้งสอง staged deployments ใช้ verified prebuilt archives. [Vercel Usage](https://vercel.com/sornar-s-projects/~/usage) · [Hobby limits](https://vercel.com/docs/plans/hobby) |
| Supabase Free | รอบ 21 พ.ย.–21 ธ.ค. quota dashboard แสดง database 0.066 จาก 0.5 GB, uncached egress 0.014 จาก 5 GB และ Auth 13 จาก 50,000 MAU | Database 13.2%, egress 0.28% และ Auth 0.026% ณ เวลาอ่าน quota Dashboard ระบุว่ามาตรวัดอาจล่าช้าได้ถึงหนึ่งชั่วโมง. [Supabase Usage](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) |
| ARSA API | Candidate requests 0, USD 0 จาก ARSA API | ยอดเครดิตที่ใช้ได้จริงและ model eligibility สำหรับ candidate ยังรอยืนยัน งานรอบนี้ใช้ Codex และเครื่องมือ deterministic |

ตัวชี้วัดที่มี quota และตรวจได้อยู่ในระดับ GREEN ณ เวลาอ่าน Official live verifier รับ snapshot นี้สำหรับ cutover ของ 2.1.0 รอบ `c9da2510` ตัวเลขในตารางผูกกับช่วงที่ dashboards รายงานก่อน cutover หลักฐานอยู่ใน `.data/smartkpi-cicd-20261209/candidate-resource-observation-4e5e98e-continuation-c9da2510.json` ส่วน snapshot รอบเดิม 13:37 ICT เก็บใน `candidate-resource-observation-4e5e98e-post-ci-20261210.json`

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
