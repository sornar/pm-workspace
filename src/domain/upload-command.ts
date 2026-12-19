import {fail,identifier,record,text} from './validation.ts';

export const ISSUE_FILE_LIMIT=5*1024*1024;
export const ISSUE_FORMATS={
 'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp'],
 'application/pdf':['pdf'],'application/vnd.ms-excel':['xls'],
 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['xlsx']
} as const;
export type UploadCommand=
 | {type:'file.reserve';issueId:string;commentId?:string;name:string;bytes:number;mime:string}
 | {type:'file.complete';reservationId:string};
export function parseUpload(raw:unknown):UploadCommand{
 const c=record(raw);
 if(c.type==='file.complete'&&Object.keys(c).length===2)return {type:c.type,reservationId:identifier(c.reservationId)};
 if(c.type!=='file.reserve'||Object.keys(c).some(k=>!['type','issueId','commentId','name','bytes','mime'].includes(k)))fail('VALIDATION','Invalid upload request.');
 const name=text(c.name,'File name',128),mime=text(c.mime,'Content type',120);
 const ext=name.slice(name.lastIndexOf('.')+1).toLowerCase();
 const allowed:readonly string[]=Object.hasOwn(ISSUE_FORMATS,mime)?ISSUE_FORMATS[mime as keyof typeof ISSUE_FORMATS]:[];
 if(!name.includes('.')||/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(name)||!allowed.includes(ext)||typeof c.bytes!=='number'||!Number.isSafeInteger(c.bytes)||c.bytes<1||c.bytes>ISSUE_FILE_LIMIT)fail('VALIDATION','Unsupported file or file too large.');
 return {type:c.type,issueId:identifier(c.issueId),...(c.commentId===undefined?{}:{commentId:identifier(c.commentId)}),bytes:c.bytes,name,mime};
}
