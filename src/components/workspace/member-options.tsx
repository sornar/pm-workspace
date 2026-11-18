'use client';
import {useI18n} from '@/lib/i18n/provider';
import type {WorkspaceData} from '@/domain/model';
import {operationalMemberGroups} from '@/domain/member-visibility';

/** Presentation groups only: do not invent an ADMIN role or revoke assignment rights. */
export function OperationalMemberOptions({data,selectedIds=[],includeInactive=false}:{data:Pick<WorkspaceData,'members'|'tasks'>;selectedIds?:string[];includeInactive?:boolean}){
 const {language}=useI18n(),t=(th:string,en:string)=>language==='th'?th:en;
 const groups=operationalMemberGroups(data),otherActive=groups.other.filter(row=>row.active);
 const historical=data.members.filter(row=>!row.active&&(includeInactive||selectedIds.includes(row.id)));
 return <>
  {groups.active.length>0&&<optgroup label={t('สมาชิกที่ทำงานอยู่','Active delivery members')}>{groups.active.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>}
  {otherActive.length>0&&<optgroup label={t('บัญชีที่เปิดใช้งานอื่น ๆ — ยังไม่กำหนดความจุ','Other active accounts — capacity not configured')}>{otherActive.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</optgroup>}
  {historical.length>0&&<optgroup label={t('ข้อมูลย้อนหลัง / ระงับ','Historical / inactive')}>{historical.map(row=><option key={row.id} value={row.id}>{row.name}{t(' (ระงับ)',' (suspended)')}</option>)}</optgroup>}
 </>;
}
