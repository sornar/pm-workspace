import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {ActionScopeGate,type ActionBootstrapScope} from '../../src/components/workspace/action-scope-gate';
import {LanguageProvider,LanguageToggle} from '../../src/lib/i18n/provider';
import type {SessionInfo} from '../../src/domain/model';
import type {WorkspaceBootstrap} from '../../src/lib/client';

type Harness={start():Promise<void>;pending():Promise<void>;ready():Promise<void>;renew():Promise<void>;mismatch(kind:'owner'|'epoch'):Promise<void>;dispose():Promise<void>};
declare global {interface Window {__actionScopeFocus:Harness;IS_REACT_ACT_ENVIRONMENT:boolean}}
const host=document.createElement('div');document.body.appendChild(host);
const previousFetch=window.fetch;
window.IS_REACT_ACT_ENVIRONMENT=true;
window.fetch=(input)=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 const body=url==='/api/task-context'?{members:[],projects:[]}:url.startsWith('/api/actions?')?{items:[{id:'A',kind:'TASK_REVIEW',category:'task',severity:'ATTENTION',title:'Synthetic A',summary:'Synthetic',entityId:'A',href:'/reviews'}],counts:{all:1,task:1,fte:0,governance:0,access:0},nextCursor:null}:null;
 return body?Promise.resolve(new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})):Promise.reject(Error('Synthetic harness blocks unexpected requests'));
};
const session={mode:'demo',workspaceId:'synthetic-workspace',actor:{id:'synthetic-actor',role:'PM'}} as SessionInfo;
const actorScope={memberId:'synthetic-actor',workspaceRole:'WORKSPACE_ADMIN',teamRoles:[],visibleTeamIds:[],capabilities:[]} as WorkspaceBootstrap['actorScope'];
let root:Root|null=null,scope:ActionBootstrapScope|null={ownerKey:'synthetic',ownerEpoch:1,generation:1},refreshing=false;
function render(){if(!root)throw Error('Not mounted');root.render(<LanguageProvider><LanguageToggle/><ActionScopeGate scope={scope} ownerKey="synthetic" ownerEpoch={1} refreshing={refreshing} session={session} actorScope={actorScope} refreshKey="synthetic" onRetry={()=>{}}/></LanguageProvider>);}
window.__actionScopeFocus={
 async start(){if(root)throw Error('Already mounted');root=createRoot(host);await act(async()=>{render();});},
 async pending(){scope=null;refreshing=true;await act(async()=>{render();});},
 async ready(){scope={ownerKey:'synthetic',ownerEpoch:1,generation:2};refreshing=false;await act(async()=>{render();});},
 async renew(){scope={ownerKey:'synthetic',ownerEpoch:1,generation:2};await act(async()=>{render();});},
 async mismatch(kind){scope={ownerKey:kind==='owner'?'another-owner':'synthetic',ownerEpoch:kind==='epoch'?2:1,generation:2};refreshing=false;await act(async()=>{render();});},
 async dispose(){if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});}window.fetch=previousFetch;host.remove();Reflect.deleteProperty(window,'__actionScopeFocus');}
};
