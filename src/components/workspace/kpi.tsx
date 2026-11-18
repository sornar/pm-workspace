'use client';
import {useSearchParams} from 'next/navigation';
import {exportFile,readImportFile} from '@/lib/transfer-files';
import {useEffect,useRef} from 'react';
export function clearKpiSessions(){try{for(const key of Object.keys(sessionStorage))if(key.startsWith('pm-kpi-'))sessionStorage.removeItem(key);}catch{/* Legacy cleanup must not interrupt PM sign-out. */}}
export function Kpi({dark,language}:{dark:boolean;language:'th'|'en'}){
 const frame=useRef<HTMLIFrameElement>(null),params=useSearchParams();
 const requestedKpi=params?.get('kpi')??'';
 useEffect(()=>{clearKpiSessions();},[]);
 useEffect(()=>{
  const send=()=>{const element=frame.current;if(!element)return;const rect=element.getBoundingClientRect();const style=getComputedStyle(document.documentElement);
   const tokens=Object.fromEntries(['--bg','--surface','--surface-soft','--text','--muted','--line','--accent','--accent-soft','--button-foreground','--radius','--shadow'].map(key=>[key,style.getPropertyValue(key).trim()]));
   element.contentWindow?.postMessage({type:'pm-kpi-theme',dark,tokens,font:getComputedStyle(document.body).fontFamily,viewportTop:Math.max(0,-rect.top),viewportHeight:Math.max(240,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top))},location.origin);
   element.contentWindow?.postMessage({type:'pm-kpi-locale',language},location.origin);
  };
  let scheduled=0;const schedule=()=>{if(!scheduled)scheduled=requestAnimationFrame(()=>{scheduled=0;send();});};
  const receive=(event:MessageEvent)=>{if(event.origin!==location.origin||event.source!==frame.current?.contentWindow)return;
   if(event.data?.type==='pm-kpi-ready'){send();frame.current?.contentWindow?.postMessage({type:'pm-kpi-host-ready'},location.origin);}
   if(event.data?.type==='pm-kpi-import-file'&&event.data.file instanceof File){const requestId=event.data.requestId;if(typeof requestId!=='string'||requestId.length>100)return;const source=frame.current?.contentWindow;const respond=(result:object)=>{if(source&&source===frame.current?.contentWindow)source.postMessage({type:'pm-kpi-import-parsed',requestId,...result},location.origin);};void readImportFile(event.data.file,2000).then(rows=>respond({rows})).catch(e=>respond({error:e instanceof Error?e.message:'Could not parse the selected file.'}));}
   if(event.data?.type==='pm-kpi-export-xlsx'&&Array.isArray(event.data.rows)&&event.data.rows.length<=20000){void exportFile('kpi-export',event.data.headers,event.data.rows,'xlsx').catch(e=>frame.current?.contentWindow?.postMessage({type:'pm-kpi-file-error',error:String(e)},location.origin));}
   if(event.data?.type==='pm-kpi-size'&&Number.isFinite(event.data.height)&&event.data.height>0&&event.data.height<200000){frame.current!.style.height=Math.ceil(event.data.height)+'px';schedule();}
  };
  const themeObserver=new MutationObserver(schedule);themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['class','style']});
  window.addEventListener('message',receive);window.addEventListener('scroll',schedule,{passive:true});window.addEventListener('resize',schedule);send();frame.current?.contentWindow?.postMessage({type:'pm-kpi-host-ready'},location.origin);
  return()=>{themeObserver.disconnect();window.removeEventListener('message',receive);window.removeEventListener('scroll',schedule);window.removeEventListener('resize',schedule);cancelAnimationFrame(scheduled);};
 },[dark,language]);
 return <iframe ref={frame} className="kpi-frame" title="Smart KPI" src={'/api/kpi-app/index.html'+(requestedKpi?'?kpi='+encodeURIComponent(requestedKpi):'')} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals"/>;
}
