'use client';
import type {SessionInfo} from '@/domain/model';
import {useI18n} from '@/lib/i18n/provider';
import {useBauWriter} from './recurring-bau-hooks';

export function RecurringBauPendingRecovery({session,scopeStamp}:{session:SessionInfo;scopeStamp:string}){
 const {language}=useI18n(),th=language==='th',writer=useBauWriter(session,scopeStamp);
 if(!writer.pending&&!writer.storageError&&!writer.error&&!writer.message)return null;
 return <section className="bau-pending panel" role="status" aria-label={th?'คำขอ BAU ที่ค้างอยู่':'BAU pending request'}>
  <h2>{th?'ตรวจสอบคำขอ BAU เดิม':'Recover the original BAU request'}</h2>
  {writer.pending&&<>
   <p>{th?'เก็บคำขอเดิมไว้แล้ว อย่าสร้างคำขอใหม่จนกว่าจะทราบผล':'The original request is saved. Do not create a replacement until its result is confirmed.'}</p>
   <p><code>{writer.pending.requestId}</code></p>
   <div className="bau-actions">
    <button type="button" className="button secondary" disabled={writer.busy||!writer.locks} onClick={()=>void writer.check()}>{th?'ตรวจผลคำขอเดิม':'Check original result'}</button>
    <button type="button" className="button secondary" disabled={writer.busy||!writer.locks} onClick={()=>void writer.retry()}>{th?'ตรวจแล้วส่งคำขอเดิมซ้ำ':'Check then retry original request'}</button>
   </div>
  </>}
  {writer.message==='confirmed'&&<p>{th?'ยืนยันผลคำขอเดิมแล้ว':'Original request confirmed'}</p>}
  {writer.message==='unfinished'&&<p>{th?'ยังไม่พบผลที่ยืนยันได้ คงคำขอเดิมไว้ก่อน การตรวจผลไม่ได้ยืนยันว่าไม่มีการบันทึก':'No confirmed receipt yet. Keep the original request; a missing receipt does not prove that nothing was saved.'}</p>}
  {writer.storageError&&<p role="alert">{th?'อ่านคำขอที่เก็บไว้ไม่ได้ จึงปิดการส่งคำขอใหม่โดยไม่ลบข้อมูลเดิม: ':'Saved request storage is unavailable. New writes are blocked and the original data is retained: '}{writer.storageError}</p>}
  {writer.error&&<p role="alert">{writer.error}</p>}
  {!writer.locks&&<p>{th?'ต้องใช้เบราว์เซอร์ที่รองรับ Web Locks เพื่อป้องกันคำขอข้ามแท็บ':'Web Locks are required to protect requests across tabs.'}</p>}
 </section>;
}
