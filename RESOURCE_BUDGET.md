# SmartKPI Resource Budget

## 19 ธันวาคม 2026 · 2.9.1 · TESTING

หลังตรวจ main เวลา 21:17 น. แคช 75 รายการใช้ 9,547,806,907 จาก 10,000,000,000 ไบต์ (95.48%, CRITICAL) เหลือ 452,193,093 ไบต์ ส่วน artifact 125 รายการรวม 100,732,317 ไบต์ แยกจากแคช

ประมาณการเผื่อ npm 5 ชุดสำหรับ Primary, Fallback, PR, main และการกู้คืน ชุดละ 146,390,321 ไบต์ รวม CodeQL อีก 2 ชุด ชุดละ 151,476,862 ไบต์ และส่วนเผื่อ 5% ต้องมีที่ว่าง 1,086,650,596 ไบต์ หากขนาดงานเท่าเดิม แคชต้องลดลงอย่างน้อย 634,457,503 ไบต์ก่อนส่งรอบนี้ ตรวจยอดจริงและงานที่เหลือใหม่ตาม [แนวทาง CI](docs/quota-aware-ci.md)

เมื่อได้รับอนุมัติเฉพาะครั้งนี้ จึงลบแคชดาวน์โหลด npm 8 รายการที่ใช้ได้เฉพาะกับ PR ที่รวมแล้ว ตรวจเวลา 21:45 น. ยอดรวมและรายการคงเหลือ 67 รายการตรงกันที่ 8,388,552,567 ไบต์ (83.89%, AMBER) รวมงานที่วางแผนและส่วนสำรองแล้วคาดว่าจะใช้ 9,475,203,163 ไบต์ (94.75%, RED) เหลืออีก 524,796,837 ไบต์ จึงจำกัดงานบน GitHub ไว้เฉพาะการตรวจที่จำเป็น และตรวจพื้นที่ใหม่ก่อนส่งแต่ละรอบ

GitHub Free ใช้ ubuntu-latest แบบมาตรฐานในคลังสาธารณะ ยอดเรียกเก็บ Actions หลังส่วนลดเป็น 0 ดอลลาร์สหรัฐ ไม่มีการเรียก ARSA API หรือซื้อทรัพยากรเพิ่ม

## 19 ธันวาคม 2026 · 2.9.0 · PRODUCTION_VERIFIED

ใช้ GitHub Free แบบสาธารณะและ runner มาตรฐาน ubuntu-latest ตรวจแพ็กเกจหลักและสำรองแล้ว ใช้หลักฐานเดิมในรอบปล่อยจริง ไม่เรียก CI ซ้ำ พื้นที่ artifact ที่ยังไม่หมดอายุ 100,731,149 ไบต์ และแคช 9,139,888,867 จาก 10,000,000,000 ไบต์ อยู่ระดับ RED ต้องตรวจงบแคชและจำนวนงานพร้อมกันก่อนส่งงานถัดไป

ใช้ Vercel Hobby กับ Supabase Free ภายใต้งบเดิม จำกัดไฟล์แนบ 5 MiB ต่อไฟล์ จัดสรรพื้นที่ 100 MiB สำหรับ Production และ 20 MiB สำหรับ Preview ไม่มีการเรียก ARSA API ค่าใช้จ่ายเพิ่ม USD 0

## 17 ธันวาคม 2026 · 2.8.2 · หลังเผยแพร่

ใช้ GitHub Free แบบสาธารณะบน ubuntu-latest ตาม [นโยบายคลังสาธารณะ](docs/quota-aware-ci.md) ใช้ผล [Verify รุ่นหลัก](https://github.com/sornar/pm-workspace/actions/runs/49848575593) และ [รุ่นสำรอง](https://github.com/sornar/pm-workspace/actions/runs/49835910538) ที่ตรงกับแต่ละ SHA ซ้ำได้ หลังตรวจพื้นที่เก็บหลักฐาน แคช และคิวแล้ว จึงสำรองพื้นที่สำหรับ Verify ของเอกสาร, PR และ main แยกจากแพ็กเกจที่เผยแพร่

Vercel Hobby และ Supabase Free อยู่ในขอบเขตที่ตรวจแล้ว ไม่มีการเรียก ARSA API สำหรับรุ่นนี้ ค่าใช้จ่ายเพิ่ม 0 ดอลลาร์สหรัฐ

## 16 ธันวาคม 2026 · 2.8.1 · หลังเผยแพร่

คลังสาธารณะบน GitHub Free ใช้ ubuntu-latest ตาม [แนวทางตรวจทรัพยากร](docs/quota-aware-ci.md) ใช้ผลตรวจเดิมของรุ่นหลักและรุ่นสำรองที่ตรงกับ SHA ทั้งคู่ การอัปเดต main เรียก Verify และ CodeQL โดยอัตโนมัติ

ก่อนอัปเดต main ประเมินพื้นที่รวมสำรอง 419,178,696 จาก 500,000,000 ไบต์ หลังจบ CI มี artifact ที่ยังใช้ได้ 119 รายการ รวม 149,110,231 ไบต์ แคชใช้ 7,929,009,506 จาก 10,000,000,000 ไบต์ หลังเผื่อเพิ่ม 1,500,000,000 ไบต์ เหลือ 570,990,494 ไบต์ ตรวจยอดจริงและพื้นที่สำรองอีกครั้งก่อนงานถัดไป

คงวงเงินส่วนเกินที่ศูนย์ ใช้ Vercel Hobby และ Supabase Free ไม่มีการเรียก ARSA API หรือค่าใช้จ่ายเพิ่มที่ตรวจพบ หลังเฝ้าดู Production ตรวจพื้นที่ในเครื่องเสร็จแล้ว เก็บแคชที่ใช้งาน หลักฐานที่ลงนามและรุ่นสำรองไว้

## 15 ธันวาคม 2026 · 2.8.0 · หลังเผยแพร่

ใช้ GitHub Free ในคลังสาธารณะบน ubuntu-latest ตาม [แนวทางตรวจทรัพยากร](docs/quota-aware-ci.md) รักษาวงเงินส่วนเกินที่ศูนย์ ก่อนรวมเข้า main คาดพื้นที่ artifact รวมสำรอง 386,037,272 จาก 500,000,000 ไบต์ ส่วน cache อยู่ระดับ AMBER ที่ 7,378,567,771 จาก 10,000,000,000 ไบต์ รวมพื้นที่เผื่อแล้วเหลือ 1,121,432,229 ไบต์

Vercel Hobby และ Supabase Free อยู่ในขอบเขตที่ตรวจสำหรับรุ่นนี้ ไม่มีการเรียก ARSA API และไม่พบค่าใช้จ่ายเพิ่ม ตรวจปริมาณใช้งานใหม่ก่อนเริ่มงานครั้งต่อไป ยอดของผู้ให้บริการอาจอัปเดตล่าช้า

งานบำรุงรักษาใช้เครื่องมือในเครื่อง ตรวจพื้นที่ก่อนเริ่มงานหนักและหลังเผยแพร่ เก็บหลักฐาน แพ็กเกจสำรอง และไฟล์ต้นฉบับตามข้อกำหนด

## 15 ธันวาคม 2026 · หลังเผยแพร่ 2.7.2

ตรวจเวลา 11:01 น. ตามเวลาไทย ไม่มีงานรอหรือกำลังรัน มี 125 artifacts รวม 247,901,423 ไบต์ เผื่อกู้คืน 100 MB ยังอยู่ในกรอบเฝ้าระวัง 500 MB มี 53 caches รวม 7,231,301,038 ไบต์ ระดับ AMBER เผื่ออีก 1.5 GB ยังต่ำกว่า 10 GB ตรวจยอดสะสม พื้นที่ใช้ร่วมกัน งานค้าง และค่าใช้จ่ายจริงก่อนเริ่มงานใหม่ทุกครั้ง

บน ubuntu-latest งานตรวจและสร้างแพ็กเกจใช้เวลา 667 และ 127 วินาทีสำหรับรุ่นหลัก ส่วนรุ่นสำรองใช้ 947 และ 106 วินาที หลังเผยแพร่ main ใช้เวลา 693 วินาที และ CodeQL ใช้เวลา 87 วินาที แต่ละ workflow ทำครั้งเดียว

ตรวจ G6 เมื่อ 10:15 น. ตามเวลาไทย Vercel Hobby ใช้ CPU 711 จาก 14,400 วินาที Supabase Free ใช้ฐานข้อมูล 0.066 จาก 0.5 GB และส่งข้อมูลออก 0.027 จาก 5 GB ค่าใช้จ่ายเพิ่มที่ตรวจพบ USD 0 ไม่มีการเรียก ARSA ในรอบนี้ ยอดที่ผู้ให้บริการแสดงอาจล่าช้า พื้นที่ดิสก์ในเครื่องระดับ CRITICAL และ RED ให้เลื่อนงานหนักที่รอได้และเก็บหลักฐานกับชุดกู้คืนจนครบกำหนด

## 15 ธันวาคม 2026 · GitHub Free Public ก่อนส่งงาน

ใช้ [standard GitHub-hosted ubuntu-latest สำหรับ Public](https://docs.github.com/en/billing/concepts/product-billing/github-actions) โดยไม่นำจำนวนนาทีที่ใช้ตอน Private มาหยุด CI ตรวจสิทธิ์ Free และยอดเรียกเก็บ Actions $0 แล้วเมื่อ 08:00 น. ตามเวลาไทย คงข้อจำกัดค่าใช้จ่ายเพิ่ม $0 ห้ามใช้ runner แบบเสียเงินหรือเพิ่ม self-hosted runner

ก่อนส่งงานตรวจคิวทั้งห้าสถานะว่างเวลา 08:10 น. พื้นที่ artifact 231,275,455 ไบต์ เผื่อแพ็กเกจ หลักฐาน และการกู้คืน 52 MB บวกพื้นที่สำรองร่วม 100 MB รวม 383,275,455 ไบต์ เทียบเพดานเฝ้าระวัง 500 MB ยอด cache 6,949,425,359 ไบต์ บวกเผื่อ 1.5 GB ยังอยู่ภายใน 10 GB ตรวจปริมาณรายชั่วโมงที่สะสมและค่าใช้จ่ายจริงควบคู่กันทุกครั้ง กำหนดสองงานพร้อมกันสำหรับคู่รุ่นนี้ ใช้เวลาดำเนินการรวม 165 นาทีและสำรอง 35 นาทีเพื่อวางแผนเวลาเท่านั้น

คง Vercel Hobby, Supabase Free และ ARSA เฉพาะเครดิตที่พิสูจน์สิทธิ์แล้ว ตรวจทรัพยากรใหม่ก่อน deploy และใช้ [แผน CI](docs/quota-aware-ci.md) ที่แยกพื้นที่เก็บข้อมูล การรอคิว และการตรวจความปลอดภัยออกจากเวลาประมวลผล เอกสารก่อนเปลี่ยนเป็น Public เป็นบันทึกย้อนหลัง

## 14 ธันวาคม 2026 · ประวัติก่อนเปลี่ยนเป็น Public · 2.7.2 · CRITICAL

GitHub Free ใช้ไปประมาณ 95.65% ของ [วงเงินประมวลผลที่รวมในแผน](https://docs.github.com/en/billing/concepts/product-billing/github-actions) ในรอบเดือนธันวาคม เหลือประมาณ 87 นาทีสำหรับ Linux หลังกัน 35 นาทีเพื่อกู้คืน เหลือ 52 นาที ต่ำกว่าเพดาน 65 นาทีสำหรับตรวจและสร้างชุดไฟล์หนึ่งรุ่น จึงทดสอบในเครื่องก่อน ตรวจยอดอีกครั้งเมื่อโควตาเปลี่ยนหรือเริ่มรอบใหม่ พร้อมเผื่องบสำหรับรุ่นสำรองและ main

Vercel Hobby และ Supabase Free ยังอยู่ในโควตาที่ตรวจ ไม่มีการเรียก ARSA API และไม่พบค่าใช้จ่ายเพิ่ม รายละเอียดบัญชีอยู่ในบันทึกภายในเครื่อง

## 2.7.1 · แผนตรวจกรณี P1

โควตาคงเหลือวันที่ 13 ธ.ค. 2026 เวลา 13:04 น. ICT คือ 145 นาที เลี่ยงการเปิดสองงานพร้อมกัน อ่านทั้งยอดบัญชีและงานที่ยังไม่นับในยอดก่อนตัดสินใจแต่ละครั้ง งานสร้างชุดไฟล์แต่ละครั้งใช้ได้สูงสุด 65 นาที งานตรวจ main ใช้ได้สูงสุด 35 นาที ต้องกันงบให้กู้คืน คงเกณฑ์ทดสอบเดิม และหยุดก่อนเริ่มงานถ้างบไม่พอ การกู้คืนระบบใช้รุ่นสำรองที่ตรวจและจัดเตรียมไว้ใน Stage ภายใต้สิทธิ์เฉพาะคู่ ไม่พึ่งการสร้างแพ็กเกจขณะเกิดเหตุ

## 13 ธันวาคม 2026 · หลังตรวจสาขาแก้ไข P1

เวลา 13:04 น. ICT GitHub Free ใช้ 1,855/2,000 นาที (92.75% RED) รวม USD 11.13 ก่อนหักสิทธิ์ พื้นที่ 15.45 GB-hours ยอดเรียกเก็บที่เห็น USD 0 เหลือ 145 นาทีก่อนยอดล่าช้า แผนเดิมใช้เวลาสูงสุด 65 นาทีต่อชุดไฟล์สำหรับสองรุ่นและ 35 นาทีบน main รวม 165 นาที บวกสำรอง 65 นาที จึงเก็บเอกสารไว้ในเครื่องและชะลอการสร้างชุดไฟล์รอบใหม่ ประเมินอีกครั้งเมื่อมีโควตาพอ รอบปัจจุบันสิ้นสุด 31 ธ.ค. 2026

Vercel Hobby ใช้ CPU 692 วินาที ส่งข้อมูล 218.94 MB ส่วน Supabase Free ใช้ฐานข้อมูล 0.065 GB, egress 0.025 GB และ 13 MAU ไม่เปิดบริการเพิ่มเติม ARSA API 0 คำขอ ค่าใช้จ่ายเพิ่มที่ตรวจพบ USD 0

## 13 ธันวาคม 2026 · 2.7.0 · หลังตรวจ Production และ main สองครั้ง

เวลา 12:27:43 น. ICT ค่าใช้จ่ายเพิ่มที่ตรวจพบ USD 0 ยอดผู้ให้บริการอาจรายงานล่าช้า

| บริการ | ค่าที่อ่านได้ | การจัดการ |
| --- | --- | --- |
| GitHub Free | 1,831/2,000 นาที (91.55% RED) พื้นที่ 15.09 GB-hours | กันสำรอง 65 นาที ชะลอ CI เอกสาร ตรวจยอดอีกครั้งก่อนใช้โควตารอบต่อไป |
| Vercel Hobby | CPU 691/14,400 วินาที ส่งข้อมูล 218.94 MB จาก 100 GB | ใช้แพ็กเกจเดิมที่สร้างใน Actions และแสดงภาพบนอุปกรณ์ |
| Supabase Free | ฐานข้อมูล 0.065/0.5 GB, egress 0.025/5 GB, 13 MAU | ไม่เพิ่มบริการหรือเปลี่ยนแผน |
| ARSA | 0 คำขอและ 0 โทเคน | ไม่ใช้เครดิต ไม่มีการเรียกโมเดลช่วงใช้งาน |

## ประมาณการก่อน CI ของ 2.7.0

เวลาไทย [GitHub Free](https://github.com/settings/billing/usage) 08:23 น. ใช้ Actions 1,756/2,000 นาที (87.8% RED) รอบธันวาคม ยอดก่อนหักสิทธิ์ USD 10.54 จาก USD 12 และ storage 13.68 GB-hours ยอดเรียกเก็บ USD 0 เหลือ 244 นาทีก่อนยอดรายงานล่าช้า

รวมเอกสารใน candidate เลื่อน CI เอกสารแยกที่ไม่จำเป็น ตรวจ primary และ fallback อย่างละไม่เกิน 65 นาที รวม main อีก 35 นาที เป็น 165 นาที กันอีก 65 นาทีเผื่อกู้คืน คงเหลือ 14 นาทีก่อนยอดอื่น ต้องตรวจ headroom ทั้ง compute และพื้นที่เก็บ artifact ใหม่ก่อนใช้บริการ ห้ามตัดการตรวจหรือเปิด overage

ค่าจากการปิดงานรุ่นก่อนที่ 07:45 น. เป็นข้อมูลวางแผน [Vercel Hobby](https://vercel.com/sornar-s-projects/~/usage) ใช้ CPU 681/14,400 วินาที transfer 213.06 MB ในรอบ 30 วัน [Supabase Free](https://supabase.com/dashboard/org/rgflxjgzqoeiyawcmjex/usage) ฐานข้อมูล 0.066/0.5 GB, egress 0.023/5 GB และ 13 MAU รอบสิ้นสุด 21 ธ.ค. ต้องอ่านใหม่สำหรับหลักฐาน G6 ของรุ่นนี้

ARSA API ยอดเครดิต 07:59 น. USD 89.78 หมดอายุ 26 ธ.ค. 2026 กันสำรอง USD 3 ยังไม่มีการใช้ในรุ่นนี้ 0 คำขอ 0 tokens USD 0 ใช้การทดสอบในเครื่อง ข้อมูลสังเคราะห์ และโมเดล MIT เดิม ไม่มีบริการแบบเสียเงินเพิ่ม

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
