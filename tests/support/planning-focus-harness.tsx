import {act,useEffect,useRef} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {ProjectPlanning} from '../../src/components/workspace/project-planning';
import {LanguageProvider,useI18n} from '../../src/lib/i18n/provider';
import type {Project,SessionInfo,WorkspaceData} from '../../src/domain/model';

type State={scopeFresh:boolean;planningPresent:boolean;showPlanning:boolean;language:'th'|'en';section:'plans'|'templates';status:'DRAFT'|'SUBMITTED';version:number;sourceProject:boolean;projectTitle:string;projectVersion:number;projectOwnerId:string;actorId:string;syntheticReplanFixture:boolean};
type Harness={start(patch?:Partial<State>):Promise<void>;set(patch:Partial<State>):Promise<void>;snapshot():State;commands():unknown[];dispose():Promise<void>};
declare global {interface Window {__planningFocus:Harness;IS_REACT_ACT_ENVIRONMENT:boolean}}

const host=document.createElement('div');document.body.appendChild(host);
window.IS_REACT_ACT_ENVIRONMENT=true;
const originalFetch=window.fetch;
window.fetch=()=>Promise.reject(new Error('Synthetic harness blocks network requests'));
let state:State={scopeFresh:true,planningPresent:true,showPlanning:true,language:'en',section:'plans',status:'DRAFT',version:1,sourceProject:false,projectTitle:'Old source title',projectVersion:1,projectOwnerId:'synthetic-actor',actorId:'synthetic-actor',syntheticReplanFixture:false},root:Root|null=null;
const commands:unknown[]=[];
const mutate=async(command:unknown)=>{commands.push(command);return null;};
const refresh=async()=>{};
const noop=()=>{};
function Locale({language}:{language:'th'|'en'}){const {setLanguage}=useI18n();useEffect(()=>{setLanguage(language);},[language,setLanguage]);return null;}
function Shell(){
 const scopeStatusRef=useRef<HTMLDivElement>(null);
 const session={mode:'demo',workspaceId:'synthetic-workspace',actor:{id:state.actorId,role:'PM'}} as SessionInfo;
 const common={version:state.version,status:state.status,teamId:'synthetic-team',workstream:'synthetic-stream',tasks:[],decisionNote:''};
 const project={id:'synthetic-project',title:state.projectTitle,ownerId:state.projectOwnerId,version:state.projectVersion,archived:false} as Project;
 const data={teams:[{id:'synthetic-team',active:true}],workstreams:[{id:'synthetic-stream',name:'Synthetic',teamId:'synthetic-team',active:true}],members:[{id:'synthetic-actor',name:'Synthetic actor',active:true},{id:'synthetic-other',name:'Other actor',active:true},{id:'synthetic-third',name:'Third actor',active:true}],tasks:[],projects:state.sourceProject?[project]:[],...(state.planningPresent?{planning:{templates:[{...common,id:'synthetic-template',familyId:'synthetic-template',revision:1,title:'Synthetic template',description:'',roles:[]}],plans:[{...common,id:'synthetic-plan',title:'Synthetic plan',allocations:[],projectId:''}]}}:{})} as unknown as WorkspaceData;
 return <><button type="button" data-testid="outside">Outside planning</button><div data-testid="outside-static">Outside background</div>{!state.scopeFresh&&<div role="status" tabIndex={-1} ref={scopeStatusRef} data-testid="scope-status">Loading planning data</div>}{state.showPlanning&&<ProjectPlanning
  data={data} session={session} busy={false} mutate={mutate} refresh={refresh} onOpenTask={noop}
  scopeFresh={state.scopeFresh} scopeStatusRef={scopeStatusRef} section={state.section} source={state.sourceProject?{project,kind:'plan'}:null} onSourceHandled={noop} {...(state.syntheticReplanFixture?{syntheticReplanFixture:true as const}:{})}/>}</>;
}
function render(){
 if(!root)throw new Error('Harness is not mounted');
 root.render(<LanguageProvider><Locale language={state.language}/><Shell/></LanguageProvider>);
}
window.__planningFocus={
 async start(patch={}){if(root)throw new Error('Already mounted');state={...state,...patch};root=createRoot(host);await act(async()=>{render();});},
 async set(patch){state={...state,...patch};await act(async()=>{render();});},
 snapshot(){return {...state};},
 commands(){return [...commands];},
 async dispose(){if(root){const mounted=root;root=null;await act(async()=>{mounted.unmount();});}window.fetch=originalFetch;host.remove();Reflect.deleteProperty(window,'__planningFocus');}
};
