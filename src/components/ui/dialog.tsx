'use client';
import {useI18n} from '@/lib/i18n/provider';
import {useCallback,useEffect,useLayoutEffect,useRef,type FocusEvent,type KeyboardEvent,type ReactNode} from 'react';import {X} from 'lucide-react';
let bodyLocks=0,originalOverflow='',waitingForModal=false;
function restoreBody(){if(bodyLocks||document.querySelector('dialog:modal'))return;if(waitingForModal){waitingForModal=false;document.removeEventListener('close',restoreBody,true);}if(document.body.style.overflow==='hidden')document.body.style.overflow=originalOverflow;}
function lockBody(){if(bodyLocks++===0){if(waitingForModal){waitingForModal=false;document.removeEventListener('close',restoreBody,true);}else originalOverflow=document.body.style.overflow;document.body.style.overflow='hidden';}let released=false;return()=>{if(released)return;released=true;if(--bodyLocks===0){waitingForModal=true;document.addEventListener('close',restoreBody,true);restoreBody();}};}

function wrapDialogTab(event:KeyboardEvent<HTMLDialogElement>){
 if(event.key!=='Tab'||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey)return;
 const dialog=event.currentTarget,active=dialog.ownerDocument.activeElement;
 if(!dialog.matches(':modal')||active?.closest('dialog')!==dialog)return;

 const stops=Array.from(dialog.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],summary,[tabindex]'))
  .filter(node=>node.tabIndex>=0&&!node.matches(':disabled,input[type="hidden"]')&&!node.closest('[hidden],[inert]')&&
   node.closest('dialog')===dialog&&node.getClientRects().length>0&&getComputedStyle(node).visibility==='visible')
  .sort((a,b)=>(a.tabIndex||Number.MAX_SAFE_INTEGER)-(b.tabIndex||Number.MAX_SAFE_INTEGER));
 const first=stops[0],last=stops.at(-1);
 if(event.shiftKey ? active===first : active===last){
  event.preventDefault();
  (event.shiftKey?last:first)?.focus();
 }
}

function revealDialogFocus(event:FocusEvent<HTMLDialogElement>){
 const dialog=event.currentTarget,target=event.target;
 if(!dialog.matches(':modal')||target.closest('dialog')!==dialog)return;
 const surface=target.closest<HTMLElement>('.dialog-surface');
 const header=surface?.querySelector(':scope > .dialog-header');
 if(!surface||!header||header.contains(target))return;

 requestAnimationFrame(()=>{
  if(!dialog.open||dialog.ownerDocument.activeElement!==target)return;
  // Native focus scrolling can place a field underneath the sticky header.
  const visibleTop=header.getBoundingClientRect().bottom+4;
  const targetTop=target.getBoundingClientRect().top;
  if(targetTop<visibleTop)surface.scrollTop+=targetTop-visibleTop;
 });
}

export function Dialog({title,children,onClose,wide=false,drawer=false,closeDisabled=false,closeLabel,suspended,suspensionVersion,canRestore,resumeRequest=0,headerActions}:{title:string;children:ReactNode;onClose:()=>void;wide?:boolean;drawer?:boolean;closeDisabled?:boolean;closeLabel?:string;suspended?:boolean;suspensionVersion?:string;canRestore?:()=>boolean;resumeRequest?:number;headerActions?:ReactNode}){
 const {tr}=useI18n();

 const ref=useRef<HTMLDialogElement>(null);
 const restoreRef=useRef(canRestore),wasSuspended=useRef(false),activated=useRef(false),lastRequest=useRef(resumeRequest);
 useLayoutEffect(()=>{restoreRef.current=canRestore;},[canRestore]);
 const activate=useCallback((scoped:boolean)=>{const dialog=ref.current,previous=document.activeElement instanceof HTMLElement?document.activeElement:null,unlock=lockBody();try{if(dialog&&!dialog.open){dialog.showModal();dialog.querySelector<HTMLElement>('form input:not(:disabled):not([type="hidden"]), form textarea:not(:disabled), form select:not(:disabled)')?.focus({preventScroll:true});}}catch(error){unlock();throw error;}return()=>{if(dialog?.open)dialog.close();unlock();requestAnimationFrame(()=>{if(!previous?.isConnected)return;if(scoped&&(dialog?.open||previous.closest('[hidden],[inert]')||document.activeElement!==document.body&&document.activeElement!==document.documentElement))return;previous.focus();});};},[]);
 useLayoutEffect(()=>{
  if(suspended===undefined)return;if(suspended){wasSuspended.current=true;return;}
  const requested=lastRequest.current!==resumeRequest;lastRequest.current=resumeRequest;const resuming=wasSuspended.current||activated.current&&!ref.current?.open;
  let cleanup:(()=>void)|undefined,ended=false;
  const attempt=()=>{const dialog=ref.current;if(ended||cleanup||!dialog)return;if([...document.querySelectorAll('dialog:modal')].some(other=>other!==dialog))return;if(resuming&&!requested&&restoreRef.current&&!restoreRef.current())return;cleanup=activate(true);activated.current=true;wasSuspended.current=false;};
  document.addEventListener('close',attempt,true);attempt();return()=>{ended=true;document.removeEventListener('close',attempt,true);cleanup?.();};
 },[activate,suspended,suspensionVersion,resumeRequest]);
 useEffect(()=>{if(suspended!==undefined)return;return activate(false);},[activate,suspended]);
 return <dialog ref={ref} className={`app-dialog ${wide?'wide':''} ${drawer?'drawer':''}`} aria-label={title} onKeyDown={wrapDialogTab} onFocus={revealDialogFocus} onCancel={e=>{e.preventDefault();if(!closeDisabled)onClose();}} onClick={e=>{if(e.target===e.currentTarget&&!closeDisabled)onClose();}}>
  <div className="dialog-surface"><header className={`dialog-header${headerActions?' has-actions':''}`}><h2>{title}</h2>{headerActions&&<div className="dialog-header-actions">{headerActions}</div>}<button type="button" className="icon-button" disabled={closeDisabled} aria-label={closeLabel??tr("ปิดหน้าต่าง")} onClick={onClose}><X size={20}/></button></header>{children}</div>
 </dialog>;
}
