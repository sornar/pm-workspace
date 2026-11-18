'use client';
import {useEffect,useRef,useState} from 'react';

export function useDraftRecovery<T>({draftKey,fields,setFields,dirty,version,validate,enabled=true}:{draftKey:string;fields:T;setFields:(value:T)=>void;dirty:boolean;version:number|null|undefined;validate:(value:unknown)=>value is T;enabled?:boolean}){
 const [readyKey,setReadyKey]=useState<string|null>(null),[restored,setRestored]=useState(false),[olderDraft,setOlderDraft]=useState<T|null>(null);
 const [invalidDraft,setInvalidDraft]=useState(false),[storageError,setStorageError]=useState(false);
 const finished=useRef(false);
 const initializedKey=useRef<string|null>(null);
 // The recovery snapshot is read only when the actor/entity key changes; server versions never auto-merge.
 const restoreInputs=useRef({enabled,setFields,validate,version});
 restoreInputs.current={enabled,setFields,validate,version};
 const clearDraft=()=>{try{sessionStorage.removeItem(draftKey);setStorageError(false);return true;}catch{setStorageError(true);return false;}};
 useEffect(()=>{
  // React Activity can suspend and re-run effects without discarding newer in-memory edits.
  if(initializedKey.current===draftKey)return;
  initializedKey.current=draftKey;
  const {enabled,setFields,validate,version}=restoreInputs.current;
  finished.current=false;setRestored(false);setOlderDraft(null);setInvalidDraft(false);setStorageError(false);
  try{
   const raw=sessionStorage.getItem(draftKey);
   if(raw!==null){
    try{
     const saved:unknown=JSON.parse(raw);
     if(!saved||typeof saved!=='object'||!('fields' in saved)||!('version' in saved)||!validate(saved.fields)||!(saved.version===null||(Number.isSafeInteger(saved.version)&&Number(saved.version)>=0)))setInvalidDraft(true);
     else if(enabled&&saved.version===(version??null)){setFields(saved.fields);setRestored(true);}
     else setOlderDraft(saved.fields);
    }catch{setInvalidDraft(true);}
   }
  }catch{setStorageError(true);}
  setReadyKey(draftKey);
  // Entity editors are keyed by workspace/account/entity. Server changes never auto-merge.
 },[draftKey]);
 useEffect(()=>{
  if(readyKey!==draftKey||finished.current||olderDraft||invalidDraft||!enabled)return;
  try{if(dirty)sessionStorage.setItem(draftKey,JSON.stringify({fields,version:version??null}));else sessionStorage.removeItem(draftKey);setStorageError(false);}catch{setStorageError(true);}
 },[readyKey,dirty,fields,version,draftKey,olderDraft,invalidDraft,enabled]);
 useEffect(()=>{
  if(!dirty||!enabled)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[dirty,enabled]);
 const useOlderDraft=()=>{if(enabled&&olderDraft){setFields(olderDraft);setOlderDraft(null);setRestored(true);}};
 const discardOlderDraft=()=>{if(clearDraft()){setOlderDraft(null);setInvalidDraft(false);}};
 const finishDraft=()=>{finished.current=true;clearDraft();};
 return {restored,olderDraft,invalidDraft,storageError,useOlderDraft,discardOlderDraft,finishDraft};
}
