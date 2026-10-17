'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {SavedView,UserPreferencesDocument} from '@/domain/preferences';
import {Dialog} from '@/components/ui/dialog';
import {Field,type Mutate} from './shared';

interface SavedViewsProps {
 surface:'tasks'|'fte';
 currentParams:Record<string,string>;
 applyParams:(params:Record<string,string>)=>void;
 mutate:Mutate;
 busy:boolean;
}

export function SavedViews({surface,currentParams,applyParams,mutate,busy}:SavedViewsProps){
 const {language}=useI18n();
 const [prefs,setPrefs]=useState<UserPreferencesDocument|null>(null);
 const [name,setName]=useState('');
 const [editing,setEditing]=useState<SavedView|null>(null);
 const [dialogOpen,setDialogOpen]=useState(false);
 const [error,setError]=useState('');
 const detailsRef=useRef<HTMLDetailsElement>(null);
 const load=useCallback(async()=>{
  try{setPrefs(await api<UserPreferencesDocument>('/api/preferences'));setError('');}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not load saved views');}
 },[]);
 useEffect(()=>{void load();},[load]);
 const views=(prefs?.savedViews??[]).filter(view=>view.surface===surface);
 const beginCreate=()=>{setEditing(null);setName('');setDialogOpen(true);};
 const beginRename=(view:SavedView)=>{if(detailsRef.current)detailsRef.current.open=false;setEditing(view);setName(view.name);setDialogOpen(true);};
 const apply=(view:SavedView)=>{applyParams(view.params);if(detailsRef.current)detailsRef.current.open=false;};
 const save=async()=>{
  if(!prefs||!name.trim())return;
  try{
   await mutate({type:'SAVE_VIEW',documentVersion:prefs.version,...(editing?{id:editing.id}:{}),name:name.trim(),surface,params:editing?editing.params:currentParams});
   setDialogOpen(false);setEditing(null);setName('');await load();
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not save view');}
 };
 const remove=async(view:SavedView)=>{
  if(!prefs||!window.confirm(language==='th'?'ลบมุมมอง '+view.name+'?':'Delete view '+view.name+'?'))return;
  try{await mutate({type:'DELETE_VIEW',documentVersion:prefs.version,id:view.id});await load();}
  catch(reason){setError(reason instanceof Error?reason.message:'Could not delete view');}
 };
 return <div className="saved-views">
  <details ref={detailsRef}>
   <summary role="button" className="button secondary small-button">{language==='th'?'มุมมองที่บันทึก':'Saved views'}</summary>
   <div className="saved-view-menu">
    {views.map(view=><div className="saved-view-row" key={view.id}>
     <button type="button" className="text-link saved-view-name" onClick={()=>apply(view)}>{view.name}</button>
     <button type="button" className="icon-button saved-view-action" aria-label={(language==='th'?'เปลี่ยนชื่อ ':'Rename ')+view.name} disabled={busy} onClick={()=>beginRename(view)}>{language==='th'?'เปลี่ยนชื่อ':'Rename'}</button>
     <button type="button" className="icon-button saved-view-action" aria-label={(language==='th'?'ลบ ':'Delete ')+view.name} disabled={busy} onClick={()=>void remove(view)}>{language==='th'?'ลบ':'Delete'}</button>
    </div>)}
    {!views.length&&<p className="muted saved-view-empty">{language==='th'?'ยังไม่มีมุมมองที่บันทึก':'No saved views yet'}</p>}
   </div>
  </details>
  <button type="button" className="button secondary small-button" disabled={busy||!prefs} onClick={beginCreate}>{language==='th'?'บันทึกมุมมองปัจจุบัน':'Save current view'}</button>
  {error&&<span className="error-text" role="alert">{error}</span>}
  {dialogOpen&&<Dialog title={editing?(language==='th'?'เปลี่ยนชื่อมุมมอง':'Rename saved view'):(language==='th'?'บันทึกมุมมอง':'Save current view')} onClose={()=>setDialogOpen(false)} closeDisabled={busy}>
   <form className="dialog-body" onSubmit={event=>{event.preventDefault();void save();}}>
    <Field label={language==='th'?'ชื่อมุมมอง':'View name'}><input autoFocus required maxLength={80} value={name} onChange={event=>setName(event.target.value)}/></Field>
    <footer className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>setDialogOpen(false)}>{language==='th'?'ยกเลิก':'Cancel'}</button><button className="button primary" disabled={busy||!prefs||!name.trim()}>{language==='th'?'บันทึกมุมมอง':'Save view'}</button></footer>
   </form>
  </Dialog>}
 </div>;
}
