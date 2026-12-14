# SmartKPI Backlog

## 14 ธันวาคม 2026 · 2.7.2

- P3 · กำลังตรวจ [เวลาเปิดสำนักงาน 3D](docs/releases/2.7.2.md) เทียบกับ 2.7.1 บน SwiftShader ตรวจการเข้าถึงรายการ 2D และการคืนภาพหลังสูญเสีย WebGL รอผลบนโทรศัพท์จริงแยกจากจอจำลอง
- P3 · งานถัดไปคือแยกสาเหตุความแปรปรวนของ Weekly Project Review ภาษาไทยที่ 320 px
- P4 · ตรวจงบ Actions ก่อนเริ่ม CI และเฝ้าระยะเก็บรุ่นสำรองเดิม

## 13 ธันวาคม 2026 · หลังเผยแพร่ 2.7.1

ปิด P1 การเปิดงานหลังเปลี่ยนตัวกรองและการตรวจคู่สำรองแล้ว ดู [ผลการทดสอบ](docs/releases/2.7.1.md) และ [ผลบน main](RELEASE_STATUS.md)

- P3 · ลดเวลาแสดงภาพแรกบน SwiftShader 1440 px จาก 2.23 วินาที ตรวจผลบนโทรศัพท์จริง และรักษาความเร็วของรายการ 2D เมื่อไม่มี WebGL
- P3 · ตรวจสาเหตุที่ p95 ของ Weekly Project Review ภาษาไทยบนจอ 320 px แปรปรวนระหว่างการทดสอบสลับรุ่นและการทดสอบแยก
- P4 · ติดตามโควตา Actions และเก็บงบกู้คืนก่อนเปิดการตรวจรอบถัดไป ตรวจว่ารุ่นสำรองยังใช้ได้ก่อนครบระยะเก็บรักษา

รายการด้านล่างเป็นประวัติก่อนปิด P1

## 13 ธันวาคม 2026 · หลังเผยแพร่ 2.7.0

- P1 · ปล่อยการแก้ไขหลังเปลี่ยนตัวกรองใน 3D เมื่อมีสิทธิ์และโควตาเพียงพอ [e30f65b ผ่าน CI ในสาขาแก้ไข](https://github.com/sornar/pm-workspace/actions/runs/49072532904) ที่เกณฑ์เดิม 15 วินาทีทั้งภาษาไทยและอังกฤษ ตรวจการคง canvas และการซ่อนงานเก่าซ้ำกับ SHA ที่จะใช้ปล่อยจริง ตรวจผลบน main และโดเมนจริงก่อนปิดปัญหา
- P1 · ตรวจโควตา GitHub Free และความพร้อมของรุ่นสำรองก่อนปล่อยการแก้ไข ต้องมีหลักฐานและสิทธิ์สำหรับคู่ที่จะใช้จริง
- P3 · ทดสอบเปิดฉากบนมือถือจริงและเครื่องที่ใช้ software rendering เทียบเวลาเฟรมแรกกับ 2.10 วินาทีบน SwiftShader และรักษาทางเลือก 2D เมื่อไม่มี WebGL
- P3 · วัดเวลาการเปิด Weekly Project Review ซ้ำที่ 320 px ภาษาไทย โดยคงการทดสอบแยกขนาดหน้าจอและการตรวจสิทธิ์

### งานในแผนเดิมของ 2.7.0

- P2 · [2.7.0 Immersive workspace](docs/releases/2.7.0.md) วัดผล desktop/mobile TH/EN ตรวจการเดินและเปิดงาน การเปลี่ยนระดับกราฟิก การกู้คืนเมื่อ WebGL ขัดข้อง และการแสดงข้อมูลเฉพาะที่มีสิทธิ์
- P1 · เมื่อควบคุมโควตาได้ ให้ตรวจสอบชุดหลักฐานผู้ให้บริการกับ smoke แบบอ่านอย่างเดียวสำหรับ release ต่อไป รักษา pipeline และการตรวจเดิม

อัปเดต 11 ธันวาคม 2026 หลังตรวจ [2.2.0 บน Production](docs/releases/2.2.0.md) ค่า effort เป็นประมาณการสำหรับจัดลำดับ. [Release status](RELEASE_STATUS.md)

| ลำดับ | งาน | Business value และผลกระทบ | Effort / confidence / risk | Dependency และ acceptance | ทรัพยากร / รุ่นเป้าหมาย |
| --- | --- | --- | --- | --- | --- |
| Done | ปิดหลักฐาน acceptance และ security | ยืนยันว่า Admin และ Member ทำงานได้ในขอบเขตทีมก่อนปล่อย release | M / สูง / สูง | Hosted preflight v5 ตรวจ signed G1/G3 evidence ของ `4e5e98e` ผ่านตามขอบเขต observed R3 | ใช้ Preview project เดิมและ Supabase Free / 2.1.0 |
| Done | ทำ cutover และตรวจ 2.1.0 บน Production | ควบคุมลำดับระหว่าง legacy fence, canonical routing และการเปิด writer รุ่นใหม่ | M / สูง / สูง | อ่านยืนยัน Primary `open/1` และ writer 3 รายการ, official live verifier ให้ `releaseReady=true` และคืน auto-assignment แล้ว | ใช้ provider เดิมและ exact artifacts / 2.1.0 |
| Done | คิวงานจาก Weekly Project Review | ลดขั้นตอนการเปิด Task list และตั้ง filter ซ้ำระหว่างประชุม | S / สูง / ต่ำ | เปิด Blocked, Overdue และ In review ด้วย project/team เดิม ผล Hosted และ Windows browser ผ่านและ 2.1.0 verified บน Production | เส้นทาง Task เดิม / 2.1.0 |
| Done · 2.2.0 | กรองคิวของ Weekly Project Review ตามผู้รับผิดชอบ | ให้ PM ตรวจงานที่ติดปัญหา เกินกำหนด หรือรอการตรวจของผู้รับผิดชอบแต่ละคนได้จากรายงาน | M / กลาง / กลาง | ใช้ตัวกรอง owner ของ Task list เดิม ยอดในรายงานตรงกับคิวใน fixture ตาม project/team/owner ที่มีสิทธิ์ ตรวจล้างตัวกรองโดยคง project/team/FTE week และตรวจขอบเขต Team A/Team B, TH/EN และ keyboard บน 320 px | ใช้ read path และ provider tier เดิม / 2.2.0 |
| P1 | ตรวจและอัปเดต minimatch ในเครื่องมือ lint | ลดความเสี่ยงจาก advisory ระดับ Moderate ใน ESLint และ TypeScript ESLint | S / สูง / ต่ำ | ตรวจ dependency ranges อัปเดตเวอร์ชันที่แก้แล้ว และตรวจ lint baseline กับ npm audit ซ้ำ | ใช้ CI เดิม / patch ถัดไป |
| P1 | เก็บหลักฐาน provider และ smoke อัตโนมัติ | ลดเวลารวบรวมหลักฐาน G5/G6 และลดความคลาดเคลื่อนระหว่าง release | M / กลาง / กลาง | มีช่องทาง read-only ที่ตรวจแผน โควตา alias และ health ได้ จัดเก็บหลักฐานที่ผูกกับ SHA และ deployment โดยคงสิทธิ์ระดับต่ำสุด | ใช้ API/runner เดิม / release ถัดไป |
| 2.3.0 Candidate | เปิดคิวงานที่ยังไม่มีกำหนดส่งจาก Weekly Project Review | ให้ PM เห็นงานที่ยังจัดลำดับเวลาส่งไม่ได้ ปัจจุบันรายงานคำนวณจำนวนงานเปิดที่ไม่มี due date แล้ว | S–M / กลาง / ต่ำ | เพิ่มตัวกรองวันที่ว่างใน Task list ให้ยอดตรงกับจำนวนงานเปิดที่ไม่มีกำหนดส่ง คง project/team/owner และสิทธิ์เดิม ทดสอบ TH/EN และมือถือ | ใช้ Task read path และแผนเดิม / รุ่นถัดจาก 2.2.0 |
| P2 · ฟีเจอร์ถัดไป | เพิ่มยอดงานเปิดที่ยังไม่มีกำหนดส่งใน Weekly Project Review CSV | ให้ PM เปรียบเทียบคิวที่ต้องระบุกำหนดส่งจากรายงานที่ส่งต่อได้ | S / กลาง / ต่ำ | เพิ่มคอลัมน์จากยอดสรุปที่รายงานคำนวณอยู่แล้ว ยืนยันทั้ง TH/EN ว่ายอดขึ้นกับ project/team/owner และทำ regression สำหรับผู้อ่าน CSV เดิม | ใช้ export ในเครื่องและข้อมูลที่อ่านอยู่แล้ว / หลัง 2.3.0 |
| P2 | วัดเวลาเปิด Weekly Project Review และ Task queue | ระบุจุดที่ PM รอนานก่อนเลือกงาน performance | S / กลาง / ต่ำ | วัด response time บนข้อมูลสังเคราะห์ representative และกำหนดเป้าหมายจาก baseline ที่วัดได้ | Local fixture / release ถัดไป |
