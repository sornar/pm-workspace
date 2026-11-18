// PM's HttpOnly cookie is the only credential; authorization runs on the server.
(function(root){
 let context=null,csrf='',generation=0;
 const listeners=new Set();
 const notify=()=>listeners.forEach(listener=>listener({authenticated:Boolean(context),context,generation}));
 const invalidate=()=>{context=null;csrf='';generation++;notify();};
 function capabilities(value){
  const valid=value&&typeof value==='object'&&!Array.isArray(value)&&value.version===1&&
   typeof value.canMutate==='boolean'&&typeof value.canReadRecovery==='boolean'&&typeof value.canManageRecovery==='boolean'&&
   value.canMutate===value.canReadRecovery&&(!value.canManageRecovery||value.canMutate);
  return valid?value:{canMutate:false,canReadRecovery:false,canManageRecovery:false};
 }
 async function request(path,options={}){
  const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,...options.headers}});
  const payload=await response.json();
  if(response.status===401||(response.status===403&&payload.error?.code==='FORBIDDEN'&&payload.error?.outcome!=='rejected')){invalidate();throw new Error('AUTH_REQUIRED');}
  if(!response.ok){const error=new Error(payload.error?.message||'PERSISTENCE_REQUEST_FAILED');error.status=response.status;error.code=payload.error?.code;error.details=payload.error?.details;error.outcome=payload.error?.outcome;throw error;}return payload;
 }
 async function updateSession(force){
  const started=generation,session=await request('/api/kpi/session');if(started!==generation)throw Error('Session changed while refreshing.');
  const allowed=capabilities(session.kpiCapabilities),scopeStamp=typeof session.kpiScopeStamp==='string'&&/^[a-f0-9]{64}$/.test(session.kpiScopeStamp)?session.kpiScopeStamp:null;
  const next={id:session.actor.id,workspaceId:session.workspaceId,active:true,username:session.actor.name,authority:session.actor.role,kpiScopeStamp:scopeStamp,teams:[],allTeams:true,canManageUsers:false,canCreateKpis:allowed.canMutate,canEditKpis:allowed.canMutate,canDeleteKpis:allowed.canMutate,canReadKpiRecovery:allowed.canReadRecovery,canManageKpiRecovery:allowed.canManageRecovery};
  const fields=['id','workspaceId','active','username','authority','kpiScopeStamp','canCreateKpis','canEditKpis','canDeleteKpis','canReadKpiRecovery','canManageKpiRecovery'];
  csrf=session.csrf;if(force||!scopeStamp||!context||fields.some(field=>context[field]!==next[field])){generation++;context=Object.freeze(next);notify();}return context;
 }
 root.SmartKpiAuth={isAvailable:true,
  initialize:()=>updateSession(true),refresh:()=>updateSession(false),
  getContext:()=>context,getGeneration:()=>generation,getHeaders:()=>({'X-CSRF-Token':csrf}),invalidate,request,
  onChange(listener){listeners.add(listener);return()=>listeners.delete(listener);}
 };
})(globalThis);
