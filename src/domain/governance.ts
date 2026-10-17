import type {State,Member,CommandResult} from './model.ts';
import {fail,record,text,identifier,dateOnly} from './validation.ts';
import {actorScope as deriveActorScope,accessEnforced,canManageProject,canReadProject,type ActorScope} from './access.ts';
export interface GovernanceFields {kind:'RISK'|'DECISION';projectId:string;title:string;ownerId:string;description:string;mitigation:string;likelihood:number;impact:number;dueDate:string;status:'OPEN'|'MONITORING'|'CLOSED';}
export interface GovernanceRecord extends GovernanceFields {id:string;version:number;createdBy:string;createdAt:string;updatedAt:string;outcome:'PROPOSED'|'APPROVED'|'REJECTED';rationale:string;decidedBy:string;decidedAt:string;}
export type GovernanceCommand={type:'CREATE_GOVERNANCE';fields:GovernanceFields}|{type:'UPDATE_GOVERNANCE';id:string;version:number;fields:GovernanceFields}|{type:'DECIDE_GOVERNANCE';id:string;version:number;outcome:'APPROVED'|'REJECTED';rationale:string};
export function parseGovernanceFields(value:unknown):GovernanceFields {
 const o=record(value),allowed=['kind','projectId','title','ownerId','description','mitigation','likelihood','impact','dueDate','status'];
 if(Object.keys(o).some(k=>!allowed.includes(k)))fail('VALIDATION','Unsupported governance field');
 if(o.kind!=='RISK'&&o.kind!=='DECISION')fail('VALIDATION','Choose risk or decision');
 if(!['OPEN','MONITORING','CLOSED'].includes(String(o.status)))fail('VALIDATION','Invalid risk status');
 for(const field of ['likelihood','impact'])if(typeof o[field]!=='number'||!Number.isInteger(o[field])||Number(o[field])<1||Number(o[field])>5)fail('VALIDATION','Risk scores must be integers from 1 to 5');
 const fields:GovernanceFields={kind:o.kind,projectId:identifier(o.projectId),title:text(o.title,'title'),ownerId:identifier(o.ownerId),description:text(o.description,'description',4000),mitigation:text(o.mitigation,'mitigation',4000,true),likelihood:Number(o.likelihood),impact:Number(o.impact),dueDate:dateOnly(o.dueDate),status:o.status as GovernanceFields['status']};
 if(fields.kind==='RISK'&&!fields.mitigation)fail('VALIDATION','Describe the mitigation or next action');
 return fields;
}
/** Read materialized governance; legacy Sheets reconstruct it from the audit ledger. */
export function getGovernance(state:Pick<State,'activity'|'current'>):GovernanceRecord[]{
 if(state.current)return state.current.filter(r=>r.kind==='governance').map(r=>structuredClone(r.body) as unknown as GovernanceRecord);
 const records=new Map<string,GovernanceRecord>();
 const events=state.activity.filter(e=>['CREATE_GOVERNANCE','UPDATE_GOVERNANCE','DECIDE_GOVERNANCE'].includes(e.action)).sort((a,b)=>a.result.version-b.result.version);
 for(const event of events){
  const item=event.changes.governance as GovernanceRecord|undefined,previous=records.get(event.entityId);
  if(!item||item.id!==event.entityId||item.version!==event.result.version||item.version!==(previous?previous.version+1:1)||(event.action==='CREATE_GOVERNANCE')!==!previous)fail('GOVERNANCE_DATA','Invalid governance history',503);
  parseGovernanceFields(itemFields(item));
  if(!['PROPOSED','APPROVED','REJECTED'].includes(item.outcome))fail('GOVERNANCE_DATA','Invalid decision outcome',503);
  records.set(item.id,structuredClone(item));
 }
 return [...records.values()];
}
export function itemFields(item:GovernanceRecord):GovernanceFields {const {kind,projectId,title,ownerId,description,mitigation,likelihood,impact,dueDate,status}=item;return {kind,projectId,title,ownerId,description,mitigation,likelihood,impact,dueDate,status};}
export function applyGovernance(state:State,actor:Member,c:GovernanceCommand,now:string,actorScope?:ActorScope):{result:CommandResult;detail:string;changes:Record<string,unknown>}{
 const scope=actorScope??deriveActorScope(state.access,actor);const enforced=accessEnforced(state);
 const previous=c.type==='CREATE_GOVERNANCE'?undefined:getGovernance(state).find(r=>r.id===c.id);
 if(c.type!=='CREATE_GOVERNANCE'){
  if(!previous)fail('NOT_FOUND','Governance record not found',404);
  if(previous.version!==c.version)fail('CONFLICT','Record changed; refresh before saving',409);
 }
 let item:GovernanceRecord;
 if(c.type==='DECIDE_GOVERNANCE'){
  const project=state.projects.find(row=>row.id===previous!.projectId);
  const mayDecide=enforced?Boolean(project&&canManageProject(state,scope,project)):actor.role==='PM';
  if(!mayDecide)fail('FORBIDDEN','You cannot decide governance for this project',403);
  if(previous!.kind!=='DECISION'||previous!.outcome!=='PROPOSED')fail('INVALID_STATE','Only proposed decisions can be decided',409);
  if(state.projects.find(p=>p.id===previous!.projectId)?.archived)fail('INVALID_STATE','Restore the project before deciding',409);
  item={...previous!,outcome:c.outcome,rationale:c.rationale,decidedBy:actor.id,decidedAt:now,updatedAt:now,version:previous!.version+1};
 }else{
  const f=c.fields,project=state.projects.find(p=>p.id===f.projectId);
  if(!project||project.archived)fail('VALIDATION','Select an active project');
  if(!state.members.some(m=>m.id===f.ownerId&&m.active))fail('VALIDATION','Select an active owner');
  if(enforced&&!canReadProject(state,scope,project))fail('FORBIDDEN','This project is outside your Team scope',403);
  const privileged=enforced?canManageProject(state,scope,project):actor.role==='PM';
  if(!privileged&&(f.ownerId!==actor.id||(previous&&previous.ownerId!==actor.id)))fail('FORBIDDEN','Members can manage only records they own',403);
  if(previous&&(previous.kind!==f.kind||previous.projectId!==f.projectId))fail('VALIDATION','Record kind and project cannot change');
  if(previous?.kind==='DECISION'&&previous.outcome!=='PROPOSED')fail('INVALID_STATE','Final decisions are immutable; propose a new decision',409);
  item=previous?{...previous,...f,version:previous.version+1,updatedAt:now}:{...f,id:`gov_${crypto.randomUUID()}`,version:1,createdBy:actor.id,createdAt:now,updatedAt:now,outcome:'PROPOSED',rationale:'',decidedBy:'',decidedAt:''};
 }
 return {result:{id:item.id,version:item.version},detail:`${c.type}: ${item.title}`,changes:{...(previous?{before:previous}:{}),governance:item}};
}
