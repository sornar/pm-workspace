'use client';
import {useLayoutEffect,useRef,type ReactNode,type RefObject,type SyntheticEvent} from 'react';
import {useI18n} from '@/lib/i18n/provider';

export interface TaskSurfaceScope {ready:boolean;version:string;isCurrent:()=>boolean;canRestoreDialog:()=>boolean;waitForRead:(binding:{isCurrent:()=>boolean;revision:()=>number},revision:number)=>Promise<boolean>;}

/** Preserve the Task subtree while keeping its obsolete scope out of view. */
export function TaskScopeGate({scope,pending,regionRef,focusRef,onRetry,children}:{scope:TaskSurfaceScope;pending:boolean;regionRef:RefObject<HTMLDivElement|null>;focusRef:RefObject<HTMLElement|null>;onRetry:()=>void;children:ReactNode}){
 const {language}=useI18n(),status=useRef<HTMLDivElement|null>(null);
 useLayoutEffect(()=>{
  const region=regionRef.current;if(!region)return;
  if(!scope.ready){region.hidden=true;region.inert=true;if(focusRef.current&&document.hasFocus()&&(document.activeElement===document.body||region.contains(document.activeElement)))status.current?.focus();return;}
  queueMicrotask(()=>{
   if(regionRef.current!==region||!scope.isCurrent())return;region.hidden=false;region.inert=false;
   const previous=focusRef.current;if(previous&&document.hasFocus()&&(document.activeElement===document.body||document.activeElement===document.documentElement)){
    const target=previous.isConnected&&!previous.closest('[hidden],[inert],dialog:not([open])')?previous:region.querySelector<HTMLElement>('input:not([type="file"]):not(:disabled),select:not(:disabled),button:not(:disabled)');target?.focus();
   }
   focusRef.current=null;
  });
 },[scope,regionRef,focusRef]);
 const block=(event:SyntheticEvent)=>{if(!scope.isCurrent()){event.preventDefault();event.stopPropagation();}};
 return <><div ref={regionRef} hidden={!scope.ready} inert={!scope.ready} onClickCapture={block} onChangeCapture={block} onInputCapture={block} onSubmitCapture={block} onKeyDownCapture={block}>{children}</div>{!scope.ready&&<div className="app-loading action-scope-state" role="status" tabIndex={-1} ref={status} data-testid="task-scope-state"><span className="brand-mark"/><p>{pending?(language==='th'?'กำลังตรวจสอบงานที่คุณเข้าถึงได้…':'Checking your access to tasks…'):(language==='th'?'ยังตรวจสอบงานที่คุณเข้าถึงไม่ได้':'Unable to verify your access to tasks.')}</p>{!pending&&<button type="button" className="button secondary" onClick={onRetry}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}</div>}</>;
}
