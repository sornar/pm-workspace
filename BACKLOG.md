# SmartKPI Backlog

อัปเดต 9 ธันวาคม 2026 ค่า effort เป็นประมาณการสำหรับจัดลำดับ

| ลำดับ | งาน | Business value และผลกระทบ | Effort / confidence / risk | Dependency และ acceptance | ทรัพยากร / รุ่นเป้าหมาย |
| --- | --- | --- | --- | --- | --- |
| P0 | Protected Preview role acceptance | ยืนยันว่า Admin และ Member ทำงานได้ในขอบเขตทีมจริงก่อนปล่อย release | M / สูง / สูง | หน้าต่างทดสอบ e23 ที่ได้รับอนุญาต, fixtures สังเคราะห์, Google sign-in ที่รองรับ, business workflows ผ่านครบและปิด fixtures พร้อมอ่านกลับสิทธิ์ | ใช้ Preview project เดิมและ Supabase Free / release ปัจจุบัน |
| P0 | ยืนยันการกั้น writer และ rollback | ลดความเสี่ยงข้อมูลซ้ำหรือคำสั่งสูญหายระหว่าง cutover | M / สูง / สูง | ผูก serving, staged, rollback และ retained deployments กับ writer scope ที่ใช้งานจริง ยืนยัน drain, quarantine และทางกลับที่เข้ากันได้ | อ่าน metadata และซ้อมกับข้อมูลสังเคราะห์ / release ปัจจุบัน |
| P1 | คิวงานจาก Weekly Project Review | ลดขั้นตอนการเปิด Task list และตั้ง filter ซ้ำระหว่างประชุม | S / สูง / ต่ำ | เปิดทั้งสามคิวด้วย project/team เดิม ใช้ keyboard และ mobile ได้ ตรวจ zero-count, สิทธิ์ และการอ่านอย่างเดียว | เส้นทาง Task เดิม / release ปัจจุบัน |
| P1 | เก็บหลักฐาน provider และ smoke อัตโนมัติ | ลดเวลารวบรวมหลักฐาน G5/G6 และลดความคลาดเคลื่อนระหว่าง release | M / กลาง / กลาง | มีช่องทาง read-only ที่ตรวจแผน โควตา alias และ health ได้ จัดเก็บหลักฐานที่ผูกกับ SHA และ deployment โดยคงสิทธิ์ระดับต่ำสุด | ใช้ API/runner เดิม / release ถัดไป |
| P2 | วัดเวลาเปิด Weekly Project Review และ Task queue | ระบุจุดที่ PM รอนานก่อนเลือกงาน performance | S / กลาง / ต่ำ | วัด response time บนข้อมูลสังเคราะห์ representative และกำหนดเป้าหมายจาก baseline ที่วัดได้ | Local fixture / release ถัดไป |
