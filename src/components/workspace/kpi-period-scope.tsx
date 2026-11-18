'use client';
import {createContext,useContext} from 'react';

export type KpiPeriodScope={ready:boolean;generation:number;fingerprint:string;isCurrent:()=>boolean};
const unavailable:KpiPeriodScope={ready:false,generation:-1,fingerprint:'',isCurrent:()=>false};
export const KpiPeriodScopeContext=createContext<KpiPeriodScope>(unavailable);
export const useKpiPeriodScope=()=>useContext(KpiPeriodScopeContext);
