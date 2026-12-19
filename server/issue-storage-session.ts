import {createClient} from '@supabase/supabase-js';

const margin=90_000;
const cooldown=60_000;

// One lazy, in-memory session per API runtime. No shared application credentials,
// background refresh, browser persistence or automatic retry of a rotated grant.
export function storageSession(origin:string,env:Readonly<Record<string,string|undefined>>){
 const key=env.ISSUE_STORAGE_PUBLISHABLE_KEY,id=env.ISSUE_STORAGE_USER_ID;
 const email=env.ISSUE_STORAGE_EMAIL,password=env.ISSUE_STORAGE_PASSWORD;
 if(!key||!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)||!id||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)||
    !email||!/^\S+@\S+$/.test(email)||!password?.trim())return;

 const transport=async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.origin!==origin||url.username||url.password)throw Error('Unexpected storage origin');
  return fetch(input,{...init,cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
 };
 // refreshSession first inspects the SDK's local session. A fresh client avoids
 // an implicit refresh followed by reuse of the same single-use token.
 const newAuth=(grant:'password'|'refresh_token')=>{
  let sent=false;
  return createClient(origin,key,{
   auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
   global:{fetch:async(input,init)=>{
    // Even an incomplete success body can mean a grant was consumed. Return
    // a non-retryable failure to the SDK without disclosing provider details.
    if(!sent&&init?.method==='POST'&&String(input)===origin+'/auth/v1/token?grant_type='+grant){
     sent=true;
     try{
      const result=await transport(input,init);
      if(result.ok)return Response.json(await result.json());
     }catch{ /* Report a generic login failure below. */ }
    }
    return Response.json({message:'Storage login unavailable'},{status:400});
   }}
  }).auth;
 };
 const open=(token:string)=>createClient(origin,key,{accessToken:async()=>token,global:{fetch:transport}}).storage;
 type Session={storage:ReturnType<typeof open>;refresh:string;expires:number};
 let current:Session|undefined,pending:Promise<Session|undefined>|undefined,retryAt=0;
 const exchange=async():Promise<Session|undefined>=>{
  const refresh=current?.refresh;
  current=undefined;
  try{
   const auth=newAuth(refresh?'refresh_token':'password');
   const {data,error}=refresh?await auth.refreshSession({refresh_token:refresh}):await auth.signInWithPassword({email,password});
   const session=data.session,user=session?.user;
   if(!error&&session&&user?.id===id&&user.email?.toLowerCase()===email.toLowerCase()&&
      user.role==='authenticated'&&!user.is_anonymous&&session.token_type==='bearer'&&
      typeof session.access_token==='string'&&session.access_token.trim()&&session.access_token!==key&&
      typeof session.refresh_token==='string'&&session.refresh_token.trim()&&
      typeof session.expires_at==='number'&&Number.isFinite(session.expires_at)&&session.expires_at*1000>Date.now()+margin){
    current={storage:open(session.access_token),refresh:session.refresh_token,expires:session.expires_at*1000};
    return current;
   }
  }catch{ /* Disable access during the cooldown without logging provider data. */ }
  retryAt=Date.now()+cooldown;
 };
 return async()=>{
  if(current&&current.expires>Date.now()+margin)return current.storage;
  if(Date.now()<retryAt)return;
  pending??=exchange().finally(()=>{pending=undefined;});
  return (await pending)?.storage;
 };
}
