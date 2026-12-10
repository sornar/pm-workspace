# SmartKPI Backlog

อัปเดต 10 ธันวาคม 2026 หลัง SmartKPI 2.1.0 เป็น PRODUCTION_VERIFIED ค่า effort เป็นประมาณการสำหรับจัดลำดับ. [Release status](RELEASE_STATUS.md)

| ลำดับ | งาน | Business value และผลกระทบ | Effort / confidence / risk | Dependency และ acceptance | ทรัพยากร / รุ่นเป้าหมาย |
| --- | --- | --- | --- | --- | --- |
| Done | ปิดหลักฐาน acceptance และ security | ยืนยันว่า Admin และ Member ทำงานได้ในขอบเขตทีมก่อนปล่อย release | M / สูง / สูง | Hosted preflight v5 ตรวจ signed G1/G3 evidence ของ `4e5e98e` ผ่านตามขอบเขต observed R3 | ใช้ Preview project เดิมและ Supabase Free / 2.1.0 |
| Done | ทำ cutover และตรวจ 2.1.0 บน Production | ควบคุมลำดับระหว่าง legacy fence, canonical routing และการเปิด writer รุ่นใหม่ | M / สูง / สูง | อ่านยืนยัน Primary `open/1` และ writer 3 รายการ, official live verifier ให้ `releaseReady=true` และคืน auto-assignment แล้ว | ใช้ provider เดิมและ exact artifacts / 2.1.0 |
| Done | คิวงานจาก Weekly Project Review | ลดขั้นตอนการเปิด Task list และตั้ง filter ซ้ำระหว่างประชุม | S / สูง / ต่ำ | เปิด Blocked, Overdue และ In review ด้วย project/team เดิม ผล Hosted และ Windows browser ผ่านและ 2.1.0 verified บน Production | เส้นทาง Task เดิม / 2.1.0 |
| P1 | กรองคิวของ Weekly Project Review ตามผู้รับผิดชอบ | ให้ PM ตรวจงานที่ติดปัญหา เกินกำหนด หรือรอการตรวจของผู้รับผิดชอบแต่ละคนได้จากรายงาน | M / กลาง / กลาง | ใช้ตัวกรอง owner ของ Task list เดิม ยอดในรายงานตรงกับคิวใน fixture ตาม project/team/owner ที่มีสิทธิ์ ตรวจล้างตัวกรองโดยคง project/team/FTE week และตรวจขอบเขต Team A/Team B, TH/EN และ keyboard บน 320 px | ใช้ read path และ provider tier เดิม / รุ่นถัดไป |
| P1 | เก็บหลักฐาน provider และ smoke อัตโนมัติ | ลดเวลารวบรวมหลักฐาน G5/G6 และลดความคลาดเคลื่อนระหว่าง release | M / กลาง / กลาง | มีช่องทาง read-only ที่ตรวจแผน โควตา alias และ health ได้ จัดเก็บหลักฐานที่ผูกกับ SHA และ deployment โดยคงสิทธิ์ระดับต่ำสุด | ใช้ API/runner เดิม / release ถัดไป |
| P2 | วัดเวลาเปิด Weekly Project Review และ Task queue | ระบุจุดที่ PM รอนานก่อนเลือกงาน performance | S / กลาง / ต่ำ | วัด response time บนข้อมูลสังเคราะห์ representative และกำหนดเป้าหมายจาก baseline ที่วัดได้ | Local fixture / release ถัดไป |
