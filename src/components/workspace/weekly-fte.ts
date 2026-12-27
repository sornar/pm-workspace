'use client';
import {useCallback,useState} from 'react';
import {bangkokWeekStart} from '@/domain/fte-calculations';
import type {FteProjectEffort} from '@/domain/fte-view';
import {api} from '@/lib/client';
import type {FteSummaryView} from './fte-capacity-board';
import {useScopedRead} from './use-scoped-read';

export interface WeeklyFte {
 weekStart:string;
 summary:(FteSummaryView&{projectEffort?:FteProjectEffort[]})|null;
 loading:boolean;
 error:string;
 denied:boolean;
 retry:()=>void;
}

export function useWeeklyFte(refreshKey:unknown):WeeklyFte {
 const weekStart=bangkokWeekStart(new Date());
 const read=useCallback((signal:AbortSignal)=>
  api<NonNullable<WeeklyFte['summary']>>('/api/fte/summary?weekStart='+weekStart,{signal}),[weekStart]);
 const {data:summary,loading,error,denied,retry}=useScopedRead(weekStart,read,refreshKey,'Could not load weekly hours');
 return {weekStart,summary,loading,error,denied,retry};
}

export interface AgendaReads extends WeeklyFte {
 verifyReadScope:(signal:AbortSignal)=>Promise<boolean>;
 agendaNeedsFreshRead:boolean;
 onAgendaDenied:()=>void;
}

export function useAgendaReads(refreshKey:unknown,verifyReadScope:AgendaReads['verifyReadScope']):AgendaReads {
 const weekly=useWeeklyFte(refreshKey);
 // Remember access loss outside the transient row and 3D room. Never
 // reuse the original dashboard totals in the agenda after a denial.
 const [invalid,setInvalid]=useState<{scope:unknown}>();
 const onAgendaDenied=useCallback(()=>setInvalid({scope:refreshKey}),[refreshKey]);
 return {...weekly,verifyReadScope,agendaNeedsFreshRead:!!invalid&&invalid.scope===refreshKey,onAgendaDenied};
}
