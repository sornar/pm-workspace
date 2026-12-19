import {randomUUID} from 'node:crypto';
import {storageSession} from './issue-storage-session.ts';
import type {CommandResult,Member,State} from '../src/domain/model.ts';
import {attachIssueFile,issueAttachmentTarget,issueFile} from '../src/domain/issues.ts';
import {fail,identifier,record} from '../src/domain/validation.ts';
import {ISSUE_FILE_LIMIT,ISSUE_FORMATS,type UploadCommand} from '../src/domain/upload-command.ts';

export interface IssueStorage {
 origin:string;
 budget:number;
 check():Promise<boolean>;
 upload(path:string):Promise<string>;
 download(path:string,name:string):Promise<string>;
 read(path:string):Promise<Buffer>;
}
const unavailable=():never=>fail('STORAGE_UNAVAILABLE','Private file storage is unavailable. Use a link instead.',503);
const invalid=():never=>fail('VALIDATION','Invalid attachment.');
const denied=():never=>fail('NOT_FOUND','Attachment unavailable.',404);
const bucket='issue-files';
const lifetime=10*60*1000;
type Reservation=Extract<UploadCommand,{type:'file.reserve'}>&{
 owner:string;objectKey:string;createdAt:string;completed:boolean
};
const reservations=(state:State)=>state.current?.filter(r=>r.kind==='issue-reservation').map(r=>({id:r.entityId,file:r.body.document as Reservation}))??[];

// No fallback to an application-wide service key. A dedicated storage identity,
// private bucket with a hard limit, and a bounded free allocation are all required.
export function issueStorage(env:Readonly<Record<string,string|undefined>>=process.env):IssueStorage|undefined{
 const origin=env.ISSUE_STORAGE_URL,budget=Number(env.ISSUE_STORAGE_BUDGET_BYTES);
 if(!origin||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin)||
    !Number.isSafeInteger(budget)||budget<ISSUE_FILE_LIMIT||budget>500_000_000)return;
 const connect=storageSession(origin,env);
 if(!connect)return;
 const files=async()=>(await connect())?.from(bucket)??unavailable();
 const signed=(path:string|undefined,key:string,upload=false)=>{
  if(!path||!URL.canParse(path))return unavailable();
  const url=new URL(path);
  const expected='/storage/v1/object/'+(upload?'upload/':'')+'sign/'+bucket+'/'+key;
  if(url.origin!==origin||url.username||url.password||url.pathname!==expected||
     url.hash||url.searchParams.getAll('token').length!==1||!url.searchParams.get('token'))return unavailable();
  return path;
 };
 return {
  origin,budget,
  async check(){
   try{
    const storage=await connect();
    if(!storage)return false;
    const {data,error}=await storage.getBucket(bucket);
    return !error&&data?.id===bucket&&data.public===false&&Number(data.file_size_limit)===ISSUE_FILE_LIMIT&&
     data.allowed_mime_types?.length===Object.keys(ISSUE_FORMATS).length&&new Set(data.allowed_mime_types).size===Object.keys(ISSUE_FORMATS).length&&data.allowed_mime_types.every(mime=>Object.hasOwn(ISSUE_FORMATS,mime));
   }catch{return false;}
  },
  async upload(key){return signed((await (await files()).createSignedUploadUrl(key,{upsert:false})).data?.signedUrl,key,true);},
  async download(key,name){return signed((await (await files()).createSignedUrl(key,60,{download:name})).data?.signedUrl,key);},
  async read(key){
   const {data,error}=await (await files()).download(key);
   if(error||!data||data.size>ISSUE_FILE_LIMIT)return invalid();
   return Buffer.from(await data.arrayBuffer());
  }
 };
}
// Only this authenticated, single-use worker can connect to the exact private upload
// path. The main document and the public build never need a Storage origin or token.
export function uploadWorker(storage:IssueStorage|undefined){
 const origin=storage?.origin;
 if(!origin||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origin))return unavailable();
 const path='/storage/v1/object/upload/sign/issue-files/';
 return {
  policy:"default-src 'none'; connect-src "+origin+path+"; base-uri 'none'; frame-ancestors 'none'",
  script:`'use strict';
self.onmessage=async ({data})=>{
 let success=false;
 try{
  const {file,url}=data,target=new URL(url);
  if(!(file instanceof File)||file.size<1||file.size>${ISSUE_FILE_LIMIT}||
     target.origin!==${JSON.stringify(origin)}||target.username||target.password||
     !target.pathname.startsWith(${JSON.stringify(path)})||!target.searchParams.get('token'))throw Error();
  const response=await fetch(url,{method:'PUT',body:file,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
   headers:{'content-type':file.type,'x-upsert':'false'},signal:AbortSignal.timeout(90000)});
  success=response.ok;
 }catch{}
 self.postMessage(success);
 self.close();
};`
 };
}

export function fileCapacity(storage:IssueStorage|undefined,state:State,admin:boolean){
 if(!storage)return {enabled:false};
 // An unused signed upload can still be consumed. Reserve its maximum until
 // an operator reconciles orphaned objects. Never delete evidence on expiry.
 const used=reservations(state).reduce((n,{file})=>n+(file.completed?file.bytes:ISSUE_FILE_LIMIT),0);
 const remainingBytes=Math.max(0,storage.budget-used);
 return {enabled:remainingBytes>=ISSUE_FILE_LIMIT,...(admin?{remainingBytes}:{})};
}
// Only the optional picker waits for this read. A stalled provider never blocks
// reporting indefinitely. Reserve and complete always recheck the bucket.
export async function availableCapacity(storage:IssueStorage|undefined,state:State,admin:boolean){
 const capacity=fileCapacity(storage,state,admin);
 if(!storage||!capacity.enabled)return capacity;
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const ready=await Promise.race([storage.check(),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),1500);})]);
  return ready?capacity:{enabled:false};
 }catch{return {enabled:false};}
 finally{clearTimeout(timer);}
}
function owned(state:State,actor:Member,id:string,now:number){
 const file=reservations(state).find(r=>r.id===id)?.file;
 if(!file||file.owner!==actor.id||file.completed||!(Date.parse(file.createdAt)<=now&&now<Date.parse(file.createdAt)+lifetime))return denied();
 issueAttachmentTarget(state,actor,file.issueId,file.commentId);
 return file;
}
export async function fileAccess(storage:IssueStorage|undefined,state:State,actor:Member,raw:unknown,now=Date.now()){
 const data=record(raw);
 if(!storage)return unavailable();
 if(data.op==='upload'&&Object.keys(data).length===2){
  const file=owned(state,actor,identifier(data.reservationId),now);
  if(!await storage.check())return unavailable();
  return {url:await storage.upload(file.objectKey)};
 }
 if(data.op==='download'&&Object.keys(data).length===3){
  const file=issueFile(state,actor,identifier(data.issueId),identifier(data.fileId));
  if(!await storage.check())return unavailable();
  return {url:await storage.download(file.objectKey,file.name)};
 }
 return invalid();
}

function contentMatches(file:Reservation,b:Buffer){
 if(b.length!==file.bytes)return false;
 const has=(prefix:string)=>b.subarray(0,prefix.length/2).equals(Buffer.from(prefix,'hex'));
 switch(file.mime){
  case 'image/jpeg':return has('ffd8ff')&&b.subarray(-2).toString('hex')==='ffd9';
  case 'image/png':return has('89504e470d0a1a0a0000000d49484452')&&b.subarray(-8).toString('hex')==='49454e44ae426082';
  case 'image/webp':return b.length>=20&&has('52494646')&&b.readUInt32LE(4)===b.length-8&&b.toString('ascii',8,12)==='WEBP';
  case 'application/pdf':return has('255044462d')&&b.subarray(-1024).includes('%%EOF');
  case 'application/vnd.ms-excel':return has('d0cf11e0a1b11ae1')&&b.length>=512&&
   (b.includes(Buffer.from('Workbook\0','utf16le'))||b.includes(Buffer.from('Book\0','utf16le')));
  case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
   return has('504b0304')&&b.includes('[Content_Types].xml')&&b.includes('xl/workbook.xml')&&
    b.includes(Buffer.from('504b0506','hex'))&&!b.includes('vbaProject.bin');
  default:return false;
 }
}
type ApplyUpload=(state:State,now:string)=>CommandResult;
export async function prepareUpload(storage:IssueStorage|undefined,state:State,actor:Member,c:UploadCommand,now=Date.now()):Promise<ApplyUpload>{
 if(!storage)return unavailable();
 if(c.type==='file.reserve'){
  issueAttachmentTarget(state,actor,c.issueId,c.commentId);
  if(!await storage.check())return unavailable();
  return (draft,at)=>{
   const target=issueAttachmentTarget(draft,actor,c.issueId,c.commentId);
   const unconfirmed=reservations(draft).filter(({file})=>file.owner===actor.id&&!file.completed&&Date.parse(file.createdAt)+86400000>Date.parse(at));
   if(unconfirmed.length>=5)fail('CAPACITY','Pending uploads require review. Use a link instead.',409);
   const pending=reservations(draft).filter(({file})=>file.issueId===c.issueId&&!file.completed&&Date.parse(file.createdAt)+lifetime>Date.parse(at));
   if(target.count+pending.length>=5)fail('VALIDATION','At most five attachments per issue.');
   if(!fileCapacity(storage,draft,false).enabled)fail('CAPACITY','Use a link instead. Private storage is full.',409);
   const id=randomUUID(),ext=c.name.split('.').at(-1)!.toLowerCase();
   const document:Reservation={...c,owner:actor.id,objectKey:randomUUID()+'/'+randomUUID()+'.'+ext,createdAt:at,completed:false};
   (draft.current??=[]).push({id:'issue-reservation:'+id,kind:'issue-reservation',entityId:id,body:{document}});
   return {id,version:1};
  };
 }
 const entry=owned(state,actor,c.reservationId,now);
 if(!await storage.check())return unavailable();
 if(!contentMatches(entry,await storage.read(entry.objectKey)))return invalid();
 return (draft,at)=>{
  const file=owned(draft,actor,c.reservationId,Date.parse(at));
  if(entry.objectKey!==file.objectKey)return denied();
  const {version}=issueAttachmentTarget(draft,actor,file.issueId,file.commentId);
  const result=attachIssueFile(draft,actor,file.issueId,version,{id:c.reservationId,name:file.name,bytes:file.bytes,mime:file.mime,objectKey:file.objectKey,commentId:file.commentId},at);
  file.completed=true;
  file.name='';
  return result;
 };
}
