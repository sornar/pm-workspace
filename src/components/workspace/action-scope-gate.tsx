'use client';
import {useCallback,useEffect,useRef,type ReactNode} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {WorkspaceBootstrap} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {ActionCenter} from './action-center';

export type ActionBootstrapScope={ownerKey:string;ownerEpoch:number;generation:number};

export function VerifiedReadScopeGate({scope,ownerKey,ownerEpoch,refreshing,onRetry,children,focusSelector,testId,area}:{
 scope:ActionBootstrapScope|null;ownerKey:string;ownerEpoch:number;refreshing:boolean;
 onRetry:()=>void;children:ReactNode;focusSelector:string;testId:string;area:'actions'|'read';
}){
 const {language}=useI18n();
 const region=useRef<HTMLDivElement|null>(null),status=useRef<HTMLDivElement|null>(null);
 const focusOwner=useRef<'region'|'status'|null>(null);
 useEffect(()=>{
  const onFocus=(event:FocusEvent)=>{
   const target=event.target;if(!(target instanceof Node)||target===document.body||target===document.documentElement)return;
   focusOwner.current=region.current?.contains(target)?'region':status.current?.contains(target)?'status':null;
  };
  const onPointer=(event:PointerEvent)=>{
   const target=event.target;if(target instanceof Node&&!region.current?.contains(target)&&!status.current?.contains(target))focusOwner.current=null;
  };
  document.addEventListener('focusin',onFocus,true);window.addEventListener('pointerdown',onPointer,true);
  return()=>{document.removeEventListener('focusin',onFocus,true);window.removeEventListener('pointerdown',onPointer,true);};
 },[]);
 const restoreFocus=useCallback((previous:HTMLElement,owner:'region'|'status',target:()=>HTMLElement|null)=>{
  if(focusOwner.current!==owner&&!previous.contains(document.activeElement))return;
  let interrupted=false;const cancel=()=>{interrupted=true;};
  document.addEventListener('focusin',cancel,true);window.addEventListener('pointerdown',cancel,true);window.addEventListener('keydown',cancel,true);
  queueMicrotask(()=>{
   document.removeEventListener('focusin',cancel,true);window.removeEventListener('pointerdown',cancel,true);window.removeEventListener('keydown',cancel,true);
   const next=target();
   if(!interrupted&&!previous.isConnected&&next?.isConnected&&document.hasFocus()&&(document.activeElement===document.body||document.activeElement===document.documentElement))next.focus();
  });
 },[]);
 const regionRef=useCallback((node:HTMLDivElement|null)=>{
  const previous=region.current;region.current=node;
  if(!node&&previous)restoreFocus(previous,'region',()=>status.current??region.current?.querySelector<HTMLElement>(focusSelector)??null);
 },[restoreFocus,focusSelector]);
 const statusRef=useCallback((node:HTMLDivElement|null)=>{
  const previous=status.current;status.current=node;
  if(!node&&previous)restoreFocus(previous,'status',()=>region.current?.querySelector<HTMLElement>(focusSelector)??null);
 },[restoreFocus,focusSelector]);
 const ready=!!scope&&scope.ownerKey===ownerKey&&scope.ownerEpoch===ownerEpoch&&!refreshing;
 const waiting=area==='actions'?(language==='th'?'กำลังตรวจสอบรายการที่คุณเข้าถึงได้…':'Checking your action access…'):(language==='th'?'กำลังตรวจสอบข้อมูลที่คุณเข้าถึงได้…':'Checking your access to this view…');
 const unavailable=area==='actions'?(language==='th'?'ยังตรวจสอบรายการที่คุณเข้าถึงไม่ได้':'Unable to verify your action access.'):(language==='th'?'ยังตรวจสอบข้อมูลที่คุณเข้าถึงไม่ได้':'Unable to verify your access to this view.');
 if(!ready)return <div key="scope-pending" ref={statusRef} className="app-loading action-scope-state" role="status" tabIndex={-1} data-testid={testId}>
  <span className="brand-mark"/><p>{refreshing?waiting:unavailable}</p>
  {!refreshing&&<button type="button" className="button secondary" onClick={onRetry}>{language==='th'?'ลองอีกครั้ง':'Retry'}</button>}
 </div>;
 return <div key={`scope-ready:${scope.generation}`} ref={regionRef}>{children}</div>;
}

export function ActionScopeGate({scope,ownerKey,ownerEpoch,refreshing,session,actorScope,refreshKey,onRetry}:{
 scope:ActionBootstrapScope|null;ownerKey:string;ownerEpoch:number;refreshing:boolean;
 session:SessionInfo;actorScope:WorkspaceBootstrap['actorScope'];refreshKey:string;onRetry:()=>void;
}){
 return <VerifiedReadScopeGate scope={scope} ownerKey={ownerKey} ownerEpoch={ownerEpoch} refreshing={refreshing} onRetry={onRetry} focusSelector={'.action-center > p[role="status"]'} testId="action-scope-state" area="actions"><ActionCenter session={session} actorScope={actorScope} refreshKey={refreshKey}/></VerifiedReadScopeGate>;
}
