import {Activity,act,useLayoutEffect} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {useOutcomes} from '../../src/components/workspace/use-outcomes';

type Action='reload'|'loadMore'|'retryFirst'|'retryMore';
type Result={items:Array<{kpiId:number}>;total:number;loading:boolean;error:string;errorPage?:'first'|'more'|null;firstPageConfirmed?:boolean;hasMore:boolean;reload:()=>void;loadMore:()=>void;retryFirst?:()=>void;retryMore?:()=>void};
type Props={query:string;enabled:boolean;refreshKey:string;identityKey:string;hidden:boolean};
type Call={url:string;aborted:boolean;settled:boolean};
type Body={items:Array<{kpiId:number}>;total:number;nextCursor:string|null};
export interface Harness {
 start():Promise<void>;
 set(patch:Partial<Props>):Promise<void>;
 capture(name:string,action:Action):void;
 invoke(name:string,times?:number):Promise<void>;
 fire(action:Action,times?:number):Promise<void>;
 settle(index:number,outcome:{body:Body}|{error:string}):Promise<void>;
 calls():Call[];
 state():{ids:number[];total:number;loading:boolean;error:string;errorPage:string|null;firstPageConfirmed:boolean|null;hasMore:boolean}|null;
 unmount():Promise<void>;
 dispose():Promise<void>;
}
declare global {interface Window {__outcomes:Harness; IS_REACT_ACT_ENVIRONMENT:boolean}}

// The cast permits this harness to compile against both the current three-argument
// hook and the proposed four-argument API. It does not replace the source hook.
const actualHook=useOutcomes as unknown as (query:string,enabled:boolean,refreshKey:string,identityKey:string)=>Result;
const originalFetch=window.fetch;
const records:Array<{url:string;signal:AbortSignal|null;settled:boolean;promise:Promise<Response>;resolve:(value:Response)=>void;reject:(reason:Error)=>void}>=[];
window.fetch=(input:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(!url.startsWith('/api/outcomes?'))return Promise.reject(new Error('Unexpected fetch: '+url));
 let resolve!:(value:Response)=>void,reject!:(reason:Error)=>void;
 const promise=new Promise<Response>((yes,no)=>{resolve=yes;reject=no;});
 records.push({url,signal:init?.signal??null,settled:false,promise,resolve,reject});
 // Deliberately do not listen to abort: Playwright controls every completion.
 return promise;
};
window.IS_REACT_ACT_ENVIRONMENT=true;
const host=document.createElement('div');document.body.appendChild(host);
let root:Root|null=null,latest:Result|null=null;
let props:Props={query:'search=A',enabled:true,refreshKey:'refresh-1',identityKey:'actor-1',hidden:false};
const saved=new Map<string,()=>void>();
function Probe({value}:{value:Props}){
 const result=actualHook(value.query,value.enabled,value.refreshKey,value.identityKey);
 useLayoutEffect(()=>{latest=result;});
 return null;
}
function render(){
 if(!root)throw new Error('Harness is not mounted');
 root.render(<Activity mode={props.hidden?'hidden':'visible'}><Probe value={props}/></Activity>);
}
function actionOf(action:Action):()=>void {
 const fn=latest?.[action];
 if(typeof fn!=='function')throw new Error('Source hook does not expose '+action);
 return fn;
}
const harness:Harness={
 async start(){if(root)throw new Error('Already mounted');root=createRoot(host);await act(async()=>{render();});},
 async set(patch){props={...props,...patch};await act(async()=>{render();});},
 capture(name,action){saved.set(name,actionOf(action));},
 async invoke(name,times=1){const fn=saved.get(name);if(!fn)throw new Error('Unknown callback: '+name);await act(async()=>{for(let i=0;i<times;i++)fn();});},
 async fire(action,times=1){const fn=actionOf(action);await act(async()=>{for(let i=0;i<times;i++)fn();});},
 async settle(index,outcome){
  const record=records[index];if(!record||record.settled)throw new Error('Invalid or settled request: '+index);
  record.settled=true;
  await act(async()=>{
   if('error' in outcome)record.reject(new Error(outcome.error));
   else record.resolve(new Response(JSON.stringify(outcome.body),{status:200,headers:{'Content-Type':'application/json'}}));
   await record.promise.catch(()=>undefined);
   await Promise.resolve();
  });
 },
 calls(){return records.map(r=>({url:r.url,aborted:Boolean(r.signal?.aborted),settled:r.settled}));},
 state(){return latest?{ids:latest.items.map(item=>item.kpiId),total:latest.total,loading:latest.loading,error:latest.error,errorPage:latest.errorPage??null,firstPageConfirmed:latest.firstPageConfirmed??null,hasMore:latest.hasMore}:null;},
 async unmount(){if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});latest=null;}},
 async dispose(){
  await harness.unmount();
  await act(async()=>{for(const r of records)if(!r.settled){r.settled=true;r.reject(new Error('Harness disposed'));}await Promise.allSettled(records.map(r=>r.promise));});
  window.fetch=originalFetch;host.remove();saved.clear();Reflect.deleteProperty(window,'__outcomes');
 }
};
window.__outcomes=harness;
