'use client';
import {useCallback,useEffect,useState} from 'react';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import type {FteProjectEffort} from '@/domain/fte-view';
import {api} from '@/lib/client';
import type {FteSummaryView} from './fte-capacity-board';

export interface WeeklyFte {
 weekStart:string;
 summary:(FteSummaryView&{projectEffort?:FteProjectEffort[]})|null;
 loading:boolean;
 error:string;
 retry:()=>void;
}

export function useWeeklyFte(refreshKey:unknown):WeeklyFte {
 const [weekStart,setWeekStart]=useState(()=>bangkokWeekStart(new Date()));
 const [result,setResult]=useState<{weekStart:string;refreshKey:unknown;attempt:number;summary:WeeklyFte['summary'];error:string}|null>(null),[attempt,setAttempt]=useState(0);
 const retry=useCallback(()=>setAttempt(value=>value+1),[]);
 useEffect(()=>{
  let timer:number;
  const check=()=>{
   window.clearTimeout(timer);
   const now=Date.now(),current=bangkokWeekStart(new Date(now));
   setWeekStart(current);
   const next=Date.parse(`${current}T00:00:00+07:00`)+7*24*60*60*1000;
   timer=window.setTimeout(check,Math.max(20,next-now+20));
  };
  check();window.addEventListener('focus',check);document.addEventListener('visibilitychange',check);
  return()=>{window.clearTimeout(timer);window.removeEventListener('focus',check);document.removeEventListener('visibilitychange',check);};
 },[]);
 useEffect(()=>{
  const controller=new AbortController();
  api<NonNullable<WeeklyFte['summary']>>('/api/fte/summary?weekStart='+weekStart,{signal:controller.signal})
   .then(value=>{if(value.weekStart!==weekStart)throw Error('Weekly hours returned for a different week');if(!controller.signal.aborted)setResult({weekStart,refreshKey,attempt,summary:value,error:''});})
   .catch(reason=>{if(!controller.signal.aborted)setResult({weekStart,refreshKey,attempt,summary:null,error:reason instanceof Error?reason.message:'Could not load weekly hours'});});
  return()=>controller.abort();
 },[weekStart,refreshKey,attempt]);
 const current=!!result&&result.weekStart===weekStart&&Object.is(result.refreshKey,refreshKey)&&result.attempt===attempt;
 return {weekStart,summary:current?result.summary:null,loading:!current,error:current?result.error:'',retry};
}
