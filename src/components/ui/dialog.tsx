'use client';
import {useI18n} from '@/lib/i18n/provider';
import {useEffect,useRef,type ReactNode} from 'react';import {X} from 'lucide-react';
export function Dialog({title,children,onClose,wide=false,drawer=false,closeDisabled=false,closeLabel}:{title:string;children:ReactNode;onClose:()=>void;wide?:boolean;drawer?:boolean;closeDisabled?:boolean;closeLabel?:string}){
 const {tr}=useI18n();

 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const dialog=ref.current,previous=document.activeElement instanceof HTMLElement?document.activeElement:null;const overflow=document.body.style.overflow;document.body.style.overflow='hidden';if(dialog&&!dialog.open){dialog.showModal();dialog.querySelector<HTMLElement>('form input:not(:disabled):not([type="hidden"]), form textarea:not(:disabled), form select:not(:disabled)')?.focus({preventScroll:true});}return()=>{if(dialog?.open)dialog.close();document.body.style.overflow=overflow;requestAnimationFrame(()=>{if(previous?.isConnected)previous.focus();});};},[]);
 return <dialog ref={ref} className={`app-dialog ${wide?'wide':''} ${drawer?'drawer':''}`} aria-label={title} onCancel={e=>{e.preventDefault();if(!closeDisabled)onClose();}} onClick={e=>{if(e.target===e.currentTarget&&!closeDisabled)onClose();}}>
  <div className="dialog-surface"><header className="dialog-header"><h2>{title}</h2><button type="button" className="icon-button" disabled={closeDisabled} aria-label={closeLabel??tr("ปิดหน้าต่าง")} onClick={onClose}><X size={20}/></button></header>{children}</div>
 </dialog>;
}
