# SmartKPI Backlog

อัปเดต 10 ธันวาคม 2026 ค่า effort เป็นประมาณการสำหรับจัดลำดับ รอบปัจจุบันทำเฉพาะงานในเครื่องตามขอบเขตของผู้ใช้. [Release status](RELEASE_STATUS.md)

| ลำดับ | งาน | Business value และผลกระทบ | Effort / confidence / risk | Dependency และ acceptance | ทรัพยากร / รุ่นเป้าหมาย |
| --- | --- | --- | --- | --- | --- |
| P0 | Protected Preview role acceptance | ยืนยันว่า Admin และ Member ทำงานได้ในขอบเขตทีมจริงก่อนปล่อย release | M / สูง / สูง | Runtime identity ผ่านสอง deployment และคืน fixtures แล้ว รอบหลังการอนุมัติต้องรัน 5 role workflows ของ exact pair ให้ครบและอ่านยืนยันการคืนสิทธิ์ | ใช้ Preview project เดิมและ Supabase Free / 2.1.0 |
| P0 | ยืนยันการกั้น writer และ rollback | ลดความเสี่ยงข้อมูลซ้ำหรือคำสั่งสูญหายระหว่าง cutover | M / สูง / สูง | Classic fallback ผ่านในเครื่อง รอซ้อม retained-writer, drain, quarantine และ fallback reopen บน e23 ให้จบ เมื่อมีอำนาจดำเนินการให้เก็บ actual Production compatibility และ staged binding เพื่อปิด G5 | อ่าน metadata และซ้อมด้วยข้อมูลสังเคราะห์ / 2.1.0 |
| P1 | คิวงานจาก Weekly Project Review | ลดขั้นตอนการเปิด Task list และตั้ง filter ซ้ำระหว่างประชุม | S / สูง / ต่ำ | Implemented ใน 2.1.0 candidate เปิด Blocked, Overdue และ In review ด้วย project/team เดิม ผล hosted และ Windows browser ผ่าน รอ release gates | เส้นทาง Task เดิม / 2.1.0 |
| P1 | เก็บหลักฐาน provider และ smoke อัตโนมัติ | ลดเวลารวบรวมหลักฐาน G5/G6 และลดความคลาดเคลื่อนระหว่าง release | M / กลาง / กลาง | มีช่องทาง read-only ที่ตรวจแผน โควตา alias และ health ได้ จัดเก็บหลักฐานที่ผูกกับ SHA และ deployment โดยคงสิทธิ์ระดับต่ำสุด | ใช้ API/runner เดิม / release ถัดไป |
| P2 | วัดเวลาเปิด Weekly Project Review และ Task queue | ระบุจุดที่ PM รอนานก่อนเลือกงาน performance | S / กลาง / ต่ำ | วัด response time บนข้อมูลสังเคราะห์ representative และกำหนดเป้าหมายจาก baseline ที่วัดได้ | Local fixture / release ถัดไป |
