'use client';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {SessionInfo} from '@/domain/model';
import type {BauCommand,BauEnvelope,BauWriteResult} from '@/domain/bau-envelope';
import {createBauRecovery,bauRecoveryKey} from '@/lib/recurring-bau-recovery';
import {getRecurringBauOutcome,sendRecurringBauCommand} from '@/lib/recurring-bau-client';
import {useScopedRead} from './use-scoped-read';

export const BAU_JOURNAL_EVENT='pm-bau-journal-changed',BAU_RESULT_EVENT='pm-bau-result-changed';
export function useBauRead<T>(key:string,reader:((signal:AbortSignal)=>Promise<T>)|null,refresh:unknown){
 return useScopedRead(JSON.stringify([key,refresh]),reader,undefined,'BAU data is unavailable.');
}
export function useBauRefresh(external:unknown){
 const [revision,setRevision]=useState(0);
 const refresh=useCallback(()=>setRevision(value=>value+1),[]);
 useEffect(()=>{window.addEventListener(BAU_RESULT_EVENT,refresh);return()=>window.removeEventListener(BAU_RESULT_EVENT,refresh);},[refresh]);
 return {revision:JSON.stringify([external,revision]),refresh};
}

/** A mounted scope owns UI effects; the durable journal remains tied to the original actor/workspace. */
export function useBauWriter(session:SessionInfo,scopeStamp:string){
 const key=bauRecoveryKey(session.workspaceId??session.mode,session.actor.id);
 const owner=useRef({alive:false,key,scopeStamp});owner.current.key=key;owner.current.scopeStamp=scopeStamp;
 const inFlight=useRef(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [pending,setPending]=useState<BauEnvelope|null>(null),[storageError,setStorageError]=useState(''),[locks,setLocks]=useState(false);
 useEffect(()=>{const currentOwner=owner.current;currentOwner.alive=true;setLocks(Boolean(navigator.locks));return()=>{currentOwner.alive=false;};},[]);
 const create=useCallback(()=>{
  const capturedKey=key,capturedScope=scopeStamp;
  const announce=()=>window.dispatchEvent(new Event(BAU_JOURNAL_EVENT));
  return createBauRecovery({key,owns:()=>owner.current.alive&&owner.current.key===capturedKey&&owner.current.scopeStamp===capturedScope,
   storage:{getItem:name=>localStorage.getItem(name),setItem:(name,value)=>{localStorage.setItem(name,value);announce();},removeItem:name=>{localStorage.removeItem(name);announce();}},
   lock:navigator.locks?function<T>(name:string,work:()=>Promise<T>):Promise<T>{
    return new Promise<T>((resolve,reject)=>{void navigator.locks.request(name,work).then(resolve,reject);});
   }:undefined,send:sendRecurringBauCommand,outcome:getRecurringBauOutcome});
 },[key,scopeStamp]);
 const inspect=useCallback(()=>{
  try{setPending(create().pending());setStorageError('');}
  catch(cause){setPending(null);setStorageError(cause instanceof Error?cause.message:'Pending BAU storage is unavailable.');}
 },[create]);
 useEffect(()=>{
  inspect();const onStorage=(event:StorageEvent)=>{if(event.key===null||event.key===key)inspect();};
  window.addEventListener('storage',onStorage);window.addEventListener(BAU_JOURNAL_EVENT,inspect);
  return()=>{window.removeEventListener('storage',onStorage);window.removeEventListener(BAU_JOURNAL_EVENT,inspect);};
 },[inspect,key]);
 const execute=useCallback(async(kind:'write'|'check'|'retry',command?:BauCommand):Promise<BauWriteResult|null>=>{
  if(inFlight.current)return null;
  inFlight.current=true;setBusy(true);setError('');setMessage('');
  const capturedKey=key,capturedScope=scopeStamp;
  const current=()=>owner.current.alive&&owner.current.key===capturedKey&&owner.current.scopeStamp===capturedScope;
  try{
   const recovery=create();let result:BauWriteResult;
   if(kind==='write'){
    if(!command)throw Error('A BAU command is required.');
    result=await recovery.write({requestId:crypto.randomUUID(),command},session.csrf);
   }else if(kind==='check'){
    const outcome=await recovery.check();
    if(outcome.status==='unfinished'){if(current())setMessage('unfinished');return null;}
    result=outcome.result;
   }else result=await recovery.retry(session.csrf);
   if(!current())return null;
   setMessage(kind==='write'?'saved':'confirmed');window.dispatchEvent(new Event(BAU_RESULT_EVENT));return result;
  }catch(cause){if(current())setError(cause instanceof Error?cause.message:'BAU write outcome is not confirmed.');return null;}
  finally{inFlight.current=false;if(current()){setBusy(false);inspect();}}
 },[create,inspect,key,scopeStamp,session.csrf]);
 return useMemo(()=>({busy,error,message,pending,storageError,locks,blocked:busy||!locks||Boolean(pending)||Boolean(storageError),
  write:(command:BauCommand)=>execute('write',command),check:()=>execute('check'),retry:()=>execute('retry'),clearError:()=>setError('')}),
 [busy,error,message,pending,storageError,locks,execute]);
}

/** Protect local drafts on links, browser navigation and Escape; no autosave or write-on-unload. */
export function useBauDraftGuard(dirty:boolean,busy:boolean,message:string){
 const state=useRef({dirty,busy,message});state.current={dirty,busy,message};
 const allowClose=useCallback(()=>!state.current.busy&&(!state.current.dirty||window.confirm(state.current.message)),[]);
 useEffect(()=>{
  const unload=(event:BeforeUnloadEvent)=>{if(state.current.dirty||state.current.busy){event.preventDefault();event.returnValue='';}};
  const click=(event:MouseEvent)=>{
   const target=event.target instanceof Element?event.target.closest('a[href]'):null;
   if(!target||event.defaultPrevented||!(state.current.dirty||state.current.busy))return;
   if(!allowClose()){event.preventDefault();event.stopPropagation();}
  };
  window.addEventListener('beforeunload',unload);document.addEventListener('click',click,true);
  return()=>{window.removeEventListener('beforeunload',unload);document.removeEventListener('click',click,true);};
 },[allowClose]);
 return allowClose;
}
