/** Operator release step: dry-run by default; creates only unpublished proposals. */
import {loadConfig} from '../server/config.ts';
import {PostgresStateStore} from '../server/postgres-state.ts';
import {PostgresKpiStore} from '../server/kpi-store.ts';
import {Repository} from '../server/store.ts';
import {applyCommand,commandHash} from '../src/domain/engine.ts';
import {getWorkstreams} from '../src/domain/workstreams.ts';
import {planningDocuments} from '../src/domain/planning-selectors.ts';
import {validateState} from '../src/domain/state-validation.ts';
import type {TeamDefinition} from '../src/domain/model.ts';

const cfg=loadConfig([]);
if(cfg.mode!=='google'||cfg.origin!=='https://smartkpi.vercel.app')throw Error('Expected canonical production configuration.');
const store=new PostgresStateStore(cfg.controlUrl!,cfg.workspaceScopeId),kpis=new PostgresKpiStore(cfg.kpiUrl!,cfg.workspaceScopeId),repository=new Repository(store);
try {
 const before=await repository.read();
 const configured=(process.env.BOOTSTRAP_PM_EMAIL??'').toLowerCase();
 const candidates=before.members.filter(m=>m.active&&m.role==='PM');
 const actor=candidates.find(m=>m.email.toLowerCase()===configured)??(candidates.length===1?candidates[0]:undefined);
 if(!actor)throw Error('Configured active bootstrap PM is required.');
 const teams:TeamDefinition[]=(await kpis.teams()).map(t=>({id:t.team_id,name:t.team_name,sortOrder:t.sort_order,active:t.is_active}));
 const pending=getWorkstreams(before).filter(w=>w.active!==false&&teams.some(t=>t.id===w.teamId&&t.active)&&!planningDocuments(before).some(d=>d.kind==='template'&&d.workstream===w.id));
 console.log(JSON.stringify({mode:process.argv.includes('--apply')?'apply':'dry-run',proposals:pending.map(w=>({id:w.id,name:w.name})),projectsUnchanged:true,actualUnchanged:true}));
 if(process.argv.includes('--apply')&&pending.length){
  const command={type:'PROPOSE_DEFAULT_TEMPLATES' as const},requestId='release-project-template-defaults-v1';
  await repository.transact(async state=>{
   const receipt=await repository.receipt(actor.id,requestId);
   if(receipt){if(receipt.requestHash!==commandHash(command))throw Error('Release receipt conflict.');return {state,result:receipt.result};}
   const applied=applyCommand(state,actor.id,{requestId,command},new Date().toISOString(),teams);validateState(applied.state);return applied;
  });
  const after=await repository.read();
  if(JSON.stringify(after.projects)!==JSON.stringify(before.projects)||JSON.stringify(after.tasks)!==JSON.stringify(before.tasks)||JSON.stringify(after.fte)!==JSON.stringify(before.fte))throw Error('Unexpected business-state change; inspect release before continuing.');
  console.log(JSON.stringify({verified:true,draftTemplates:planningDocuments(after).filter(d=>d.kind==='template'&&d.status==='DRAFT').length}));
 }
}finally{await store.close();await kpis.close();}
