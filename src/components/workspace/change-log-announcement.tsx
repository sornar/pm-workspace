'use client';
import {useEffect,useState} from 'react';
import {useRouter} from 'next/navigation';
import {Sparkles,X} from 'lucide-react';
import type {SessionInfo} from '@/domain/model';
import type {Announcement} from '@/domain/release-center';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import type {Mutate} from './shared';

// The sidebar and banner share only an in-flight request tied to this session.
// The acknowledgement lives on the server, separately for every member/version.
const requests=new WeakMap<SessionInfo,Promise<Announcement|null>>();
const refreshEvent='smartkpi-release-read';
function announcement(session:SessionInfo){
 const inFlight=requests.get(session);
 if(inFlight)return inFlight;
 const request=api<Announcement|null>('/api/changelog?latest=1').finally(()=>{
  if(requests.get(session)===request)requests.delete(session);
 });
 requests.set(session,request);
 return request;
}
function useAnnouncement(session:SessionInfo){
 const [current,setCurrent]=useState<{session:SessionInfo;note:Announcement|null}|null>(null);
 useEffect(()=>{
  let serial=0;
  function refresh(){
   if(document.visibilityState==='hidden')return;
   const generation=++serial;
   void announcement(session).then(note=>{
    if(generation===serial)setCurrent({session,note});
   }).catch(()=>{if(generation===serial)setCurrent(null);});
  }
  function acknowledge(){
   serial++;
   setCurrent(null);
  }
  refresh();
  window.addEventListener(refreshEvent,acknowledge);
  document.addEventListener('visibilitychange',refresh);
  return ()=>{
   serial++;
   window.removeEventListener(refreshEvent,acknowledge);
   document.removeEventListener('visibilitychange',refresh);
  };
 },[session]);
 return current?.session===session?current.note:null;
}
export function useNewRelease(session:SessionInfo):boolean{
 return Boolean(useAnnouncement(session));
}
export function WhatsNew({session,mutate,busy}:{session:SessionInfo;mutate:Mutate;busy:boolean}){
 const note=useAnnouncement(session),router=useRouter();
 const {language}=useI18n(),th=language==='th';
 async function dismiss(open:boolean){
  if(!note||busy)return;
  try{
   if(await mutate({type:'release.dismiss',release:note.version},undefined,{deferRefresh:true})){
    requests.delete(session);
    window.dispatchEvent(new Event(refreshEvent));
    if(open)router.push('/changelog');
   }
  }catch{/* The workspace shows failed writes and offers recovery. */}
 }
 if(!note)return null;
 return <aside className="change-announcement" aria-label={th?'มีอะไรใหม่':"What's new"}>
  <Sparkles aria-hidden="true" size={20}/>
  <div><strong>{th?'มีอะไรใหม่ในรุ่น':"What's new in"} {note.version}</strong><p>{note[language]}</p></div>
  <button className="button secondary small-button" disabled={busy} onClick={()=>void dismiss(true)}>{th?'ดูรายละเอียด':'View changes'}</button>
  <button className="icon-button" disabled={busy} aria-label={th?'ปิดประกาศรุ่นนี้':'Dismiss this release'} onClick={()=>void dismiss(false)}><X size={16}/></button>
 </aside>;
}
