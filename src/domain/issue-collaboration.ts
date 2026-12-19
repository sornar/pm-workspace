import {issueAccess} from './issue-access.ts';
import {issueStore,type StoredIssue,type StoredFile} from './issue-records.ts';
import type {IssueCommand,IssuePermissions} from './issue-model.ts';
import {allow,available,checkVersion,history,required} from './issue-workflow.ts';
import type {Member,State} from './model.ts';

export function addLinks(row:StoredIssue,links:string[],actorId:string,now:string,commentId?:string){
 required(row.attachments.length+links.length<=5);
 for(const url of links)row.attachments.push({id:crypto.randomUUID(),name:url,url,mime:'text/uri-list',
  bytes:0,authorId:actorId,createdAt:now,...(commentId?{commentId}:{})});
}
export function comment(row:StoredIssue,c:Extract<IssueCommand,{type:'issue.comment'}>,actorId:string,now:string,p:IssuePermissions){
 const internal=Boolean(c.internal);
 allow(p.comment&&(!internal||p.internal));
 const allowed=internal?p.internalMentionIds:p.mentionIds;
 const mentions=[...new Set(c.mentions??[])];
 required(mentions.every(id=>allowed.includes(id)));
 if(c.replyTo){
  const parent=row.comments.find(comment=>comment.id===c.replyTo);
  required(parent&&!parent.redacted&&parent.internal===internal);
 }
 const id=crypto.randomUUID();
 row.comments.push({id,authorId:actorId,createdAt:now,text:c.text,internal,replyTo:c.replyTo??'',mentions,revisions:[],redacted:false});
 addLinks(row,c.links??[],actorId,now,id);
 history(row,actorId,now,'COMMENT','',{internal,mentions,recipients:row.watchers.filter(id=>id!==actorId&&allowed.includes(id))});
 return id;
}
export function revise(row:StoredIssue,c:Extract<IssueCommand,{type:'issue.revise'}>,actorId:string,now:string,p:IssuePermissions){
 const target=row.comments.find(item=>item.id===c.commentId&&(!item.internal||p.internal)&&!item.redacted);
 available(target);
 allow(p.comment&&target.authorId===actorId);
 target.revisions.push({at:now,text:target.text});
 target.text=c.text;
 history(row,actorId,now,'REVISE','',{internal:target.internal});
}
function redactFile(file:StoredFile){
 file.redacted=true;
 file.name='[redacted]';
 delete file.url;
}
export function redact(row:StoredIssue,c:Extract<IssueCommand,{type:'issue.redact'}>,actorId:string,now:string,p:IssuePermissions){
 allow(p.redact);
 required(!c.attachmentId||!c.commentId);
 let internal=false;
 if(c.commentId){
  const target=row.comments.find(item=>item.id===c.commentId&&!item.redacted);
  available(target);
  internal=target.internal;
  target.redacted=true;
  target.revisions=[];
  target.text='[redacted]';
  target.mentions=[];
  row.attachments.filter(file=>file.commentId===target.id).forEach(redactFile);
 }else if(c.attachmentId){
  const file=row.attachments.find(item=>item.id===c.attachmentId&&!item.redacted);
  available(file);
  internal=row.comments.some(item=>item.id===file.commentId&&item.internal);
  redactFile(file);
 }else {
  row.redacted=true;
  row.title='[redacted]';
  row.description='[redacted]';
  row.resolution=row.resolution?'[redacted]':'';
  row.rca={rootCause:'',corrective:'',preventive:'',whys:[]};
  if(row.feature)row.feature={stage:row.feature.stage,value:'',impact:'',effort:''};
  for(const entry of row.history)if(entry.reason)entry.reason='[redacted]';
 }
 history(row,actorId,now,'REDACT',c.reason,{internal});
}

function fileContext(state:State,actor:Member,id:string){
 const access=issueAccess(state,actor),store=issueStore(state),core=store.byId(id);
 available(core&&access.canRead(core));
 const row=store.full(core!);
 const visible=(commentId?:string)=>!commentId||row.comments.some(c=>c.id===commentId&&!c.redacted&&(!c.internal||access.internal(core!)));
 return {row,store,visible,access};
}
export function issueAttachmentTarget(state:State,actor:Member,id:string,commentId?:string){
 const {row,visible,access}=fileContext(state,actor,id);
 available(visible(commentId));
 allow(access.permissions(row).attach);
 if(commentId)allow(row.comments.some(c=>c.id===commentId&&c.authorId===actor.id));
 return {version:row.version,count:row.attachments.length};
}
export interface IncomingFile {
 id:string;name:string;bytes:number;mime:string;objectKey:string;commentId?:string
}
export function attachIssueFile(state:State,actor:Member,id:string,version:number,file:IncomingFile,now:string){
 const target=issueAttachmentTarget(state,actor,id,file.commentId);
 checkVersion(version,target.version);
 const {row,store}=fileContext(state,actor,id);
 required(target.count<5&&Number.isSafeInteger(file.bytes)&&file.bytes>0&&file.bytes<=5*1024*1024);
 required(file.objectKey&&file.name&&file.id&&!row.attachments.some(item=>item.id===file.id));
 required(['image/jpeg','image/png','image/webp','application/pdf','application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(file.mime));
 row.version++;
 row.updatedAt=now;
 const {objectKey,name,bytes,mime,commentId}=file;
 row.attachments.push({objectKey,name,bytes,mime,authorId:actor.id,id:file.id,createdAt:now,...(commentId?{commentId}:{})});
 history(row,actor.id,now,'ATTACH','',{internal:row.comments.some(c=>c.id===commentId&&c.internal)});
 store.save(row);
 return {id,version:row.version};
}
export function issueFile(state:State,actor:Member,id:string,fileId:string){
 const {row,visible}=fileContext(state,actor,id);
 const file=row.attachments.find(f=>f.id===fileId&&!f.redacted&&f.objectKey&&visible(f.commentId));
 available(file);
 return {...file,objectKey:file.objectKey!};
}
