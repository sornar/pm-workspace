// Display-only vocabulary. Persisted values and command permissions are unchanged.
const labels:Record<string,readonly [string,string]>={
 OPEN:['เปิดอยู่','Open'],SUBMITTED:['ส่งแล้ว','Submitted'],OWNER_REVIEW:['รอเจ้าของงานตรวจ','Owner review'],RETURNED:['ส่งกลับแก้ไข','Returned'],READY_FOR_PM:['พร้อมให้ PM ตรวจ','Ready for PM'],CLOSED:['ปิดแล้ว','Closed'],REOPENED:['เปิดใหม่','Reopened'],
 REQUESTED:['รอพิจารณา','Requested'],APPROVED:['อนุมัติแล้ว','Approved'],REJECTED:['ปฏิเสธแล้ว','Rejected'],CANCELLED:['ยกเลิกแล้ว','Cancelled'],PENDING:['รอดำเนินการ','Pending'],OVERRIDDEN:['PM ยืนยันแทน','Overridden'],
 LEAVE:['ลา','Leave'],TRAINING:['อบรม','Training'],HOLIDAY:['วันหยุด','Holiday'],PART_TIME:['ทำงานบางเวลา','Part time'],OTHER:['อื่น ๆ','Other'],
 SYSTEM_OUTAGE:['ระบบขัดข้อง','System outage'],CONNECTIVITY:['ปัญหาการเชื่อมต่อ','Connectivity'],EMERGENCY:['เหตุฉุกเฉิน','Emergency'],ACCESS_INTERRUPTION:['การเข้าถึงขัดข้อง','Access interruption'],
 DURATION:['ระบุชั่วโมง','Duration'],CLOCK:['ระบุเวลาเริ่ม–สิ้นสุด','Clock']
};
export function fteLabel(code:string,language:'th'|'en'):string{return labels[code]?.[language==='th'?0:1]??code;}
