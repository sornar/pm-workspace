'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {Task} from '@/domain/model';
import type {TaskQueryPage} from '@/domain/task-query';
import {api} from '@/lib/client';

export function useTaskQuery({enabled,query,refreshKey}:{enabled:boolean;query:string;refreshKey:string}):{
 items:Task[];
 total:number;
 loading:boolean;
 error:string;
 hasMore:boolean;
 loadMore:()=>void;
 reset:()=>void;
}{
 const [items,setItems]=useState<Task[]>([]);
 const [total,setTotal]=useState(0);
 const [cursor,setCursor]=useState<string|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const active=useRef<AbortController|null>(null);

 const run=useCallback(async(cursorValue='',append=false)=>{
  active.current?.abort();
  const controller=new AbortController();
  active.current=controller;
  setLoading(true);
  setError('');
  if(!append){setItems([]);setTotal(0);setCursor(null);}
  const suffix=cursorValue?`&cursor=${encodeURIComponent(cursorValue)}`:'';
  try{
   const page=await api<TaskQueryPage>(`/api/tasks?${query}${suffix}`,{signal:controller.signal});
   if(controller.signal.aborted)return;
   setItems(old=>append?[...old,...page.items]:page.items);
   setTotal(page.total);
   setCursor(page.nextCursor);
  }catch(reason){
   if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not load tasks');
  }finally{
   if(!controller.signal.aborted)setLoading(false);
  }
 },[query]);

 useEffect(()=>{
  if(!enabled){active.current?.abort();return;}
  void run();
  return()=>active.current?.abort();
 },[enabled,run,revision,refreshKey]);

 return {
  items,total,loading,error,hasMore:Boolean(cursor),
  loadMore:()=>{if(cursor&&!loading)void run(cursor,true);},
  reset:()=>setRevision(value=>value+1)
 };
}
