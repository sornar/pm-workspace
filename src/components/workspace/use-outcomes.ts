'use client';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {OutcomePortfolioItem,OutcomePortfolioPage} from '@/domain/outcome-view';
import {api} from '@/lib/client';

type Scope={query:string;enabled:boolean;refreshKey:unknown;identityKey:unknown};
type Activation={scope:Scope;controller:AbortController|null};
type State={scope:Scope;activation:Activation|null;items:OutcomePortfolioItem[];total:number;cursor:string|null;loading:boolean;error:string;errorPage:'first'|'more'|null;firstPageConfirmed:boolean};
const blank=(scope:Scope,activation:Activation|null=null,loading=scope.enabled):State=>({scope,activation,items:[],total:0,cursor:null,loading,error:'',errorPage:null,firstPageConfirmed:false});
const sameScope=(a:Scope,b:Scope)=>Object.is(a.query,b.query)&&Object.is(a.enabled,b.enabled)&&Object.is(a.refreshKey,b.refreshKey)&&Object.is(a.identityKey,b.identityKey);
const useClientLayoutEffect=typeof window==='undefined'?useEffect:useLayoutEffect;

export function useOutcomes(query:string,enabled=true,refreshKey?:unknown,identityKey?:unknown){
 const scope=useMemo<Scope>(()=>({query,enabled,refreshKey,identityKey}),[query,enabled,refreshKey,identityKey]);
 const [state,setState]=useState<State>(()=>blank(scope));
 const current=useRef<State|null>(null);
 const active=useRef<Activation|null>(null);
 const reloadPending=useRef<Activation|null>(null);
 const publish=useCallback((value:State)=>{current.current=value;setState(value);},[]);

 const request=useCallback(async(activation:Activation,next:string|null,append:boolean)=>{
  if(active.current!==activation||!activation.scope.enabled)return;
  const target=activation.scope,previous=current.current;
  if(append&&(
   activation.controller||!previous||previous.activation!==activation||
   !previous.firstPageConfirmed||!next||previous.cursor!==next
  ))return;
  const controller=new AbortController(),old=activation.controller;
  activation.controller=controller;
  old?.abort();
  const valid=()=>active.current===activation&&activation.controller===controller&&!controller.signal.aborted;
  if(!valid()){controller.abort();return;}
  publish(append?{...previous!,loading:true,error:'',errorPage:null}:blank(target,activation,true));
  if(!valid()){controller.abort();return;}
  try{
   const params=new URLSearchParams(target.query);
   if(append&&next)params.set('cursor',next);
   const page=await api<OutcomePortfolioPage>('/api/outcomes?'+params,{signal:controller.signal});
   if(!valid())return;
   const base=current.current;
   if(!base||base.activation!==activation)return;
   const items=append?[...new Map([...base.items,...page.items].map(item=>[item.kpiId,item])).values()]:page.items;
   publish({...base,items,total:page.total,cursor:page.nextCursor,loading:false,error:'',errorPage:null,firstPageConfirmed:true});
  }catch(reason){
   if(!valid())return;
   const base=current.current;
   if(!base||base.activation!==activation)return;
   const message=reason instanceof Error&&reason.message.trim()?reason.message:'Could not load outcomes';
   publish({...base,loading:false,error:message,errorPage:append?'more':'first'});
  }finally{
   if(activation.controller===controller)activation.controller=null;
  }
 },[publish]);

 useClientLayoutEffect(()=>{
  const activation:Activation={scope,controller:null};
  active.current=activation;
  current.current=null;
  if(scope.enabled)void request(activation,null,false);
  else publish(blank(scope,activation,false));
  return()=>{
   if(active.current===activation){active.current=null;current.current=null;}
   const controller=activation.controller;
   activation.controller=null;
   controller?.abort();
  };
 },[scope,request,publish]);

 const visible=state.scope===scope?state:blank(scope);
 const bound=state.scope===scope?state.activation:null;
 const loadMore=()=>{const value=current.current;if(bound&&active.current===bound&&value?.activation===bound&&value.cursor&&!value.loading)void request(bound,value.cursor,true);};
 const retryFirst=()=>{const value=current.current;if(bound&&active.current===bound&&!bound.controller&&value?.activation===bound&&value.errorPage==='first'&&!value.loading)void request(bound,null,false);};
 const retryMore=()=>{const value=current.current;if(bound&&active.current===bound&&!bound.controller&&value?.activation===bound&&value.errorPage==='more'&&value.cursor&&!value.loading)void request(bound,value.cursor,true);};
 const reload=()=>{const activation=active.current;if(!activation||!activation.scope.enabled||!sameScope(activation.scope,scope)||reloadPending.current===activation)return;reloadPending.current=activation;queueMicrotask(()=>{if(reloadPending.current===activation)reloadPending.current=null;});void request(activation,null,false);};
 return {items:visible.items,total:visible.total,loading:visible.loading,error:visible.error,hasMore:Boolean(visible.cursor),loadMore,reload,retryFirst,retryMore,errorPage:visible.errorPage,firstPageConfirmed:visible.firstPageConfirmed};
}