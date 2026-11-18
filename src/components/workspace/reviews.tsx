'use client';
import {DataTransfer} from './data-transfer';
import {columns} from '@/domain/data-transfer';
import {useI18n} from '@/lib/i18n/provider';
import {ShieldCheck,ArrowUpRight} from 'lucide-react';import {isOverdue} from '@/domain/selectors';import {workstreamName,Avatar,Empty,memberName,type ViewProps} from './shared';
import {clientCanManageTask} from '@/lib/access-client';
export function Reviews(props:ViewProps){
 const {data,session,onOpenTask}=props;
 const {tr,formatDate:thaiDate}=useI18n();
const tasks=data.tasks.filter(t=>t.status==='IN_REVIEW').sort((a,b)=>a.updatedAt.localeCompare(b.updatedAt)),canReviewAny=tasks.some(task=>clientCanManageTask(data,session,task));return <><div className="info-banner"><ShieldCheck size={18}/>{canReviewAny?tr("เปิดรายละเอียดเพื่อตรวจสอบ อนุมัติ หรือส่งกลับพร้อมข้อเสนอแนะ"):tr("คุณเห็นงานรอตรวจของทีมที่เข้าถึงได้ โดยผู้ดูแลงานของทีมนั้นเป็นผู้อนุมัติ")}</div><DataTransfer {...props} kind="updates" rows={tasks} exportHeaders={columns.tasks} exportName="reviews"/>{tasks.length?<div className="review-grid">{tasks.map(t=>{const canReview=clientCanManageTask(data,session,t);return <article className="panel review-card" key={t.id}><header><span className={`workstream-label ws-${t.workstream.toLowerCase()}`}>{workstreamName(data,t.workstream)}</span><span className="status-badge status-in_review"><i/>{tr("รอตรวจ")}</span></header><h2>{t.title}</h2><p>{t.description||tr("ไม่ได้ระบุรายละเอียดเพิ่มเติม")}</p><div className="review-card-meta"><span className="person"><Avatar small name={memberName(data,t.ownerId)}/>{memberName(data,t.ownerId)}</span><span className={isOverdue(t)?'overdue-text':'muted'}>{thaiDate(t.dueDate)}</span></div><button className="button secondary" onClick={()=>onOpenTask(t.id)}>{canReview?tr("เปิดงานเพื่อพิจารณา"):tr("ดูรายละเอียด")}<ArrowUpRight size={16}/></button></article>;})}</div>:<div className="panel"><Empty title={tr("ไม่มีงานรอการตรวจ")} description={tr("งานที่กำหนดให้ตรวจจะแสดงที่นี่เมื่อเจ้าของงานส่งตรวจ")}/></div>}</>;}

