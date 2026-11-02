// PM's HttpOnly cookie is the only credential; authorization runs on the server.
(function(root){
 let context=null,csrf='',generation=0;
 const listeners=new Set();
 const notify=()=>listeners.forEach(listener=>listener({authenticated:Boolean(context),context,generation}));
 const invalidate=()=>{context=null;csrf='';generation++;notify();};
 async function request(path,options={}){
  const response=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,...options.headers}});
  const payload=await response.json();
  if(response.status===401||(response.status===403&&payload.error?.code==='FORBIDDEN')){invalidate();throw new Error('AUTH_REQUIRED');}
  if(!response.ok){const error=new Error(payload.error?.message||'PERSISTENCE_REQUEST_FAILED');error.status=response.status;error.code=payload.error?.code;error.details=payload.error?.details;error.outcome=payload.error?.outcome;throw error;}return payload;
 }
 root.SmartKpiAuth={isAvailable:true,
  async initialize(){const session=await request('/api/kpi/session');csrf=session.csrf;generation++;
   context=Object.freeze({id:session.actor.id,workspaceId:session.workspaceId,active:true,username:session.actor.name,authority:session.actor.role,teams:[],allTeams:true,canManageUsers:false,canCreateKpis:true,canEditKpis:true,canDeleteKpis:true});notify();return context;},
  getContext:()=>context,getGeneration:()=>generation,getHeaders:()=>({'X-CSRF-Token':csrf}),invalidate,request,
  onChange(listener){listeners.add(listener);return()=>listeners.delete(listener);}
 };
})(globalThis);
