'use client';

import {useEffect,useRef,useState} from 'react';
import {Download,Paperclip,X} from 'lucide-react';
import {api} from '@/lib/client';
import {useI18n} from '@/lib/i18n/provider';
import {ISSUE_FILE_LIMIT,ISSUE_FORMATS} from '@/domain/upload-command';
import type {SessionInfo} from '@/domain/model';
import type {Mutate} from './shared';

type FileRef={id:string;name:string;bytes:number;mime:string};
const accept=Object.keys(ISSUE_FORMATS).join(',');
const label=(file:{name:string;bytes:number})=>file.name+' · '+Math.ceil(file.bytes/1024)+' KB';
async function access(session:SessionInfo,input:Record<string,string>){
 const {url}=await api<{url:string}>('/api/issues/files',{method:'POST',headers:{'X-CSRF-Token':session.csrf},body:JSON.stringify(input)});
 const target=new URL(url);
 const path=input.op==='upload'?'/storage/v1/object/upload/sign/issue-files/':'/storage/v1/object/sign/issue-files/';
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(target.origin)||target.username||target.password||!target.pathname.startsWith(path)||!target.searchParams.get('token'))throw Error('Private storage unavailable.');
 return url;
}
async function prepare(file:File){
 if(!Object.hasOwn(ISSUE_FORMATS,file.type)||file.size===0)throw Error();
 if(!file.type.startsWith('image/')){
  if(file.size>ISSUE_FILE_LIMIT)throw Error();
  return file;
 }
 if(file.size>20*1024*1024)throw Error();
 const bitmap=await createImageBitmap(file);
 try{
  const scale=Math.min(1,2048/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const context=canvas.getContext('2d');
  if(!context)throw Error();
  context.drawImage(bitmap,0,0,canvas.width,canvas.height);
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',.86));
  if(!blob||!['image/png','image/webp'].includes(blob.type)||blob.size>ISSUE_FILE_LIMIT)throw Error();
  return new File([blob],file.name.replace(/\.[^.]+$/,'').slice(0,110)+(blob.type==='image/webp'?'.webp':'.png'),{type:blob.type});
 }finally{bitmap.close();}
}

async function putAttachment(url:string,file:File){
 const worker=new Worker('/api/issues/upload-worker.js');
 let timeout:number|undefined;
 try{
  await new Promise<void>((resolve,reject)=>{
   const fail=()=>reject(Error('Upload failed.'));
   timeout=window.setTimeout(fail,95000);
   worker.onmessage=event=>event.data===true?resolve():fail();
   worker.onerror=worker.onmessageerror=fail;
   worker.postMessage({url,file});
  });
 }finally{window.clearTimeout(timeout);worker.terminate();}
}

export async function uploadIssueFiles(mutate:Mutate,session:SessionInfo,issueId:string,files:File[],commentId?:string){
 for(const file of files){
  const reservation=await mutate({type:'file.reserve',issueId,...(commentId?{commentId}:{}),name:file.name,bytes:file.size,mime:file.type},undefined,{deferRefresh:true});
  if(!reservation)throw Error('Upload reservation unavailable.');
  const reservationId=reservation.id;
  const url=await access(session,{op:'upload',reservationId});
  await putAttachment(url,file);
  if(!await mutate({type:'file.complete',reservationId},undefined,{deferRefresh:true}))throw Error('File could not be confirmed.');
 }
}

export function IssueFilePicker({files,onChange,existing=0,onBusy}:{onBusy?:(value:boolean)=>void;files:File[];onChange:(files:File[])=>void;existing?:number}){
 const {language}=useI18n(),th=language==='th';
 const [error,setError]=useState(false),[busy,setBusy]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 async function add(items:FileList|null){
  if(!items?.length||busy)return;
  onBusy?.(true);setBusy(true);setError(false);
  try{
   if(existing+files.length+items.length>5)throw Error();
   const next=[...files];
   for(const file of Array.from(items))next.push(await prepare(file));
   onChange(next);
  }catch{setError(true);}finally{onBusy?.(false);setBusy(false);if(input.current)input.current.value='';}
 }
 useEffect(()=>{
  const form=input.current?.form;
  if(!form)return;
  const paste=(event:ClipboardEvent)=>{
   if(event.clipboardData?.files.length){event.preventDefault();void add(event.clipboardData.files);}
  };
  form.addEventListener('paste',paste);
  return ()=>form.removeEventListener('paste',paste);
 });
 return <div className="issue-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void add(e.dataTransfer.files);}}
  onPaste={e=>{if(!input.current?.form&&e.clipboardData.files.length){e.preventDefault();void add(e.clipboardData.files);}}}>
  <input type="file" ref={input} hidden multiple accept={accept} onChange={e=>void add(e.currentTarget.files)}/>
  <button type="button" className="button secondary small-button" disabled={busy||existing+files.length>=5} onClick={()=>input.current?.click()}>
   <Paperclip size={15}/>{th?'แนบไฟล์':'Choose files'}</button>
  <small>{busy?(th?'กำลังเตรียมไฟล์…':'Preparing…'):(th?'วางภาพด้วย Ctrl+V หรือลากไฟล์มาที่นี่ · ภาพ PDF Excel · สูงสุด 5 ไฟล์ ไฟล์ละ 5 MB':'Paste or drop images, PDF or Excel here · 5 files, 5 MB each')}</small>
  {files.map((file,i)=><div key={i} className="issue-file-row">{label({name:file.name,bytes:file.size})}
   <button type="button" className="icon-button" aria-label={(th?'นำออก ':'Remove ')+file.name} onClick={()=>onChange(files.filter((_,n)=>n!==i))}><X size={14}/></button></div>)}
  {error&&<p role="alert">{th?'ตรวจประเภท ขนาด และจำนวนไฟล์อีกครั้ง':'Check the file types, sizes and count.'}</p>}
 </div>;
}
export function IssueFiles({session,mutate,issueId,commentId,files,existing=files.length,canUpload=true,onChange}:{
 session:SessionInfo;mutate:Mutate;issueId:string;commentId?:string;files:FileRef[];existing?:number;canUpload?:boolean;onChange:()=>void;
}){
 const {language}=useI18n(),th=language==='th';
 const [error,setError]=useState(false),[busy,setBusy]=useState(false);
 async function send(next:File[]){
  if(!next.length||busy)return;
  setBusy(true);setError(false);
  try{await uploadIssueFiles(mutate,session,issueId,next,commentId);}
  catch{setError(true);}finally{setBusy(false);onChange();}
 }
 async function download(fileId:string){
  setError(false);
  try{window.location.assign(await access(session,{op:'download',issueId,fileId}));}catch{setError(true);}
 }
 return <div className="issue-file-list" aria-busy={busy}>
  {files.map(f=><button key={f.id} type="button" className="issue-file-row text-link" onClick={()=>void download(f.id)}><Download size={14}/>{label(f)}</button>)}
  {canUpload&&!busy&&<IssueFilePicker files={[]} existing={existing} onChange={next=>void send(next)}/>}
  {busy&&<small role="status">{th?'กำลังแนบไฟล์…':'Uploading…'}</small>}
  {error&&<p role="alert">{th?'ไฟล์ไม่พร้อมใช้งาน ตรวจรายการก่อนลองอีกครั้ง':'File unavailable. Check the list before retrying.'}</p>}
 </div>;
}
