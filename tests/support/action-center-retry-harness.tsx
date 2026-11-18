import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {ActionCenter} from '../../src/components/workspace/action-center';
import {LanguageProvider,LanguageToggle} from '../../src/lib/i18n/provider';
import type {ActionPage} from '../../src/domain/action-center';
import type {SessionInfo} from '../../src/domain/model';
import type {WorkspaceBootstrap} from '../../src/lib/client';

type RecordState={url:string;signal:AbortSignal|null;settled:boolean;promise:Promise<Response>;resolve:(response:Response)=>void;reject:(error:Error)=>void};
type Harness={start():Promise<void>;refresh():Promise<void>;settle(index:number,outcome:{page:ActionPage}|{error:string}):Promise<void>;calls():Array<{url:string;aborted:boolean;settled:boolean}>;dispose():Promise<void>};
declare global {interface Window {__actionRetry:Harness;IS_REACT_ACT_ENVIRONMENT:boolean}}

const host=document.createElement('div');document.body.appendChild(host);
const previousFetch=window.fetch,records:RecordState[]=[];
window.IS_REACT_ACT_ENVIRONMENT=true;
window.fetch=(input,init)=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(url==='/api/task-context')return Promise.resolve(new Response(JSON.stringify({members:[],projects:[]}),{headers:{'content-type':'application/json'}}));
 if(!url.startsWith('/api/actions?'))return Promise.reject(Error('Synthetic harness blocks unexpected requests'));
 let resolve!:(response:Response)=>void,reject!:(error:Error)=>void;
 const promise=new Promise<Response>((yes,no)=>{resolve=yes;reject=no;});
 records.push({url,signal:init?.signal??null,settled:false,promise,resolve,reject});
 return promise; // Deliberately ignores abort; the test settles each response.
};
const session={mode:'demo',workspaceId:'synthetic-workspace',actor:{id:'synthetic-actor',role:'PM'}} as SessionInfo;
const actorScope={memberId:'synthetic-actor',workspaceRole:'WORKSPACE_ADMIN',teamRoles:[],visibleTeamIds:[],capabilities:[]} as WorkspaceBootstrap['actorScope'];
let root:Root|null=null,revision=0;
function render(){if(!root)throw Error('Not mounted');root.render(<LanguageProvider><LanguageToggle/><ActionCenter session={session} actorScope={actorScope} refreshKey={String(revision)}/></LanguageProvider>);}
window.__actionRetry={
 async start(){if(root)throw Error('Already mounted');root=createRoot(host);await act(async()=>{render();});},
 async refresh(){revision++;await act(async()=>{render();});},
 async settle(index,outcome){
  const record=records[index];if(!record||record.settled)throw Error('Invalid request');record.settled=true;
  await act(async()=>{
   if('error' in outcome)record.reject(Error(outcome.error));
   else record.resolve(new Response(JSON.stringify(outcome.page),{status:200,headers:{'content-type':'application/json'}}));
   await record.promise.catch(()=>undefined);await Promise.resolve();
  });
 },
 calls(){return records.map(({url,signal,settled})=>({url,aborted:Boolean(signal?.aborted),settled}));},
 async dispose(){
  if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});}
  await act(async()=>{for(const record of records)if(!record.settled){record.settled=true;record.reject(Error('Disposed'));}await Promise.allSettled(records.map(record=>record.promise));});
  window.fetch=previousFetch;host.remove();Reflect.deleteProperty(window,'__actionRetry');
 }
};
