import type {State} from './model.ts';
import type {PlanningData,PlanningDocument} from './planning-model.ts';
import {accessEnforced,can,type ActorScope} from './access.ts';
export function planningDocuments(state:State):PlanningDocument[]{return (state.current??[]).filter(r=>r.kind==='planning').map(r=>r.body.document as unknown as PlanningDocument).filter(Boolean);}
export function planningData(state:State,actorId:string,pm:boolean,scope?:ActorScope):PlanningData {
 const documents=planningDocuments(state),enforced=accessEnforced(state);
 const visible=(d:PlanningDocument)=>!enforced||!scope||scope.workspaceRole==='WORKSPACE_ADMIN'||scope.visibleTeamIds.has(d.teamId);
 const privileged=(d:PlanningDocument)=>pm||Boolean(enforced&&scope&&can(scope,'planning.manage',d.teamId));
 return structuredClone({templates:documents.filter(d=>d.kind==='template'&&visible(d)&&(privileged(d)||d.createdBy===actorId||d.status==='PUBLISHED')),plans:documents.filter(d=>d.kind==='plan'&&visible(d)&&(privileged(d)||d.createdBy===actorId||d.status==='APPROVED'))}) as PlanningData;
}
