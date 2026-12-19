'use client';
import {useI18n} from '@/lib/i18n/provider';
// Adapted from the user's supplied sidebar; layout, widths and animation intent retained.
import {cn} from '@/lib/utils';import Link from 'next/link';
import React,{useState,createContext,useContext,useEffect,useRef,useMemo} from 'react';
import {AnimatePresence,motion,useReducedMotion} from 'framer-motion';import {Menu,X} from 'lucide-react';
interface Links {label:string;href:string;icon:React.ReactNode;badge?:string;}
interface SidebarContextProps {open:boolean;setOpen:React.Dispatch<React.SetStateAction<boolean>>;animate:boolean;}
const SidebarContext=createContext<SidebarContextProps|undefined>(undefined);
export function useSidebar(){const context=useContext(SidebarContext);if(!context)throw new Error('useSidebar must be used within SidebarProvider');return context;}
export function SidebarProvider({children,open:openProp,setOpen:setOpenProp,animate=true}:{children:React.ReactNode;open?:boolean;setOpen?:React.Dispatch<React.SetStateAction<boolean>>;animate?:boolean}){
 const [openState,setOpenState]=useState(false);return <SidebarContext.Provider value={{open:openProp??openState,setOpen:setOpenProp??setOpenState,animate}}>{children}</SidebarContext.Provider>;
}
export function Sidebar(props:React.ComponentProps<typeof SidebarProvider>){
return <SidebarProvider {...props}/>;}
type BodyProps={className?:string;children:React.ReactNode;};
export function SidebarBody(props:BodyProps){
return <><DesktopSidebar {...props}/><MobileSidebar {...props}/></>;}
export function DesktopSidebar({className,children}:BodyProps){
 const {tr}=useI18n();const {animate}=useSidebar();
 const [expanded,setExpanded]=useState(false);const pointer=useRef(false),focused=useRef(false),closeTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const cancelClose=()=>{if(closeTimer.current){clearTimeout(closeTimer.current);closeTimer.current=null;}};
 const reconcile=()=>{cancelClose();if(pointer.current||focused.current)setExpanded(true);else closeTimer.current=setTimeout(()=>setExpanded(false),120);};
 useEffect(()=>()=>{if(closeTimer.current)clearTimeout(closeTimer.current);},[]);
 const context=useMemo(()=>({open:expanded,setOpen:setExpanded,animate}),[expanded,animate]);
 return <SidebarContext.Provider value={context}><aside aria-label={tr('เมนูหลัก')} data-expanded={!animate||expanded} data-animate={animate}
 className={cn('hidden md:flex md:flex-col flex-shrink-0 workspace-sidebar stable-sidebar',className)}
 onPointerEnter={()=>{pointer.current=true;reconcile();}} onPointerLeave={()=>{pointer.current=false;reconcile();}}
 onFocusCapture={()=>{focused.current=true;reconcile();}} onBlurCapture={e=>{focused.current=e.currentTarget.contains(e.relatedTarget as Node|null);reconcile();}}
 data-testid="desktop-sidebar"><div className="sidebar-content">{children}</div></aside></SidebarContext.Provider>;
}

export function MobileSidebar({className,children}:BodyProps){
 const {tr}=useI18n();

 const {open,setOpen}=useSidebar();const panel=useRef<HTMLDivElement>(null);const reduced=useReducedMotion();
 useEffect(()=>{
  if(!open||!window.matchMedia('(max-width: 767px)').matches)return;
  const previous=document.activeElement as HTMLElement|null;const overflow=document.body.style.overflow;document.body.style.overflow='hidden';
  panel.current?.querySelector<HTMLElement>('button,a')?.focus();return()=>{document.body.style.overflow=overflow;previous?.focus();};
 },[open]);
 function trap(e:React.KeyboardEvent){
  if(e.key==='Escape'){setOpen(false);return;}if(e.key!=='Tab')return;
  const nodes=Array.from(panel.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),[tabindex="0"]')??[]);const first=nodes[0],last=nodes.at(-1);
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
 }
 return <div className="h-12 px-4 py-4 flex flex-row md:hidden items-center justify-between bg-neutral-100 dark:bg-neutral-800 w-full mobile-topbar">
  <span className="mobile-brand"><span className="brand-mark" aria-hidden="true"/>PM Workspace</span><button className="icon-button" aria-label={tr("เปิดเมนู")} aria-expanded={open} onClick={()=>setOpen(true)}><Menu size={22}/></button>
  <AnimatePresence>{open&&<motion.div ref={panel} role="dialog" aria-modal="true" aria-label={tr("เมนูหลัก")} onKeyDown={trap}
   initial={{x:'-100%',opacity:0}} animate={{x:0,opacity:1}} exit={{x:'-100%',opacity:0}} transition={{duration:reduced?0:0.3,ease:'easeInOut'}}
   className={cn('fixed h-full w-full inset-0 bg-white dark:bg-neutral-900 p-10 z-[100] flex flex-col justify-between',className)}>
    <button className="absolute right-5 top-5 icon-button" aria-label={tr("ปิดเมนู")} onClick={()=>setOpen(false)}><X size={22}/></button>{children}
  </motion.div>}</AnimatePresence>
 </div>;
}
export function SidebarLink({link,className,...props}:{link:Links;className?:string}&Omit<React.ComponentProps<typeof Link>,'href'|'children'>){
 const {setOpen}=useSidebar();return <Link href={link.href} title={link.label}
  className={cn('flex items-center justify-start gap-2 group/sidebar py-2 sidebar-item',className)}
  {...props} onClick={e=>{props.onClick?.(e);if(window.matchMedia('(max-width: 767px)').matches)setOpen(false);}}>
  {link.icon}<span
   className="sidebar-reveal sidebar-label">{link.label}</span>{link.badge&&<span className="sidebar-reveal count-pill" aria-hidden="true">{link.badge}</span>}
 </Link>;
}
