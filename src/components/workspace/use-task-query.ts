'use client';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {Task} from '@/domain/model';
import type {TaskQueryPage} from '@/domain/task-query';
import {api} from '@/lib/client';

type QueryState={key:string|null;items:Task[];total:number;cursor:string|null;loading:boolean;error:string;hasLoadedPage:boolean;errorStage:'first'|'next'|null};
const emptyState=():QueryState=>({key:null,items:[],total:0,cursor:null,loading:false,error:'',hasLoadedPage:false,errorStage:null});

export function useTaskQuery({enabled,query,refreshKey}:{enabled:boolean;query:string;refreshKey:string}):{
 items:Task[];
 total:number;
 loading:boolean;
 error:string;
 hasLoadedPage:boolean;
 errorStage:'first'|'next'|null;
 hasMore:boolean;
 loadMore:()=>void;
 reset:()=>void;
}{
 const [state,setState]=useState<QueryState>(emptyState);
 const [revision,setRevision]=useState(0);
 const active=useRef<AbortController|null>(null);
 const key=JSON.stringify([query,refreshKey,revision]);
 const binding=useMemo(()=>({key,enabled}),[key,enabled]),currentBinding=useRef<typeof binding|null>(null),renderedState=useRef(state),resetPending=useRef(false);
 useLayoutEffect(()=>{currentBinding.current=binding;renderedState.current=state;return()=>{if(currentBinding.current===binding)currentBinding.current=null;};},[binding,state]);

 const run=useCallback(async(requestKey:string,cursorValue='',append=false)=>{
  active.current?.abort();
  const controller=new AbortController();
  active.current=controller;
  setState(previous=>{const keep=append&&previous.key===requestKey;return {key:requestKey,items:keep?previous.items:[],total:keep?previous.total:0,cursor:keep?previous.cursor:null,loading:true,error:'',hasLoadedPage:keep&&previous.hasLoadedPage,errorStage:null};});
  const suffix=cursorValue?`&cursor=${encodeURIComponent(cursorValue)}`:'';
  try{
   const page=await api<TaskQueryPage>(`/api/tasks?${query}${suffix}`,{signal:controller.signal});
   if(controller.signal.aborted||active.current!==controller)return;
   setState(previous=>previous.key!==requestKey?previous:{...previous,items:append?[...previous.items,...page.items]:page.items,total:page.total,cursor:page.nextCursor,loading:false,error:'',hasLoadedPage:true,errorStage:null});
  }catch(reason){
   if(!controller.signal.aborted&&active.current===controller)setState(previous=>previous.key!==requestKey?previous:{...previous,loading:false,error:reason instanceof Error&&reason.message.trim()?reason.message:'Could not load tasks',errorStage:append?'next':'first'});
  }finally{
   if(active.current===controller)active.current=null;
  }
 },[query]);

 useEffect(()=>{
  if(!enabled){active.current?.abort();active.current=null;setState(previous=>previous.key===null?previous:emptyState());return;}
  resetPending.current=false;
  void run(key);
  return()=>active.current?.abort();
 },[enabled,run,key]);

 const current=enabled&&state.key===key;
 return {
  items:current?state.items:[],total:current?state.total:0,loading:enabled&&(!current||state.loading),error:current?state.error:'',hasLoadedPage:current&&state.hasLoadedPage,errorStage:current?state.errorStage:null,hasMore:current&&Boolean(state.cursor),
  loadMore:()=>{if(current&&currentBinding.current===binding&&renderedState.current===state&&!resetPending.current&&state.cursor&&!state.loading&&!active.current)void run(key,state.cursor,true);},
  reset:()=>{if(!enabled||currentBinding.current!==binding||resetPending.current)return;resetPending.current=true;active.current?.abort();setRevision(value=>value+1);}
 };
}
