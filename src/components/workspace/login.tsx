'use client';
import {LanguageToggle,useI18n} from '@/lib/i18n/provider';
import {useCallback,useEffect,useRef,useState} from 'react';
import Script from 'next/script';
import {ArrowRight,ShieldCheck,Layers3,Database,ShoppingCart,GitBranch,Clock3} from 'lucide-react';
import {api,ApiError} from '@/lib/client';
import {Avatar} from './shared';

type LoginConfig={mode:'demo'|'google';clientId?:string;nonce:string;accounts?:{id:string;name:string;role:string}[]};
type Intent='signin'|'signup';
declare global {interface Window {google?:{accounts:{id:{initialize:(options:{client_id:string;nonce:string;callback:(result:{credential:string})=>void;auto_select:boolean})=>void;renderButton:(element:HTMLElement,options:Record<string,unknown>)=>void;disableAutoSelect:()=>void;}}};}}

export function Login({onAuthenticated,initialError=''}:{onAuthenticated:()=>Promise<void>;initialError?:string}){
 const {tr,language}=useI18n();

 const [config,setConfig]=useState<LoginConfig|null>(null);
 const [error,setError]=useState(initialError),[loading,setLoading]=useState(false),[scriptReady,setScriptReady]=useState(false);
 const [intent,setIntent]=useState<Intent>('signin'),[pending,setPending]=useState(false),[configLoading,setConfigLoading]=useState(true);
 const [scriptError,setScriptError]=useState(false);
 const button=useRef<HTMLDivElement>(null),flight=useRef(false);
 const refreshConfig=useCallback(async()=>{
  setConfigLoading(true);
  try{const next=await api<LoginConfig>('/api/auth/config');setConfig(next);}
  catch(e){setConfig(null);setError(e instanceof Error?e.message:tr("โหลดการเข้าสู่ระบบไม่สำเร็จ"));}
  finally{setConfigLoading(false);}
 },[tr]);
 useEffect(()=>{void refreshConfig();},[refreshConfig]);
 const checkApproval=useCallback(async()=>{
  try{const status=await api<{status:string;csrf:string}>('/api/auth/status');
   if(status.status==='authenticated'){await onAuthenticated();return;}
   setPending(status.status==='pending');
   if(status.status==='pending')setError('');
   if(status.status==='rejected')setError(language==='th'?'คำขอไม่ได้รับอนุมัติ กรุณาติดต่อ PM':'Access is not approved. Please contact your PM.');
  }catch(e){if(e instanceof ApiError&&e.status===401)setPending(false);}
 },[onAuthenticated,language]);
 useEffect(()=>{void checkApproval();},[checkApproval]);
 useEffect(()=>{if(!pending)return;const timer=setInterval(()=>void checkApproval(),30000);return()=>clearInterval(timer);},[pending,checkApproval]);
 const login=useCallback(async(path:string,body:unknown)=>{
  if(!config||flight.current)return;
  flight.current=true;setLoading(true);setError('');
  try{
   const result=await api<{ok?:boolean;status?:string}>(path,{method:'POST',headers:{'X-Login-Nonce':config.nonce},body:JSON.stringify(body)});
   if(result.status==='pending')setPending(true);
   else await onAuthenticated();
  }catch(e){
   setError(e instanceof Error?e.message:tr("เข้าสู่ระบบไม่สำเร็จ"));
   if(e instanceof ApiError&&e.code==='NOT_REGISTERED')setIntent('signup');
   await refreshConfig();
  }finally{flight.current=false;setLoading(false);}
 },[config,onAuthenticated,refreshConfig,tr]);
 useEffect(()=>{
  if(!scriptReady||pending||config?.mode!=='google'||!config.clientId||!button.current||!window.google)return;
  window.google.accounts.id.initialize({client_id:config.clientId,nonce:config.nonce,auto_select:false,callback:result=>{void login('/api/auth/google',{credential:result.credential,intent});}});
  const element=button.current,provider=window.google.accounts.id;
  let renderedWidth=0,scheduled=0;
  const render=()=>{
   const width=Math.min(340,element.clientWidth);if(!width||width===renderedWidth)return;
   renderedWidth=width;element.replaceChildren();
   provider.renderButton(element,{theme:'outline',size:'large',text:intent==='signup'?'signup_with':'signin_with',width,locale:language});
  };
  render();
  const observer=new ResizeObserver(()=>{cancelAnimationFrame(scheduled);scheduled=requestAnimationFrame(()=>{scheduled=0;render();});});
  observer.observe(element);
  return()=>{observer.disconnect();cancelAnimationFrame(scheduled);};
 },[scriptReady,config,intent,pending,login,language]);
 async function checkStatus(){setError('');await checkApproval();}
 async function switchAccount(){try{const status=await api<{csrf:string}>('/api/auth/status');await api('/api/auth/logout',{method:'POST',headers:{'X-CSRF-Token':status.csrf},body:'{}'});setPending(false);await refreshConfig();}catch(e){setError(e instanceof Error?e.message:'Sign out failed');}}
 return <main className="login-screen"><div className="login-language"><LanguageToggle/></div><section className="login-intro"><a href="/" className="brand-full scd-login-brand" aria-label="Supply Chain Development — PM Workspace"><img src="/brand/scd-horizontal.png" alt="Supply Chain Development" width="2126" height="364"/></a><div className="scd-product-label">PM WORKSPACE</div>
  <span className="eyebrow">A CLEARER WAY TO WORK TOGETHER</span><h1>{tr("ทุกงานของทีม")}<br/><em>{tr("อยู่ในภาพเดียว")}</em></h1><p>{tr("ติดตามความคืบหน้า เชื่อมงานระหว่างทีม")}<br/>{tr("และเห็นสิ่งที่ต้องตามต่ออย่างชัดเจน")}</p>
  <div className="login-workstreams"><span><Database size={16}/>Master Data</span><span><ShoppingCart size={16}/>Ordering</span><span><GitBranch size={16}/>Allocation</span></div>
  <div className="login-note"><Layers3 size={20}/><p>{tr("งานประจำและงานโปรเจกต์")}<br/><strong>{tr("ในพื้นที่ทำงานเดียวกัน")}</strong></p></div>
 </section><section className="login-card" aria-busy={loading||configLoading}><span className="login-icon"><ShieldCheck size={25}/></span>
  <h2>{pending?tr("รอ PM อนุมัติ"):intent==='signup'?tr("สมัครสมาชิก"):tr("เข้าสู่พื้นที่ทำงาน")}</h2>
  <p>{pending?tr("ส่งคำขอสมัครเรียบร้อยแล้ว"):intent==='signup'?tr("สมัครด้วยบัญชี Google แล้วรอ PM อนุมัติก่อนเริ่มใช้งาน"):tr("ใช้บัญชี Google ที่ได้รับอนุมัติ หรือสมัครสมาชิกใหม่")}</p>
  {!pending&&<div className="auth-tabs" role="group" aria-label={tr("เลือกสมัครหรือเข้าสู่ระบบ")}><button className={`button ${intent==='signin'?'primary':'secondary'}`} aria-pressed={intent==='signin'} disabled={loading||configLoading} onClick={()=>{setIntent('signin');setError('');}}>{tr("เข้าสู่ระบบ")}</button><button className={`button ${intent==='signup'?'primary':'secondary'}`} aria-pressed={intent==='signup'} disabled={loading||configLoading} onClick={()=>{setIntent('signup');setError('');}}>{tr("สมัครสมาชิก")}</button></div>}
  {error&&<div className="error-banner" role="alert">{tr(error)}</div>}
  {configLoading&&<p className="muted" role="status">{tr("กำลังเตรียมการเข้าสู่ระบบ…")}</p>}
  {!config&&!configLoading&&<button className="button secondary" onClick={()=>void refreshConfig()}>{tr("ลองอีกครั้ง")}</button>}
  {config?.mode==='demo'?<><div className="demo-note"><strong>{tr("โหมดสาธิตในเครื่อง")}</strong><br/>{tr("บัญชีตัวอย่างสำหรับทดลองระบบ การสมัครและเข้าสู่ระบบ Google ยังไม่เปิดใช้งาน")}</div>{intent==='signup'?<div className="info-banner" role="status">{tr("การสมัคร Google ยังไม่เปิดใช้ในโหมดสาธิต กรุณาติดต่อ PM เพื่อตั้งค่าการเข้าสู่ระบบ Google ก่อนส่งคำขอสมัคร")}</div>:<div className="demo-accounts">{config.accounts?.map(a=><button key={a.id} disabled={loading} className="demo-account" onClick={()=>void login('/api/auth/demo',{memberId:a.id})}><Avatar name={a.name}/><span><strong>{a.name}</strong><small>{a.role==='PM'?'Project Manager':'Team Member'}</small></span><ArrowRight size={17}/></button>)}</div>}</>:null}
  {config?.mode==='google'&&<>
   <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onReady={()=>{setScriptReady(true);setScriptError(false);}} onError={()=>{setScriptError(true);setError(tr("โหลด Google ไม่สำเร็จ ตรวจสอบการเชื่อมต่อแล้วลองใหม่"));}}/>
   {pending?<div className="signup-pending" role="status"><Clock3 size={28}/><p>{language==='th'?'เซสชันคงอยู่ 72 ชั่วโมง ระบบจะตรวจสอบการอนุมัติอัตโนมัติ คุณยังไม่สามารถดูข้อมูลงานได้จนกว่า PM จะอนุมัติ':'Your session lasts 72 hours. Approval is checked automatically. Workspace access stays locked until your PM approves.'}</p><button className="button secondary" disabled={configLoading} onClick={()=>void checkStatus()}>{language==='th'?'ตรวจสอบสถานะ':'Check approval'}</button><button className="button text-button" disabled={configLoading} onClick={()=>void switchAccount()}>{tr("ใช้บัญชีอื่น")}</button></div>:<>

    {!scriptReady&&!scriptError&&<p className="small muted" role="status">{tr("กำลังโหลด Google…")}</p>}
    {scriptError&&<button className="button secondary" onClick={()=>window.location.reload()}>{tr("โหลด Google ใหม่")}</button>}
    <div ref={button} className="google-button" aria-label="Google sign-in" inert={loading||configLoading}/>
    <p className="small muted">{tr("รองรับ Gmail และ Google Workspace")}<br/>{intent==='signup'?tr("สมาชิกใหม่ได้รับสิทธิ์ Team Member หลัง PM อนุมัติ"):tr("หากยังรออนุมัติ ระบบจะแสดงสถานะคำขอของคุณ")}</p>
   </>}
  </>}
  {loading&&<p className="small muted" role="status">{tr("กำลังตรวจสอบบัญชี…")}</p>}<footer><ShieldCheck size={14}/>{tr(" ใช้บัญชี Google โดยไม่ต้องสร้างรหัสผ่านใหม่")}</footer>
 </section><span className="login-footer">PM Workspace · Master Data / Ordering / Allocation Management</span></main>;
}


