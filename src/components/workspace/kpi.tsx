'use client';
import {useSearchParams} from 'next/navigation';
import {exportFile,readImportFile} from '@/lib/transfer-files';
import {useEffect,useRef,useState} from 'react';
import styles from './kpi-status.module.css';
export function clearKpiSessions(){try{for(const key of Object.keys(sessionStorage))if(key.startsWith('pm-kpi-'))sessionStorage.removeItem(key);}catch{/* Legacy cleanup must not interrupt PM sign-out. */}}
export function Kpi({dark,language}:{dark:boolean;language:'th'|'en'}){
 const frame=useRef<HTMLIFrameElement>(null),currentError=useRef<string|null>(null),params=useSearchParams();
 const [errors,setErrors]=useState<string[]>([]),[dialogError,setDialogError]=useState<string|null>(null),errorMessage=errors[0]??null;
 const shownInDialog=!!errorMessage&&dialogError===errorMessage;
 const requestedKpi=params?.get('kpi')??'';
 useEffect(()=>{clearKpiSessions();},[]);
 useEffect(()=>{currentError.current=errorMessage;frame.current?.contentWindow?.postMessage({type:'pm-kpi-status-current',message:errorMessage},location.origin);},[errorMessage]);
 useEffect(()=>{
  const send=()=>{const element=frame.current;if(!element)return;const rect=element.getBoundingClientRect();const style=getComputedStyle(document.documentElement);
   const tokens=Object.fromEntries(['--bg','--surface','--surface-soft','--text','--muted','--line','--accent','--accent-soft','--button-foreground','--radius','--shadow'].map(key=>[key,style.getPropertyValue(key).trim()]));
   element.contentWindow?.postMessage({type:'pm-kpi-theme',dark,tokens,font:getComputedStyle(document.body).fontFamily,viewportTop:Math.max(0,-rect.top),viewportHeight:Math.max(240,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top))},location.origin);
   element.contentWindow?.postMessage({type:'pm-kpi-locale',language},location.origin);
  };
  let scheduled=0;const schedule=()=>{if(!scheduled)scheduled=requestAnimationFrame(()=>{scheduled=0;send();});};
  const receive=(event:MessageEvent)=>{if(event.origin!==location.origin||event.source!==frame.current?.contentWindow)return;
   if(event.data?.type==='pm-kpi-ready'){setDialogError(null);send();frame.current?.contentWindow?.postMessage({type:'pm-kpi-host-ready',errorStatus:true},location.origin);frame.current?.contentWindow?.postMessage({type:'pm-kpi-status-current',message:currentError.current},location.origin);}
   if(event.data?.type==='pm-kpi-status-error'&&typeof event.data.message==='string'&&event.data.message.trim()){
    const raw=event.data.message,message=raw.length>2048?raw.slice(0,2047)+'…':raw;
    setErrors(current=>current.includes(message)?current:[...current,message]);
   }
   if(event.data?.type==='pm-kpi-status-reset'){setDialogError(null);setErrors([]);}
   if(event.data?.type==='pm-kpi-status-dismiss'&&typeof event.data.message==='string'){const message=event.data.message;if(message===currentError.current)setDialogError(null);setErrors(current=>current[0]===message?current.slice(1):current);}
   if(event.data?.type==='pm-kpi-status-in-dialog'&&event.data.message===currentError.current&&typeof event.data.message==='string'&&typeof event.data.visible==='boolean')setDialogError(event.data.visible?event.data.message:null);
   if(event.data?.type==='pm-kpi-import-file'&&event.data.file instanceof File){const requestId=event.data.requestId;if(typeof requestId!=='string'||requestId.length>100)return;const source=frame.current?.contentWindow;const respond=(result:object)=>{if(source&&source===frame.current?.contentWindow)source.postMessage({type:'pm-kpi-import-parsed',requestId,...result},location.origin);};void readImportFile(event.data.file,2000).then(rows=>respond({rows})).catch(e=>respond({error:e instanceof Error?e.message:'Could not parse the selected file.'}));}
   if(event.data?.type==='pm-kpi-export-xlsx'&&Array.isArray(event.data.rows)&&event.data.rows.length<=20000){void exportFile('kpi-export',event.data.headers,event.data.rows,'xlsx').catch(e=>frame.current?.contentWindow?.postMessage({type:'pm-kpi-file-error',error:String(e)},location.origin));}
   if(event.data?.type==='pm-kpi-size'&&Number.isFinite(event.data.height)&&event.data.height>0&&event.data.height<200000){frame.current!.style.height=Math.ceil(event.data.height)+'px';schedule();}
  };
  const themeObserver=new MutationObserver(schedule);themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style']});
  window.addEventListener('message',receive);window.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule);send();frame.current?.contentWindow?.postMessage({type:'pm-kpi-host-ready',errorStatus:true},location.origin);
  return()=>{themeObserver.disconnect();window.removeEventListener('message',receive);window.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);cancelAnimationFrame(scheduled);};
 },[dark,language]);
 return <>
  <iframe ref={frame} className="kpi-frame" title="Smart KPI" src={'/api/kpi-app/index.html'+(requestedKpi?'?kpi='+encodeURIComponent(requestedKpi):'')} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals"/>
  <div className={errorMessage?styles.notice:styles.empty} data-testid="kpi-error-status" data-state={errorMessage?'open':'closed'} data-presentation={shownInDialog?'dialog':'host'} aria-hidden={shownInDialog||undefined}>
   <p role="status" aria-live="polite" aria-atomic="true" tabIndex={errorMessage&&!shownInDialog?0:-1} className={styles.message}>{errorMessage??''}</p>
   {errorMessage?<button type="button" className={styles.dismiss} tabIndex={shownInDialog?-1:undefined} aria-label={language==='th'?'ปิดข้อความแจ้งข้อผิดพลาด':'Dismiss error message'} onClick={()=>{setDialogError(null);setErrors(current=>current.slice(1));if(errors.length===1)frame.current?.focus({preventScroll:true});}}><span aria-hidden="true">×</span></button>:null}
  </div>
 </>;
}
