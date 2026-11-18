import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {createApiHandler,type ApiServices} from '../server/http.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {DemoKpiStore,type KpiStore} from '../server/kpi-store.ts';
import type {State} from '../src/domain/model.ts';
import {fixture} from './fixtures.ts';

/** Real HTTP/session/CSRF harness; only the persistence adapter is in memory. */
export async function httpHarness(options:{state?:State;repository?:Repository;kpis?:KpiStore;services?:ApiServices;integrationEncryptionKey?:string}={}){
 const repo=options.repository??new Repository(new MemoryStore(options.state??fixture()));
 const kpis=options.kpis??new DemoKpiStore(),logs:Record<string,unknown>[]=[];
 const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'integration-test-secret-longer-than-32-characters',googleClientId:'test-client',workspaceId:'test-workspace',integrationEncryptionKey:options.integrationEncryptionKey};
 const handler=createApiHandler(cfg,repo,undefined,kpis,undefined,{log:entry=>logs.push(entry)},options.services);
 const server=createServer((req,res)=>{void handler(req,res);});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const client=()=>{
  const cookies=new Map<string,string>();let csrf='',nonce='';
  const request=async(path:string,method='GET',body?:unknown,extra:Record<string,string>={})=>{
   const headers:Record<string,string>={Origin:cfg.origin,Cookie:[...cookies].map(([key,value])=>`${key}=${value}`).join('; '),...extra};
   if(body!==undefined)headers['Content-Type']='application/json';
   if(method!=='GET'){headers['X-CSRF-Token']=extra['X-CSRF-Token']??csrf;headers['X-Login-Nonce']=nonce;}
   const response=await fetch(cfg.origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
   for(const value of response.headers.getSetCookie()){
    const pair=value.split(';')[0],at=pair.indexOf('=');cookies.set(pair.slice(0,at),pair.slice(at+1));
   }
   const data=await response.json();
   if(data.nonce)nonce=data.nonce;if(data.session?.csrf)csrf=data.session.csrf;
   return {status:response.status,data,headers:response.headers};
  };
  return {request,login:async(id:string)=>{await request('/api/auth/config');assert.equal((await request('/api/auth/demo','POST',{memberId:id})).status,200);const value=await request('/api/data');assert.equal(value.status,200);return value;}};
 };
 return {repo,kpis,cfg,logs,client,close:()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}
