'use client';
import {useState,type FormEvent} from 'react';
import type {ReleaseCategory,ReleaseCenterView,ReleaseEdit,ReleaseEntry} from '@/domain/release-center';
import {useI18n} from '@/lib/i18n/provider';
import {Field,type Mutate} from './shared';

export const labels:Record<ReleaseCategory,{th:string;en:string}>={
 FEATURE:{th:'ฟีเจอร์ใหม่',en:'New Feature'},
 IMPROVEMENT:{th:'การปรับปรุง',en:'Improvement'},
 FIX:{th:'แก้ไขข้อผิดพลาด',en:'Bug Fix'},
 SECURITY:{th:'ความปลอดภัย',en:'Security'}
};
export const categories=Object.keys(labels) as ReleaseCategory[];

interface EditorProps {
 entry:ReleaseEntry;view:ReleaseCenterView;mutate:Mutate;busy:boolean;onClose:()=>void;onSave:()=>void;
}

export function ChangeEditor(props:EditorProps){
 const {language}=useI18n(),th=language==='th';
 const [team,setTeam]=useState(props.view.scopes[0].id);
 return <div className="change-editor">
  <h3>{th?'แก้ไขคำอธิบายรุ่น':'Edit release notes'} {props.entry.version}</h3>
  <p>{th?'เขียนสำหรับผู้อ่านในกลุ่มที่เลือก ห้ามใส่ข้อมูลลับหรือเลขปัญหาในข้อความ ให้เชื่อมผ่านตัวเลือกปัญหาด้านล่าง':'Write for the chosen audience. Keep private details and issue references out of the text. Use the issue picker below.'}</p>
  <Field label={th?'ผู้อ่าน':'Audience'}>
   <select value={team} onChange={e=>setTeam(e.target.value)} disabled={props.busy}>
    {props.view.scopes.map(scope=><option key={scope.id} value={scope.id}>{scope.name||(th?'ทุกคนในพื้นที่ทำงาน':'Entire workspace')}</option>)}
   </select>
  </Field>
  <NoteForm {...props} key={team} team={team}/>
 </div>;
}

function NoteForm({entry,view,mutate,busy,onClose,onSave,team}:EditorProps & {team:string}){
 const {language}=useI18n(),th=language==='th';
 const note=entry.notes.find(n=>n.teamId===team);
 const candidates=view.linkable.filter(link=>!team||link.teamId===team);
 const [error,setError]=useState('');
 async function save(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const form=new FormData(event.currentTarget);
  const get=(name:string)=>String(form.get(name)??'').trim();
  const copy=(key:string)=>({title:get(key+'-title'),description:get(key+'-description'),highlight:get(key+'-highlight')});
  const command:ReleaseEdit={
   type:'release.edit',teamId:team,release:entry.version,version:note?.version??0,category:get('category') as ReleaseCategory,
   th:copy('th'),en:copy('en'),image:get('image'),issueIds:form.getAll('linked').map(String)
  };
  setError('');
  try{
   if(await mutate(command,undefined,{deferRefresh:true}))onSave();
  }catch(reason){
   setError(reason instanceof Error?reason.message:th?'บันทึกไม่ได้':'Could not save notes');
  }
 }
 return <form onSubmit={save}>
  <Field label={th?'ประเภทการเปลี่ยนแปลง':'Change category'}>
   <select name="category" defaultValue={note?.category??entry.category}>
    {categories.map(type=><option key={type} value={type}>{labels[type][language]}</option>)}
   </select>
  </Field>
  <div className="change-locales">
   {(['th','en'] as const).map(lang=><fieldset key={lang}>
    <legend>{lang==='th'?'ภาษาไทย':'English'}</legend>
    <Field label={th?'ชื่อเรื่อง':'Title'}><input name={lang+'-title'} lang={lang} required maxLength={120} defaultValue={note?.[lang].title}/></Field>
    <Field label={th?'รายละเอียด':'Description'}><textarea name={lang+'-description'} lang={lang} required maxLength={2000} rows={4} defaultValue={note?.[lang].description}/></Field>
    <Field label={th?'จุดเด่น':'Highlight'}><input name={lang+'-highlight'} lang={lang} maxLength={280} defaultValue={note?.[lang].highlight}/></Field>
   </fieldset>)}
  </div>
  <Field label={th?'ลิงก์รูปภาพสาธารณะ (HTTPS)':'Public image link (HTTPS)'} hint={th?'เลือก PNG, JPG หรือ WebP โดยไม่มีพารามิเตอร์':'Use a PNG, JPG or WebP URL without parameters.'}>
   <input name="image" type="url" maxLength={500} defaultValue={note?.image}/>
  </Field>
  {candidates.length>0&&<fieldset className="change-candidates">
   <legend>{th?'ปัญหาที่เกี่ยวข้อง':'Related issues'}</legend>
   <p>{th?'ผู้อ่านจะเห็นเฉพาะปัญหาที่ตนเข้าถึงได้ การเชื่อมโยงไม่เปลี่ยนสถานะปัญหา':'Readers see only issues they can access. Linking leaves the issue status unchanged.'}</p>
   {candidates.map(row=><label key={row.id}>
    <input type="checkbox" name="linked" value={row.id} defaultChecked={note?.issueIds.includes(row.id)}/>
    <span>{row.id} · {row.title}</span>
   </label>)}
  </fieldset>}
  {error&&<p role="alert">{error}</p>}
  <div className="change-row">
   <button type="submit" className="button primary" disabled={busy}>{th?'บันทึกคำอธิบาย':'Save notes'}</button>
   <button type="button" className="button secondary" disabled={busy} onClick={onClose}>{th?'ยกเลิก':'Cancel'}</button>
  </div>
 </form>;
}
