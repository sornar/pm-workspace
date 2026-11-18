import {act,useLayoutEffect} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {LinkedOutcomes} from '../../src/components/workspace/linked-outcomes';

type Scope={scopeIdentity:string;accessEpoch:number};
type Body={items:Array<{kpiId:number;kpi:{name:string};links:never[]}>;total:number;nextCursor:string|null};
type Call={url:string;aborted:boolean;settled:boolean};
export interface LinkedHarness {
 start():Promise<void>;
 change(patch:Partial<Scope>):Promise<string[]>;
 loadMore():Promise<void>;
 settle(index:number,body:Body):Promise<void>;
 calls():Call[];
 dispose():Promise<void>;
}
declare global {interface Window {__linkedOutcomes:LinkedHarness;IS_REACT_ACT_ENVIRONMENT:boolean}}

const originalFetch=window.fetch;
const records:Array<{url:string;signal:AbortSignal|null;settled:boolean;promise:Promise<Response>;resolve:(response:Response)=>void;reject:(error:Error)=>void}>=[];
window.fetch=(input:RequestInfo|URL,init?:RequestInit):Promise<Response>=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(!url.startsWith('/api/outcomes?'))return Promise.reject(new Error('Unexpected fetch: '+url));
 let resolve!:(response:Response)=>void,reject!:(error:Error)=>void;
 const promise=new Promise<Response>((yes,no)=>{resolve=yes;reject=no;});
 records.push({url,signal:init?.signal??null,settled:false,promise,resolve,reject});
 // Intentionally ignore abort; the test controls completion.
 return promise;
};
window.IS_REACT_ACT_ENVIRONMENT=true;
const host=document.createElement('div');
document.body.appendChild(host);
let root:Root|null=null;
let scope:Scope={scopeIdentity:'actor-1',accessEpoch:1};
const snapshots:string[][]=[];

function Probe({value}:{value:Scope}){
 useLayoutEffect(()=>{
  snapshots.push(Array.from(host.querySelectorAll('.outcome-link-list li'),node=>node.textContent??''));
 },[value.scopeIdentity,value.accessEpoch]);
 return <LinkedOutcomes targetKind="task" targetId="task-1" canManage={false} busy={false}
  mutate={async()=>null} scopeToken="constant-token" scopeIdentity={value.scopeIdentity} accessEpoch={value.accessEpoch}/>;
}
function render(){
 if(!root)throw new Error('Harness is not mounted');
 root.render(<Probe value={scope}/>);
}
const harness:LinkedHarness={
 async start(){if(root)throw new Error('Already mounted');root=createRoot(host);await act(async()=>{render();});},
 async change(patch){
  const before=snapshots.length;
  scope={...scope,...patch};
  await act(async()=>{render();});
  if(snapshots.length===before)throw new Error('Scope commit was not observed');
  return snapshots[before];
 },
 async loadMore(){
  const button=host.querySelector<HTMLButtonElement>('button[aria-disabled]');
  if(!button)throw new Error('Load-more button not found');
  await act(async()=>{button.click();});
 },
 async settle(index,body){
  const record=records[index];
  if(!record||record.settled)throw new Error('Invalid or settled request: '+index);
  record.settled=true;
  await act(async()=>{
   record.resolve(new Response(JSON.stringify(body),{status:200,headers:{'Content-Type':'application/json'}}));
   await record.promise;
   await Promise.resolve();
  });
 },
 calls(){return records.map(record=>({url:record.url,aborted:Boolean(record.signal?.aborted),settled:record.settled}));},
 async dispose(){
  if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});}
  await act(async()=>{
   for(const record of records)if(!record.settled){record.settled=true;record.reject(new Error('Harness disposed'));}
   await Promise.allSettled(records.map(record=>record.promise));
  });
  window.fetch=originalFetch;host.remove();Reflect.deleteProperty(window,'__linkedOutcomes');
 }
};
window.__linkedOutcomes=harness;
