import {act,StrictMode,useLayoutEffect} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {useTaskQuery} from '../../src/components/workspace/use-task-query';

type Inputs={query:string;refreshKey:string;enabled:boolean};
type Frame=Inputs&{items:string[];total:number;loading:boolean;error:string;hasMore:boolean;hasLoadedPage:boolean;errorStage:'first'|'next'|null};
type Reply={items:Array<{id:string}>;total:number;nextCursor:string|null};
type Harness={start():Promise<void>;set(patch:Partial<Inputs>):Promise<void>;reply(index:number,reply:Reply,status?:number):Promise<void>;reject(index:number):Promise<void>;more():Promise<void>;moreTwice():Promise<void>;captureMore():void;runCapturedMore():Promise<void>;retry():Promise<void>;resetThenMore():Promise<void>;strict():Promise<void>;detach():Promise<void>;frames():Frame[];requests():string[];dispose():Promise<void>};
declare global {interface Window {__taskQueryIdentity:Harness;IS_REACT_ACT_ENVIRONMENT:boolean}}

const host=document.createElement('div');document.body.appendChild(host);window.IS_REACT_ACT_ENVIRONMENT=true;
const previousFetch=window.fetch,requests:Array<{url:string;resolve:(response:Response)=>void;reject:(error:Error)=>void}>=[],frames:Frame[]=[];
window.fetch=(input)=>{const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;if(!url.startsWith('/api/tasks?'))throw Error('Unexpected network request');return new Promise((resolve,reject)=>requests.push({url,resolve,reject}));};
let root:Root|null=null,inputs:Inputs={query:'search=alpha',refreshKey:'r1',enabled:true},controls:ReturnType<typeof useTaskQuery>|null=null,strict=false,capturedMore:(()=>void)|null=null;
function Subject(props:Inputs){const result=useTaskQuery(props);useLayoutEffect(()=>{controls=result;frames.push({...props,items:result.items.map(row=>row.id),total:result.total,loading:result.loading,error:result.error,hasMore:result.hasMore,hasLoadedPage:result.hasLoadedPage,errorStage:result.errorStage});});return <div data-testid="result">{JSON.stringify({items:result.items.map(row=>row.id),total:result.total,loading:result.loading,error:result.error,hasMore:result.hasMore,hasLoadedPage:result.hasLoadedPage,errorStage:result.errorStage})}</div>;}
function render(){if(!root)throw Error('Not mounted');root.render(strict?<StrictMode><Subject {...inputs}/></StrictMode>:<Subject {...inputs}/>);}
window.__taskQueryIdentity={
 async start(){if(root)throw Error('Already mounted');root=createRoot(host);await act(async()=>render());},
 async set(patch){inputs={...inputs,...patch};await act(async()=>render());},
 async reply(index,reply,status=200){const request=requests[index];if(!request)throw Error('Missing request');await act(async()=>request.resolve(new Response(JSON.stringify(status===200?reply:{error:{code:'SYNTHETIC',message:'Synthetic failure'}}),{status,headers:{'content-type':'application/json'}})));},
 async reject(index){const request=requests[index];if(!request)throw Error('Missing request');await act(async()=>request.reject(Error('Synthetic transport failure')));},
 async more(){if(!controls)throw Error('Not mounted');await act(async()=>controls!.loadMore());},
 async moreTwice(){if(!controls)throw Error('Not mounted');await act(async()=>{controls!.loadMore();controls!.loadMore();});},
 captureMore(){if(!controls)throw Error('Not mounted');capturedMore=controls.loadMore;},
 async runCapturedMore(){if(!capturedMore)throw Error('No captured action');await act(async()=>capturedMore!());},
 async retry(){if(!controls)throw Error('Not mounted');await act(async()=>controls!.reset());},
 async resetThenMore(){if(!controls)throw Error('Not mounted');await act(async()=>{controls!.reset();controls!.loadMore();});},
 async strict(){if(!root)throw Error('Not mounted');const previous=root;await act(async()=>previous.unmount());root=createRoot(host);strict=true;await act(async()=>render());},
 async detach(){if(root){const previous=root;root=null;await act(async()=>previous.unmount());}},
 frames(){return frames.map(frame=>({...frame,items:[...frame.items]}));},requests(){return requests.map(request=>request.url);},
 async dispose(){if(root){const mounted=root;root=null;await act(async()=>mounted.unmount());}window.fetch=previousFetch;host.remove();Reflect.deleteProperty(window,'__taskQueryIdentity');}
};
