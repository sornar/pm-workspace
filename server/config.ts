import {randomBytes,createHash} from 'node:crypto';import {resolve} from 'node:path';import {fail} from '../src/domain/validation.ts';import type {ApiConfig} from './http.ts';
import {validateControlUrl} from './supabase-control.ts';
import {workspaceScope} from './workspace-scope.ts';
export interface Config extends ApiConfig {vercel:boolean;kpiUrl?:string;controlUrl?:string;kpiCutoverIngressUrl?:string;port:number;hostname:string;demoPath:string;workspaceScopeId:string;serviceAccountEmail:string;privateKey:string;googleDirectoryAdminEmail:string;}
function databaseUrl(value:string,vercel:boolean):string {
 validateControlUrl(value);
 if(!vercel)return value;
 const url=new URL(value);if(!url.hostname.endsWith('.pooler.supabase.com'))fail('CONFIG','Vercel requires a Supabase Supavisor pooler host.',503);
 url.port='6543';const normalized=url.toString();validateControlUrl(normalized,true);return normalized;
}
function assertSeparateCutoverLogins(ingress:string,kpi:string,workspace:string) {
 const urls=[ingress,kpi,workspace].map(value=>new URL(value));
 const [admitter]=urls,pooler=admitter.hostname.endsWith('.pooler.supabase.com');
 let usernames:string[];
 try{usernames=urls.map(url=>decodeURIComponent(url.username));}
 catch{fail('CONFIG','Write cutover login encoding is invalid.',503);}
 const identities=pooler?usernames.map(login=>login.split('.')):usernames.map(login=>[login]);
 const project=(identity:string[])=>identity.slice(1).join('.');
 if(!admitter.pathname||admitter.pathname==='/'||
  urls.some(url=>url.hostname!==admitter.hostname||(url.port||'5432')!==(admitter.port||'5432')||url.pathname!==admitter.pathname)||
  identities.some(identity=>!identity[0]||(pooler&&(!project(identity)||project(identity)!==project(identities[0]))))||
  new Set(identities.map(identity=>identity[0])).size!==urls.length) {
  fail('CONFIG','Write cutover requires distinct ingress, KPI and Workspace logins on the same database and project.',503);
 }
}
export function loadConfig(args=process.argv.slice(2),env:Record<string,string|undefined>=process.env):Config{
 const marker=env.VERCEL;
 if(marker!==undefined&&marker!==''&&marker!=='1')fail('CONFIG','VERCEL must be 1 or unset.',503);
 const vercel=marker==='1';
 const mode=args.includes('--demo')?'demo':(env.APP_MODE??'google');if(mode!=='demo'&&mode!=='google')fail('CONFIG','APP_MODE ต้องเป็น demo หรือ google',503);
 const writeCutoverHold=env.SMARTKPI_WRITE_CUTOVER_HOLD;
 if(writeCutoverHold!==undefined&&writeCutoverHold!=='0'&&writeCutoverHold!=='1')fail('CONFIG','SMARTKPI_WRITE_CUTOVER_HOLD must be 0 or 1.',503);
 const ingress=env.SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL;
 if(ingress!==undefined&&(!ingress||mode!=='google'))fail('CONFIG','SMARTKPI_KPI_CUTOVER_INGRESS_DB_URL requires a Google-mode ingress connection.',503);
 if(vercel&&mode!=='google')fail('CONFIG','Vercel requires Google mode and isolated, configured data stores.',503);
 if(vercel&&!env.APP_URL)fail('CONFIG','ต้องตั้งค่า APP_URL สำหรับ Vercel production',503);
 const origin=env.APP_URL??'http://localhost:3000';let parsed:URL;
 try{parsed=new URL(origin);}catch{fail('CONFIG','APP_URL ไม่ถูกต้อง',503);}
 if(parsed.origin!==origin||!['http:','https:'].includes(parsed.protocol))fail('CONFIG','APP_URL ต้องเป็น origin โดยไม่มี path หรือ slash ปิดท้าย',503);
 const loopback=['localhost','127.0.0.1','[::1]'].includes(parsed.hostname);
 if(mode==='demo'&&!loopback)fail('CONFIG','โหมดสาธิตเปิดได้เฉพาะ loopback',503);
 if(!loopback&&parsed.protocol!=='https:')fail('CONFIG','การใช้งานจริงนอกเครื่องต้องใช้ HTTPS',503);
 const cronHost=vercel?env.VERCEL_URL:undefined;
 if(cronHost!==undefined&&!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/.test(cronHost))fail('CONFIG','VERCEL_URL must be an exact generated Vercel deployment hostname.',503);
 const port=Number(env.PORT??(parsed.port||'3000'));if(!Number.isInteger(port)||port<1||port>65535)fail('CONFIG','PORT ไม่ถูกต้อง',503);
 const config:Config={mode,vercel,origin,secret:env.SESSION_SECRET??(mode==='demo'?randomBytes(48).toString('base64url'):''),googleClientId:env.GOOGLE_CLIENT_ID??'',cronSecret:env.CRON_SECRET??'',cronHost,integrationEncryptionKey:env.INTEGRATION_ENCRYPTION_KEY??'',port,hostname:mode==='demo'?'127.0.0.1':env.HOST??'127.0.0.1',demoPath:resolve(/* turbopackIgnore: true */ env.DEMO_DATA_PATH??'.data/demo.json'),workspaceScopeId:workspaceScope(env),serviceAccountEmail:env.GOOGLE_SERVICE_ACCOUNT_EMAIL??'',privateKey:env.GOOGLE_PRIVATE_KEY??'',googleDirectoryAdminEmail:env.GOOGLE_DIRECTORY_ADMIN_EMAIL??''};
 if(writeCutoverHold==='1')config.writeCutoverHold=true;
 if(mode==='google'){
  const required:Record<string,string>={SESSION_SECRET:config.secret,GOOGLE_CLIENT_ID:config.googleClientId,WORKSPACE_SCOPE_ID:config.workspaceScopeId,INTEGRATION_ENCRYPTION_KEY:config.integrationEncryptionKey??'',...(vercel?{CRON_SECRET:config.cronSecret??''}:{})};
  const missing=Object.keys(required).filter(k=>!required[k]);if(missing.length)fail('CONFIG',`ยังขาดค่าตั้งค่า: ${missing.join(', ')}`,503);
  if((config.integrationEncryptionKey??'').length<32)fail('CONFIG','INTEGRATION_ENCRYPTION_KEY must contain at least 32 characters.',503);
  const controlUrl=env.SUPABASE_DB_URL;
  if(!controlUrl)fail('CONFIG','ต้องตั้งค่า SUPABASE_DB_URL สำหรับควบคุมการเขียนร่วมกัน',503);
  config.controlUrl=databaseUrl(controlUrl,vercel);
  const kpiUrl=env.SUPABASE_KPI_DB_URL;
  if(!kpiUrl)fail('CONFIG','SUPABASE_KPI_DB_URL is required for KPI data.',503);
  config.kpiUrl=databaseUrl(kpiUrl,vercel);
  if(ingress!==undefined){
   config.kpiCutoverIngressUrl=databaseUrl(ingress,vercel);
   assertSeparateCutoverLogins(config.kpiCutoverIngressUrl,config.kpiUrl,config.controlUrl);
  }
 }
 config.workspaceId=createHash('sha256').update(`${mode}:${mode==='demo'?config.demoPath:config.workspaceScopeId}`).digest('hex');
 if(config.secret.length<32)fail('CONFIG','SESSION_SECRET ต้องมีอย่างน้อย 32 ตัวอักษร',503);return config;
}
