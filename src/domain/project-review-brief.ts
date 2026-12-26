import type {ProjectReviewPage} from './project-review.ts';

export type BriefLanguage='th'|'en';
export type ReviewCounts=Omit<ProjectReviewPage['facts'],'progress'>;
export type ReviewFocus='blocked'|'overdue'|'review'|'unscheduled'|'open';
export interface ReviewAdvice {focus:ReviewFocus;question:string}
export type ReviewBriefResult={source:'local'}|({source:'arsa'}&ReviewAdvice);

// Pick each number explicitly. The report also contains names, tasks, links and dates.
export function reviewCounts({total,done,open,blocked,overdue,review,unscheduled}:ReviewCounts):ReviewCounts {
 return {total,done,open,blocked,overdue,review,unscheduled};
}
export const reviewSnapshot=(counts:ReviewCounts)=>Object.values(reviewCounts(counts)).join('/');
export const focusOptions=(counts:ReviewCounts):ReviewFocus[]=>{
 const signals=(['blocked','overdue','review','unscheduled'] as const).filter(key=>counts[key]>0);
 return signals.length?signals:counts.open?['open']:[];
};

const topics={
 blocked:['งานติดปัญหา','Blocked','ทีมช่วยแก้อุปสรรคอะไรได้เป็นอันดับแรก?','Which blocker can the team remove first?'],
 overdue:['งานเกินกำหนด','Overdue','งานใดต้องตกลงวันส่งใหม่ก่อน?','Which overdue task needs a revised delivery date first?'],
 review:['งานรอตรวจ','Awaiting review','ใครช่วยตรวจงานที่รออยู่ได้บ้าง?','Who can help review the waiting work?'],
 unscheduled:['งานที่ยังไม่มีกำหนดส่ง','No due date','งานใดควรตกลงกำหนดส่งก่อน?','Which task needs a due date first?'],
 open:['งานที่ยังเปิด','Open','ทีมจะปิดงานใดได้เป็นงานถัดไป?','Which open task can the team finish next?'],
};

export function briefCopy(facts:ReviewCounts,hours:ProjectReviewPage['weeklyHours'],language:BriefLanguage,advice:ReviewAdvice|null){
 const th=language==='th',t=(thai:string,en:string)=>th?thai:en;
 const {total,done,open}=facts;
 const status=!total?t('ไม่มีงานที่นับในขอบเขตนี้','No tasks counted in this selection.')
  :!open?t(`งานเสร็จครบทั้ง ${total} งาน`,`All ${total} tasks complete.`)
  :t(`เสร็จแล้ว ${done} จาก ${total} งาน เหลือ ${open} งาน`,`${done} of ${total} complete · ${open} open`);
 const format=(value:number)=>Number(value.toFixed(2));
 const effort=!hours?t('ไม่มีข้อมูล FTE ขณะนี้','FTE unavailable')
  :!hours.planEntryCount&&!hours.actualEntryCount?t('ยังไม่มีรายการบันทึกชั่วโมง','No hours recorded')
  :[
   hours.planEntryCount?t(`แผน ${format(hours.plannedHours)} ชม.`,`${format(hours.plannedHours)}h planned`):t('ไม่มีรายการแผน','No plan entries'),
   hours.actualEntryCount?t(`บันทึกจริง ${format(hours.actualHours)} ชม.`,`${format(hours.actualHours)}h recorded`):t('ไม่มีรายการจริง','No actual entries'),
  ].join(' · ');
 const options=focusOptions(facts);
 const signals=options.length>1?options.map(key=>`${topics[key][th?0:1]} ${facts[key]}`).join(' · '):'';
 const recommended=advice&&options.includes(advice.focus)?advice:null;
 const focus=recommended?.focus??options[0];
 const topic=focus?topics[focus]:null;
 return {status,effort,signals,focus,topic:topic?`${topic[th?0:1]} · ${facts[focus]}`:'',question:recommended?.question??topic?.[th?2:3]??''};
}
