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
 const weekStart=bangkokWeekStart(new Date());
 const [summary,setSummary]=useState<WeeklyFte['summary']>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 const retry=useCallback(()=>setAttempt(value=>value+1),[]);
 useEffect(()=>{
  const controller=new AbortController();
  setSummary(null);setLoading(true);setError('');
  api<NonNullable<WeeklyFte['summary']>>('/api/fte/summary?weekStart='+weekStart,{signal:controller.signal})
   .then(value=>{if(!controller.signal.aborted)setSummary(value);})
   .catch(reason=>{if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not load weekly hours');})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[weekStart,refreshKey,attempt]);
 return {weekStart,summary,loading,error,retry};
}
