import type {WorkstreamDefinition} from './model.ts';
import type {TemplateFields,TemplateTask} from './planning-model.ts';
/** Suggested blueprints, never published or treated as business SOP without PM review. */
export function defaultTemplateFields(w:WorkstreamDefinition):TemplateFields {
 const known:Record<string,{stage:string;steps:[string,string,number][]}>={
 MASTER_DATA:{stage:'จัดเตรียมและตรวจรับข้อมูลหลัก',steps:[['ยืนยันความต้องการข้อมูลและแหล่งข้อมูล','Owner',4],['ทำความสะอาดข้อมูลและกำหนด mapping','Owner',8],['ตรวจความถูกต้องและทดสอบกับผู้ใช้ (UAT)','Reviewer',4],['ทบทวนก่อนเผยแพร่และส่งมอบ','Reviewer',4]]},
 ORDERING:{stage:'กำหนดและทดสอบกระบวนการรับคำสั่งซื้อ',steps:[['รวบรวมและยืนยันกติกาคำสั่งซื้อ','Owner',4],['ระบุ cutoff และแนวทางจัดการข้อยกเว้น','Owner',8],['ทดสอบสถานการณ์ปกติและข้อยกเว้น','Reviewer',4],['ทบทวนผลและส่งมอบแนวทางปฏิบัติ','Reviewer',4]]},
 ALLOCATION:{stage:'ออกแบบและตรวจสอบการจัดสรร',steps:[['ตรวจข้อมูลความต้องการและอุปทาน','Owner',4],['ร่างกติกาจัดสรรและสถานการณ์ทดสอบ','Owner',8],['ตรวจผลจัดสรรและข้อจำกัดที่เกี่ยวข้อง','Reviewer',4],['ทบทวนผลและส่งมอบ','Reviewer',4]]}
 };
 const blueprint=known[w.id]??{stage:`เตรียมและส่งมอบงาน ${w.name}`,steps:[['กำหนดขอบเขตและข้อมูลนำเข้า','Owner',4],['ดำเนินงานตามขอบเขตที่ยืนยัน','Owner',8],['ตรวจคุณภาพและส่งมอบ','Reviewer',4]] as [string,string,number][]};
 const tasks:TemplateTask[]=[{id:'phase',parentId:'',title:blueprint.stage,description:'ขั้นตอนและชั่วโมงเป็นข้อเสนอ ให้ปรับตามงานจริงก่อนอนุมัติ',role:'Owner',estimatedHours:blueprint.steps.reduce((n,s)=>n+s[2],0),offsetDays:0,durationDays:blueprint.steps.length,priority:'NORMAL',requiresReview:false,workstream:w.id},...blueprint.steps.map(([title,role,estimatedHours],i)=>({id:`step_${i+1}`,parentId:'phase',title,description:'ตรวจรายละเอียด ผู้รับผิดชอบ ระยะเวลา และชั่วโมงก่อนใช้งาน',role,estimatedHours,offsetDays:i,durationDays:1,priority:'NORMAL' as const,requiresReview:role==='Reviewer',workstream:w.id}))];
 return {title:`${w.name} — ข้อเสนอแม่แบบ`,description:`ข้อเสนอเริ่มต้นที่แก้ไขได้ ไม่ใช่ SOP ที่ได้รับอนุมัติ ต้องให้ PM ตรวจและอนุมัติก่อนใช้\n${w.description||'ยังไม่มีคำอธิบายกลุ่มงาน กรุณายืนยันขอบเขตและรายละเอียดก่อนอนุมัติ'}`,teamId:w.teamId,workstream:w.id,roles:['Owner','Reviewer'],tasks};
}
