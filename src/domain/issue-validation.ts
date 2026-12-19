import {fail,identifier as parseId,record,text} from './validation.ts';
import {FEATURE_STAGES,ISSUE_SEVERITIES,ISSUE_STATUSES,ISSUE_TYPES,type IssueCommand} from './issue-model.ts';
import {PRIORITIES} from './model.ts';

type Parser=(raw:unknown)=>unknown;
const identifier=(value:unknown)=>parseId(value);
const invalid=():never=>fail('VALIDATION','Invalid issue field.');
const string=(max:number,empty=false)=>(value:unknown)=>text(value,'Issue',max,empty);
const optional=(parse:Parser)=>(value:unknown)=>value===undefined?undefined:parse(value);
const option=(items:readonly string[])=>(v:unknown)=>typeof v==='string'&&items.includes(v)?v:invalid();
const boolean=(v:unknown)=>typeof v==='boolean'?v:invalid();
const integer=(min:number,max=Number.MAX_SAFE_INTEGER)=>(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max?v:invalid();
const maybeId=(v:unknown)=>v===''?'':identifier(v);
const list=(max:number,parse:Parser)=>(v:unknown)=>{
 if(!Array.isArray(v)||v.length>max)invalid();
 return (v as unknown[]).map(parse);
};
const fields=(schema:Record<string,Parser>)=>(value:unknown)=>{
 const source=record(value),output:Record<string,unknown>={};
 if(Object.keys(source).some(key=>!Object.hasOwn(schema,key)))invalid();
 for(const [key,parse] of Object.entries(schema)){
  const field=parse(Object.hasOwn(source,key)?source[key]:undefined);
  if(field!==undefined)output[key]=field;
 }
 return output;
};
const limits=(v:unknown)=>{
 const minutes=integer(1,96000);
 const out=fields({ackMinutes:minutes,resolutionMinutes:minutes})(v);
 if(Number(out.ackMinutes)>Number(out.resolutionMinutes))invalid();
 return out;
};
const targetVersion=(v:unknown)=>{
 const value=text(v,'Version',48,true);
 if(value&&!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value))invalid();
 return value;
};
const url=(v:unknown)=>{
 const raw=text(v,'URL',2048);
 let link:URL;
 try{link=new URL(raw);}catch{return invalid();}
 if(link.protocol!=='https:'||!link.hostname||link.username||link.password||link.href.length>2048)invalid();
 return link.href;
};
const links=optional(list(5,url));
const reason=string(500);
const base={id:identifier,version:integer(1)};
const description=string(4000);
const details={title:string(180),description,severity:option(ISSUE_SEVERITIES)};
const relations={projectId:optional(maybeId),taskIds:optional(list(100,identifier)),kpiIds:optional(list(100,integer(1)))};
const rcaText=string(1000,true);
const rca=fields({rootCause:rcaText,corrective:rcaText,preventive:rcaText,whys:list(5,rcaText)});
const filter=string(180,true);
const schemas:Record<IssueCommand['type'],Record<string,Parser>>={
 'issue.create':{...details,issueType:option(ISSUE_TYPES),teamId:optional(maybeId),confidential:optional(boolean),...relations,links},
 'issue.config':{version:integer(0),limits:fields(Object.fromEntries(ISSUE_SEVERITIES.map(k=>[k,limits]))),defaultTeamId:maybeId,reason},
 'issue.filters':{version:integer(0),filters:list(12,fields({name:string(180),query:filter,teamId:filter,type:filter,severity:filter,status:filter,scope:filter}))},
 'issue.read':{notificationIds:list(100,string(256))},
 'issue.edit':{...base,...details},
 'issue.triage':{...base,priority:option(PRIORITIES),severity:option(ISSUE_SEVERITIES),assigneeId:maybeId,
  targetVersion:optional(targetVersion),participantIds:optional(list(100,identifier)),limits:optional(limits),reason:optional(string(500,true))},
 'issue.status':{...base,status:option(ISSUE_STATUSES),reason:optional(string(500,true)),resolution:optional(string(2000,true)),rca:optional(rca),pause:optional(boolean)},
 'issue.comment':{...base,text:description,internal:optional(boolean),replyTo:optional(maybeId),mentions:optional(list(100,identifier)),links},
 'issue.revise':{...base,text:description,commentId:identifier},
 'issue.watch':{...base,watching:boolean},
 'issue.feature':{...base,stage:option(FEATURE_STAGES.filter(x=>x!=='RELEASED')),value:rcaText,impact:rcaText,effort:rcaText,priority:option(PRIORITIES),targetVersion,reason:optional(string(500,true))},
 'issue.relate':{...base,...relations,duplicateOf:optional(maybeId)},
 'issue.transfer':{...base,teamId:identifier,reason},
 'issue.accept':{...base,accept:boolean,reason:optional(string(500,true))},
 'issue.redact':{...base,reason,commentId:optional(maybeId),attachmentId:optional(maybeId)},
 'issue.link':{...base,url}
};

export function validateIssueCommand(raw:unknown):IssueCommand {
 const {type,...payload}=record(raw);
 if(typeof type!=='string'||!Object.hasOwn(schemas,type))return invalid();
 return {type,...fields(schemas[type as IssueCommand['type']])(payload)} as IssueCommand;
}
