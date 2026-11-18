'use client';
import {useEffect,useRef,useState} from 'react';
import type {KpiPeriodScope} from './kpi-period-scope';
import type {PeriodDraftFields,PeriodDraftLease,PeriodDraftMemory,PeriodDraftOwner} from './kpi-period-draft-memory';

type State<T extends PeriodDraftFields>={lease:PeriodDraftLease|null;binding:string;generation:number;fields:T;revision:number|null;dirty:boolean;unavailable:boolean};

/** A lease belongs to this mount and the exact verified editor context. */
export function useKpiPeriodDraft<T extends PeriodDraftFields>({memory,owner,period,form,binding,scope,initial}:{memory:PeriodDraftMemory;owner:PeriodDraftOwner;period:string;form:string;binding:string;scope:KpiPeriodScope;initial:T}){
 const initialKey=JSON.stringify(initial),latest=useRef<T>(initial),[round,setRound]=useState(0);
 const [state,setState]=useState<State<T>>(()=>({lease:null,binding,generation:scope.generation,fields:initial,revision:null,dirty:false,unavailable:false}));
 useEffect(()=>{
  if(!scope.ready||!scope.isCurrent())return;
  const lease=memory.acquire(owner,period,form,binding,()=>scope.ready&&scope.isCurrent());
  if(!lease){setState({lease:null,binding,generation:scope.generation,fields:initial,revision:null,dirty:false,unavailable:true});return;}
  const saved=memory.read(lease),fields=saved?.fields??initial;
  const keys=Object.keys(initial).sort(),storedKeys=Object.keys(fields).sort();
  if(keys.length!==storedKeys.length||keys.some((key,index)=>key!==storedKeys[index]||typeof initial[key]!==typeof fields[key])){
   memory.release(lease);setState({lease:null,binding,generation:scope.generation,fields:initial,revision:null,dirty:false,unavailable:true});return;
  }
  const next={...fields} as T;latest.current=next;
  setState({lease,binding,generation:scope.generation,fields:next,revision:saved?.revision??null,dirty:!!saved,unavailable:false});
  return()=>memory.release(lease);
 // Binding and initialKey capture the authoritative values; the scope generation fences old closures.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[memory,owner.workspaceId,owner.actorId,period,form,binding,scope.ready,scope.generation,initialKey,round]);
 const ready=scope.ready&&scope.isCurrent()&&!!state.lease&&state.binding===binding&&state.generation===scope.generation;
 const mutate=(transform:(current:Readonly<T>)=>Partial<T>)=>{
  if(!ready||!state.lease)return false;
  const patch=transform({...latest.current});
  for(const [key,value] of Object.entries(patch))if(!Object.hasOwn(initial,key)||typeof initial[key]!==typeof value)return false;
  const fields={...latest.current,...patch},revision=memory.capture(state.lease,fields);
  if(revision===null)return false;
  latest.current=fields;setState({...state,fields,revision,dirty:true});return true;
 };
 const updateMany=(patch:Partial<T>)=>mutate(()=>patch);
 const update=<K extends keyof T>(key:K,value:T[K])=>{const patch={} as Partial<T>;patch[key]=value;return updateMany(patch);};
 const discard=(revision?:number)=>{
  if(!ready||!state.lease||!memory.discard(state.lease,revision))return false;
  latest.current=initial;setState({...state,lease:null,fields:initial,revision:null,dirty:false});setRound(value=>value+1);return true;
 };
 const isRevision=()=>ready&&!!state.lease&&memory.isRevision(state.lease,state.revision??0);
 return {ready,unavailable:state.unavailable&&state.binding===binding&&state.generation===scope.generation,fields:state.fields,dirty:state.dirty,revision:state.revision,update,updateMany,mutate,discard,isRevision};
}
