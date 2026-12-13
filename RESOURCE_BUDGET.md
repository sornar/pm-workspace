# SmartKPI Resource Budget

## 13 ธันวาคม 2026 · G6 ของ SmartKPI 2.6.2

ผลตรวจหลัง Stage เวลา 06:46 น. ก่อน Promote [57dfb8d](docs/releases/2.6.2.md) ยอดนี้ยังไม่รวมการตรวจ main และ PR เอกสาร

| บริการ | ยอดที่รายงาน | งบสำหรับงานที่เหลือ |
| --- | --- | --- |
| GitHub Free | Linux 1,695/2,000 นาที ใช้สิทธิ์ $10.17 จาก $12 และ storage 13.35 GB-hr ยอดเรียกเก็บ $0 | AMBER 84.75% เหลือ 305 นาที กัน 105 นาทีสำหรับ CI หลังปล่อยรุ่น อีก 200 นาทีเผื่อการกู้คืนและยอดล่าช้า |
| Vercel Hobby | CPU 674/14,400 วินาที หน่วยความจำ 0.46 GB-hr ประมาณ 4.1K invocations และ transfer 210.62 MB | เหลือ CPU 13,726 วินาที คง Fallback ไว้ |
| Supabase Free | ฐานข้อมูล 0.066/0.5 GB, egress 0.022/5 GB, MAU 13/50,000 | เหลือ 0.434 GB สำหรับฐานข้อมูลในรอบสิ้นสุด 21 ธ.ค. |
| ARSA API | ใช้เครื่องมือทดสอบโดยตรง 0 requests, 0 tokens, $0 | มีเครดิตทดลองถึง 26 ธ.ค. ตรวจยอดและเงื่อนไขก่อนเรียกใช้ เก็บยอดในบันทึกภายใน |

ค่าใช้จ่ายเพิ่มที่ตรวจพบ $0 ตรวจโควตาซ้ำเมื่อจบ CI หากถึง 85% ให้ลดงานที่ไม่จำเป็นและคงการตรวจบังคับทั้งหมดไว้

## 13 ธันวาคม 2026 · G6 ของ SmartKPI 2.6.1

ตรวจหลัง Stage เวลา 02:59 ICT ก่อน Promote [f142868](docs/releases/2.6.1.md) ยังไม่รวมการตรวจ main และเอกสารหลังปล่อยรุ่น ยอดที่ผู้ให้บริการรายงานอาจล่าช้า

| ผู้ให้บริการ | ยอดที่ตรวจ | งบคงเหลือหรือข้อจำกัด |
| --- | --- | --- |
| GitHub Free | Linux 1,569/2,000 นาที และ storage 12.09 GB-hr ยอดเรียกเก็บ $0 | AMBER 78.45% เหลือ 431 นาที กันไว้ 105 นาทีสำหรับ CI หลังปล่อยรุ่น |
| Vercel Hobby | CPU 663/14,400 วินาที, memory 0.44 GB-hr, เรียกใช้ประมาณ 4K ครั้ง, transfer 205.87 MB | เก็บ Fallback และทรัพยากรสำหรับ rollback |
| Supabase Free | DB 0.066/0.5 GB, egress 0.022/5 GB, MAU 13/50,000 | อยู่ในโควตาของรอบสิ้นสุด 21 ธ.ค. |
| ARSA API | ตรวจแนวทางด้วยข้อมูลจำลอง 1 ครั้ง รวม 158 tokens มูลค่าเครดิตประมาณ $0.000121 | ใช้เครดิตทดลองที่หมดอายุ 26 ธ.ค. ค่าใช้จ่ายเพิ่ม $0 |

ตรวจยอดและสิทธิ์เครดิตก่อนใช้ครั้งถัดไป กันส่วนเผื่อสำหรับยอดที่ยังไม่รายงาน ห้ามเปลี่ยนไปใช้แบบเสียเงิน

## 13 ธันวาคม 2026 · G6 ของ SmartKPI 2.6.0

ตรวจหลัง Stage เวลา 00:14 ICT ก่อน Promote สำหรับ [6d9ff0b](docs/releases/2.6.0.md) ยอดอาจล่าช้าและยังไม่รวม CI บน main กับเอกสาร

| ผู้ให้บริการ | ยอดที่ตรวจ | งบคงเหลือหรือข้อจำกัด |
| --- | --- | --- |
| GitHub Free | Linux 1,450/2,000 นาที และ storage 11.22 GB-hr ยอดเรียกเก็บ $0 | AMBER 72.5% เหลือ 550 นาที กันไว้ 105 นาทีสำหรับ CI หลังปล่อยรุ่น |
| Vercel Hobby | CPU 653 วินาที, memory 0.43 GB-hr, เรียกใช้ประมาณ 3.9K ครั้ง, transfer 201.12 MB | ใช้แผนเดิม เก็บ Fallback และงบสำหรับ rollback |
| Supabase Free | DB 0.066/0.5 GB, egress 0.021/5 GB, MAU 13/50,000 | อยู่ในโควตาของรอบสิ้นสุด 21 ธ.ค. |
| ARSA API | 0 คำขอ ใช้เครดิต $0 | มีเครดิตทดลองถึง 26 ธ.ค. ห้ามใช้ paid fallback |

ไม่พบค่าใช้จ่ายเพิ่ม ตรวจยอดสดอีกครั้งก่อนใช้ทรัพยากรในรอบถัดไป

## 12 ธันวาคม 2026 · G6 ของ SmartKPI 2.5.0

ตรวจหลัง Stage เวลา 20:35 ICT ก่อน Promote สำหรับ [8980a55](docs/releases/2.5.0.md) ตัวเลขรวมของผู้ให้บริการอาจล่าช้าและยังไม่รวมงานที่เริ่มหลังการตรวจ

| ผู้ให้บริการ | ยอดที่ตรวจ | งบคงเหลือหรือข้อจำกัด |
| --- | --- | --- |
| GitHub Free · 1–31 ธ.ค. | Linux 1,299/2,000 นาที (64.95% GREEN), storage 10.43 GB-hr, เรียกเก็บ USD 0 | เหลือ 701 นาทีตามยอดแสดง หาก Verify ของ main และเอกสารใช้ครบ 3 jobs × 35 นาที ยอดจะเป็น 1,404 นาที (70.2% AMBER) ก่อนรวมงานอื่น |
| Vercel Hobby · 30 วัน | CPU 641/14,400 วินาที, memory 0.42/360 GB-hr, 3.9K/1M invocations, transfer 196.37 MB/100 GB | ตัวชี้วัดที่มีเพดานข้างต้นอยู่ใน GREEN ใช้พื้นที่ deployment 293.06 MB และ build CPU 148 นาที |
| Supabase Free · 21 พ.ย.–21 ธ.ค. | DB 0.066/0.5 GB, egress 0.021/5 GB, MAU 13/50,000 | GREEN ทั้งสามรายการ ไม่มี overage |
| ARSA API · เฉพาะรุ่นนี้ | 2 คำขอ รวม 655 โทเคน ประเมินใช้เครดิต USD 0.0005909 ตาม [ราคา GPT-5.4 nano](https://developers.openai.com/api/docs/models/gpt-5.4-nano) | เมื่อตรวจหลังใช้ ณ 19:31 ICT หน้า Billing แสดง USD 89.78 หมดอายุ 26 ธ.ค. 2026 หน้าเว็บแสดงถึงหน่วยเซนต์ |

ค่าใช้จ่ายเพิ่มที่ตรวจพบ USD 0 ใช้แผนเดิมและเครดิตที่มีอยู่ ตรวจยอดจริงอีกครั้งก่อนงาน hosted รอบถัดไป และงดรัน CI ซ้ำเมื่อใช้ผลเดิมของ SHA เดียวกันได้ตามเกณฑ์

## 12 ธันวาคม 2026 · G6 ของ SmartKPI 2.4.1

ตรวจหลัง Stage เวลา 17:54 ICT ก่อน Promote สำหรับ [82b4597](docs/releases/2.4.1.md) ยอดผู้ให้บริการอาจมีความล่าช้าและยังไม่รวม CI ที่เริ่มภายหลัง

| ผู้ให้บริการ | ยอดที่ตรวจ | งบคงเหลือหรือข้อจำกัด |
| --- | --- | --- |
| GitHub Free · 1–31 ธ.ค. | Linux 1,186/2,000 นาที, storage 9.69 GB-hr, billed USD 0 | เหลือ 814 นาทีตามยอดแสดง เผื่อเวลา Verify ของ main และเอกสารไม่เกิน 105 นาทีสำหรับ 3 jobs ก่อนงานอื่น |
| Vercel Hobby · 30 วัน | CPU 635/14,400 วินาที, memory 0.41/360 GB-hr, 3.8K/1M invocations, transfer 193.87 MB/100 GB, deployment storage 263.85 MB | ใช้แผนเดิม รักษา deployment สำรองและเผื่อพื้นที่ rollback |
| Supabase Free · 21 พ.ย.–21 ธ.ค. | DB 0.066/0.5 GB, egress 0.02/5 GB, MAU 13/50,000 | ไม่มี overage เก็บข้อมูลและ audit history เดิม |
| ARSA API | 0 requests, 0 tokens, USD 0 | ยังไม่ยืนยันยอดและวันหมดอายุเครดิต จึงไม่ได้เรียก API |

ค่าใช้จ่ายเพิ่มที่สังเกตได้ USD 0 ตรวจยอดใหม่ก่อนงาน hosted รอบถัดไป

## 12 ธันวาคม 2026 · G6 ของ SmartKPI 2.4.0

อ่านข้อมูลผู้ให้บริการเวลา 12:24 ICT และผูกหลักฐานกับ candidate `2a6f3c6` สำหรับรอบ `2a6f3c620c31` ยอดผู้ให้บริการอาจอัปเดตล่าช้า [รายละเอียด release](docs/releases/2.4.0.md)

| ผู้ให้บริการ | ยอดที่อ่านได้ | โควตาและค่าใช้จ่าย |
| --- | --- | --- |
| GitHub Free | Actions Linux 1,068 นาที และ storage 8.4 GB-hours | ใช้ 1,068/2,000 นาที ยอดเรียกเก็บ USD 0 |
| Vercel Hobby | Active CPU 619 วินาที, memory 0.39 GB-hours, deployment storage 153.27 MB, transfer 185.44 MB และประมาณ 3,700 invocations | CPU 14,400 วินาที, memory 360 GB-hours, deployment storage 10 GB, transfer 100 GB และ 1,000,000 invocations |
| Supabase Free | Database 0.066 GB, egress 0.02 GB และ 13 MAU | 0.5 GB, 5 GB และ 50,000 MAU ปิดการเรียกเก็บ overage |
| ARSA API | 0 requests ในรอบนี้ | USD 0 ยังไม่มีการยืนยันสิทธิ์เครดิตปัจจุบัน |

ค่าใช้จ่ายเพิ่มเติมที่ตรวจได้ USD 0 ใช้แพ็กเกจที่ผ่าน CI ของทั้งสองรุ่นในการ Stage และ Promote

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
