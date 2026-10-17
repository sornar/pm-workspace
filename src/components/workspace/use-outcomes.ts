'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {OutcomePortfolioItem,OutcomePortfolioPage} from '@/domain/outcome-view';
import {api} from '@/lib/client';

/** One abortable narrow read path for initial loads, filter changes, retries and pages. */
export function useOutcomes(query:string,enabled=true,refreshKey?:unknown){
 const [items,setItems]=useState<OutcomePortfolioItem[]>([]),[total,setTotal]=useState(0),[cursor,setCursor]=useState<string|null>(null),[loading,setLoading]=useState(enabled),[error,setError]=useState(''),[revision,setRevision]=useState(0);
 const active=useRef<AbortController|null>(null);
 const load=useCallback(async(next='',append=false)=>{
  active.current?.abort();const controller=new AbortController();active.current=controller;
  setLoading(true);setError('');if(!append){setItems([]);setTotal(0);setCursor(null);}
  const params=new URLSearchParams(query);if(next)params.set('cursor',next);
  try{
   const page=await api<OutcomePortfolioPage>('/api/outcomes?'+params,{signal:controller.signal});
   if(controller.signal.aborted)return;
   setItems(old=>append?[...new Map([...old,...page.items].map(item=>[item.kpiId,item])).values()]:page.items);
   setTotal(page.total);setCursor(page.nextCursor);
  }catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not load outcomes');}
  finally{if(!controller.signal.aborted)setLoading(false);}
 },[query]);
 useEffect(()=>{if(!enabled){active.current?.abort();return;}void load();return()=>active.current?.abort();},[enabled,load,revision,refreshKey]);
 return {items,total,loading,error,hasMore:Boolean(cursor),loadMore:()=>{if(enabled&&cursor&&!loading)void load(cursor,true);},reload:()=>setRevision(value=>value+1)};
}
