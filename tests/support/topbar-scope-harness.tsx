import {act,type ComponentType} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {GlobalSearch} from '../../src/components/workspace/global-search';
import {Notifications} from '../../src/components/workspace/notifications';
import {LanguageProvider,LanguageToggle} from '../../src/lib/i18n/provider';
import type {TopbarScope} from '../../src/components/workspace/topbar-scope';
import type {SessionInfo} from '../../src/domain/model';
import type {Mutate} from '../../src/components/workspace/shared';

type Reply={id:number;url:string;resolve:(response:Response)=>void};
type TestApi={start(mode:'search'|'notifications'):Promise<void>;pending(commit?:boolean):Promise<void>;
 fail():Promise<void>;ready():Promise<void>;replace():Promise<void>;changeOwner(owner:string):Promise<void>;newEpoch():Promise<void>;
 requests():{id:number;url:string}[];reply(id:number,body:unknown,status?:number):Promise<void>;
 mutationMode(mode:'resolve'|'reject'|'empty'|'null'|'hold'):void;settleMutation(success:boolean):Promise<void>;
 commands:unknown[];navigations:string[];retries():number;dispose():Promise<void>};
declare global {interface Window {__topbarScope:TestApi;IS_REACT_ACT_ENVIRONMENT:boolean}}
const host=document.createElement('div');document.body.appendChild(host);
const previousFetch=window.fetch;
let root:Root|null=null,mode:'search'|'notifications'='search',owner='synthetic-a',epoch=1,generation=1,valid=true,refreshing=false,retryCount=0,nextRequest=0;
const pendingReplies:Reply[]=[],commands:unknown[]=[],navigations:string[]=[];
let mutationBehavior:'resolve'|'reject'|'empty'|'null'|'hold'='resolve';
const pendingMutations:Array<{resolve:()=>void;reject:()=>void}>=[];
window.IS_REACT_ACT_ENVIRONMENT=true;
window.fetch=(input)=>new Promise<Response>((resolve,reject)=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(!url.startsWith('/api/search?')&&!url.startsWith('/api/notifications?')){reject(Error('Unexpected synthetic request'));return;}
 pendingReplies.push({id:++nextRequest,url,resolve});
});
const mutate:Mutate=async(command,_id,options)=>{
 if(options?.scopeGuard&&!options.scopeGuard())throw Error('Synthetic guard rejected command');
 commands.push(structuredClone(command));
 if(mutationBehavior==='reject')throw Error('Synthetic mark failure');
 if(mutationBehavior==='empty')throw Error('');
 if(mutationBehavior==='null')return null;
 if(mutationBehavior==='hold')await new Promise<void>((resolve,reject)=>{pendingMutations.push({resolve,reject:()=>reject(Error('Synthetic held failure'))});});
 return {id:'synthetic',version:2};
};
function render(){
 if(!root)throw Error('Not mounted');const capturedOwner=owner,capturedEpoch=epoch,capturedGeneration=generation,capturedValid=valid;
 const scope:TopbarScope={token:valid?JSON.stringify([owner,epoch,generation]):null,ready:valid,refreshing,
  isCurrent:()=>capturedValid&&valid&&owner===capturedOwner&&epoch===capturedEpoch&&generation===capturedGeneration,
  isOwnerCurrent:()=>owner===capturedOwner&&epoch===capturedEpoch,
  onRetry:()=>{retryCount++;}};
 const session={mode:'demo',workspaceId:'synthetic',actor:{id:owner,role:'PM'}} as SessionInfo;
 const Search=GlobalSearch as unknown as ComponentType<{open:boolean;onClose:()=>void;scope:TopbarScope}>;
 const Notes=Notifications as unknown as ComponentType<{session:SessionInfo;mutate:Mutate;busy:boolean;scope:TopbarScope}>;
 root.render(<LanguageProvider><LanguageToggle/><button type="button">Outside</button>
  {mode==='search'?<Search key={`${owner}:${epoch}`} open onClose={()=>{}} scope={scope}/>:<Notes key={`${owner}:${epoch}`} session={session} mutate={mutate} busy={false} scope={scope}/>}
 </LanguageProvider>);
}
window.__topbarScope={commands,navigations,
 async start(value){mode=value;root=createRoot(host);await act(async()=>{render();});},
 async pending(commit=true){valid=false;refreshing=true;if(commit)await act(async()=>{render();});},
 async fail(){valid=false;refreshing=false;await act(async()=>{render();});},
 async ready(){valid=true;refreshing=false;generation++;await act(async()=>{render();});},
 async replace(){valid=true;refreshing=false;generation++;await act(async()=>{render();});},
 async changeOwner(value){owner=value;epoch++;generation++;valid=true;refreshing=false;await act(async()=>{render();});},
 async newEpoch(){epoch++;generation++;valid=true;refreshing=false;await act(async()=>{render();});},
 requests(){return pendingReplies.map(({id,url})=>({id,url}));},
 async reply(id,body,status=200){const index=pendingReplies.findIndex(row=>row.id===id);if(index<0)throw Error('Unknown synthetic request');
  const [entry]=pendingReplies.splice(index,1);await act(async()=>{entry.resolve(new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}}));});},
 mutationMode(value){mutationBehavior=value;},
 async settleMutation(success){const pending=pendingMutations.shift();if(!pending)throw Error('No held synthetic mutation');await act(async()=>{if(success)pending.resolve();else pending.reject();});},
 retries(){return retryCount;},
 async dispose(){if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});}window.fetch=previousFetch;host.remove();Reflect.deleteProperty(window,'__topbarScope');}
};
