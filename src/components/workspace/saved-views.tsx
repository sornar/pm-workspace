'use client';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {SavedView,UserPreferencesDocument} from '@/domain/preferences';
import {Dialog} from '@/components/ui/dialog';
import {Field,type Mutate} from './shared';
import type {TaskSurfaceScope} from './task-scope-gate';

interface SavedViewsProps {
 surface:'tasks'|'fte';
 currentParams:Record<string,string>|(()=>Record<string,string>);
 applyParams:(params:Record<string,string>)=>void;
 mutate:Mutate;
 busy:boolean;
 taskScope?:TaskSurfaceScope;
}

export function SavedViews({surface,currentParams,applyParams,mutate,busy,taskScope}:SavedViewsProps){
 const {language}=useI18n();
 const [prefsState,setPrefsState]=useState<{version:string|null;value:UserPreferencesDocument}|null>(null);
 const [name,setName]=useState('');
 const [editing,setEditing]=useState<SavedView|null>(null);
 const [dialogOpen,setDialogOpen]=useState(false);
 const [dialogRequest,setDialogRequest]=useState(0);
 const [error,setError]=useState('');
 const detailsRef=useRef<HTMLDetailsElement>(null),scopeRef=useRef(taskScope),activeRead=useRef<AbortController|null>(null),readSequence=useRef(0);
 useLayoutEffect(()=>{scopeRef.current=taskScope;},[taskScope]);
 const scopeReady=taskScope?.ready??true,scopeVersion=taskScope?.version??null;
 const prefs=prefsState&&(!taskScope||scopeReady&&prefsState.version===scopeVersion)?prefsState.value:null;
 const load=useCallback(async()=>{
  const scope=scopeRef.current;if(scope&&!scope.isCurrent())return;activeRead.current?.abort();const controller=new AbortController(),sequence=++readSequence.current;activeRead.current=controller;
  const current=()=>!controller.signal.aborted&&sequence===readSequence.current&&(!scope||scope.isCurrent()&&scopeRef.current?.version===scope.version);
  try{const value=await api<UserPreferencesDocument>('/api/preferences',{signal:controller.signal});if(current()){setPrefsState({version:scope?.version??null,value});setError('');}}
  catch(reason){if(current())setError(reason instanceof Error?reason.message:'Could not load saved views');}
 },[]);
 useEffect(()=>{if(!scopeReady){activeRead.current?.abort();return;}void load();return()=>activeRead.current?.abort();},[load,scopeReady,scopeVersion]);
 const views=(prefs?.savedViews??[]).filter(view=>view.surface===surface);
 const editingAvailable=!editing||!!prefs?.savedViews.some(view=>view.id===editing.id&&view.surface===surface);
 const beginCreate=()=>{if(taskScope&&dialogOpen){setDialogRequest(value=>value+1);return;}setEditing(null);setName('');setDialogOpen(true);};
 const beginRename=(view:SavedView)=>{if(detailsRef.current)detailsRef.current.open=false;setEditing(view);setName(view.name);setDialogOpen(true);};
 const apply=(view:SavedView)=>{applyParams(view.params);if(detailsRef.current)detailsRef.current.open=false;};
 const save=async()=>{
  if(!prefs||!name.trim()||!editingAvailable||taskScope&&!taskScope.isCurrent())return;
  try{
   await mutate({type:'SAVE_VIEW',documentVersion:prefs.version,...(editing?{id:editing.id}:{}),name:name.trim(),surface,params:editing?editing.params:typeof currentParams==='function'?currentParams():currentParams});
   setDialogOpen(false);setEditing(null);setName('');await load();
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not save view');}
 };
 const remove=async(view:SavedView)=>{
  if(!prefs||taskScope&&!taskScope.isCurrent()||!window.confirm(language==='th'?'ลบมุมมอง '+view.name+'?':'Delete view '+view.name+'?'))return;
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
    {!prefs&&taskScope&&scopeReady?<p className="muted saved-view-empty">{language==='th'?'กำลังโหลดมุมมอง…':'Loading saved views…'}</p>:!views.length&&<p className="muted saved-view-empty">{language==='th'?'ยังไม่มีมุมมองที่บันทึก':'No saved views yet'}</p>}
   </div>
  </details>
  <button type="button" className="button secondary small-button" disabled={busy||!prefs} onClick={beginCreate}>{taskScope&&dialogOpen?(language==='th'?'ดำเนินการต่อฉบับร่างมุมมอง':'Continue saved-view draft'):(language==='th'?'บันทึกมุมมองปัจจุบัน':'Save current view')}</button>
  {error&&<span className="error-text" role="alert">{error}</span>}
  {dialogOpen&&<Dialog title={editing?(language==='th'?'เปลี่ยนชื่อมุมมอง':'Rename saved view'):(language==='th'?'บันทึกมุมมอง':'Save current view')} onClose={()=>setDialogOpen(false)} closeDisabled={busy} suspended={taskScope?!taskScope.ready:undefined} suspensionVersion={taskScope?.version} canRestore={taskScope?.canRestoreDialog} resumeRequest={dialogRequest}>
   <form className="dialog-body" onSubmit={event=>{event.preventDefault();void save();}}>
    <Field label={language==='th'?'ชื่อมุมมอง':'View name'}><input autoFocus required maxLength={80} value={name} onChange={event=>setName(event.target.value)}/></Field>
    {editing&&!editingAvailable&&prefs&&<p role="status">{language==='th'?'มุมมองนี้ไม่พร้อมใช้งาน ฉบับร่างของคุณยังอยู่':'This saved view is unavailable. Your draft is retained.'}</p>}
    <footer className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>setDialogOpen(false)}>{language==='th'?'ยกเลิก':'Cancel'}</button><button className="button primary" disabled={busy||!prefs||!name.trim()||!editingAvailable}>{language==='th'?'บันทึกมุมมอง':'Save view'}</button></footer>
   </form>
  </Dialog>}
 </div>;
}
