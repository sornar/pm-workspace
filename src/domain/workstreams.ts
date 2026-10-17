import {DEFAULT_WORKSTREAM_TEAM_ID,WORKSTREAMS,WORKSTREAM_LABEL,type State,type WorkstreamDefinition} from './model.ts';
import {fail} from './validation.ts';

export const workstreamNameKey=(name:string)=>name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const withLegacyTeam=(value:WorkstreamDefinition|Record<string,unknown>):WorkstreamDefinition=>({...value,teamId:typeof value.teamId==='string'&&value.teamId.trim()?value.teamId:DEFAULT_WORKSTREAM_TEAM_ID} as WorkstreamDefinition);

/** Read the current catalog, with legacy audit reconstruction until migration. */
export function getWorkstreams(state:Pick<State,'activity'|'current'>):WorkstreamDefinition[]{
 if(state.current)return state.current.filter(r=>r.kind==='workstream').map(r=>withLegacyTeam(r.body));
 const catalog=new Map<string,WorkstreamDefinition>(WORKSTREAMS.map(id=>[id,{id,teamId:DEFAULT_WORKSTREAM_TEAM_ID,name:WORKSTREAM_LABEL[id],description:'',version:1}]));
 const events=state.activity.filter(e=>e.action==='CREATE_WORKSTREAM'||e.action==='UPDATE_WORKSTREAM'||e.action==='SET_WORKSTREAM_ACTIVE')
  .sort((a,b)=>Number((a.changes.workstream as WorkstreamDefinition|undefined)?.version??0)-Number((b.changes.workstream as WorkstreamDefinition|undefined)?.version??0));
 for(const event of events){
  const raw=event.changes.workstream as WorkstreamDefinition|undefined,value=raw?withLegacyTeam(raw):undefined;
  const previous=catalog.get(event.entityId);
  if(!value||value.id!==event.entityId||typeof value.teamId!=='string'||!value.teamId.trim()||value.teamId.length>250||typeof value.name!=='string'||!value.name.trim()||value.name.length>100||
   typeof value.description!=='string'||value.description.length>1000||(value.active!==undefined&&typeof value.active!=='boolean')||!Number.isSafeInteger(value.version)||
   (event.action==='CREATE_WORKSTREAM'?(!!previous||value.version!==1):(!previous||value.version!==previous.version+1))||
   (previous&&value.teamId!==previous.teamId))
   fail('WORKSTREAM_DATA','ประวัติกลุ่มงานไม่ถูกต้อง กรุณาติดต่อผู้ดูแล',503);
  catalog.set(value.id,{...value});
 }
 return [...catalog.values()];
}
