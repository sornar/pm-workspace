# SmartKPI Backlog

อัปเดต 10 ธันวาคม 2026 หลังจบรอบ e23 R3. ค่า effort เป็นประมาณการสำหรับจัดลำดับ. [Release status](RELEASE_STATUS.md)

| ลำดับ | งาน | Business value และผลกระทบ | Effort / confidence / risk | Dependency และ acceptance | ทรัพยากร / รุ่นเป้าหมาย |
| --- | --- | --- | --- | --- | --- |
| P0 | ปิดหลักฐาน acceptance และ security | ยืนยันว่า Admin และ Member ทำงานได้ในขอบเขตทีมก่อนปล่อย release | M / สูง / สูง | Exact Preview R3 มีผล readiness, TLS bindings, ผล scoped workflows ทั้ง 5 lanes และการคืนสิทธิ์ครบ จัดทำ signed G1/G3 evidence ตามขอบเขตที่ตรวจจริงและให้ verifier ตรวจ candidate เดิม | ใช้ Preview project เดิมและ Supabase Free / 2.1.0 |
| P0 | ยืนยันการกั้น writer และเตรียม G5 | ลดความเสี่ยงข้อมูลซ้ำหรือคำสั่งสูญหายระหว่าง cutover | M / สูง / สูง | Hosted clean rollback และ passive retained continuity ผ่านตามขอบเขต ยังขาด Hosted retained-write denial. ผู้ใช้อนุมัติ Production auto-assignment ชั่วคราว, sole operator และ scoped DPAPI handoff แล้ว รอใช้สิทธิ์ตามเงื่อนไขและเก็บ Production compatibility, staged binding และ full preflight | ใช้ provider เดิมและ exact artifacts / 2.1.0 |
| P1 | คิวงานจาก Weekly Project Review | ลดขั้นตอนการเปิด Task list และตั้ง filter ซ้ำระหว่างประชุม | S / สูง / ต่ำ | Implemented ใน 2.1.0 candidate เปิด Blocked, Overdue และ In review ด้วย project/team เดิม ผล hosted และ Windows browser ผ่าน รอ release gates | เส้นทาง Task เดิม / 2.1.0 |
| P1 | เก็บหลักฐาน provider และ smoke อัตโนมัติ | ลดเวลารวบรวมหลักฐาน G5/G6 และลดความคลาดเคลื่อนระหว่าง release | M / กลาง / กลาง | มีช่องทาง read-only ที่ตรวจแผน โควตา alias และ health ได้ จัดเก็บหลักฐานที่ผูกกับ SHA และ deployment โดยคงสิทธิ์ระดับต่ำสุด | ใช้ API/runner เดิม / release ถัดไป |
| P2 | วัดเวลาเปิด Weekly Project Review และ Task queue | ระบุจุดที่ PM รอนานก่อนเลือกงาน performance | S / กลาง / ต่ำ | วัด response time บนข้อมูลสังเคราะห์ representative และกำหนดเป้าหมายจาก baseline ที่วัดได้ | Local fixture / release ถัดไป |
