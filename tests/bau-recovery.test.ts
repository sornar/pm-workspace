import test from 'node:test';
import assert from 'node:assert/strict';
import {ApiError} from '../src/lib/client.ts';
import {parseBauEnvelope,type BauEnvelope,type BauOutcome} from '../src/domain/bau-envelope.ts';
import {createBauRecovery,bauRecoveryKey} from '../src/lib/recurring-bau-recovery.ts';

const envelope=(requestId='bau-request-001'):BauEnvelope=>({requestId,command:{type:'SET_BAU_SCHEDULE_STATE',scheduleId:'schedule-a',version:2,status:'PAUSED'}});
const confirm=():BauEnvelope=>({requestId:'bau-confirm-001',command:{type:'CONFIRM_BAU_OCCURRENCES',scheduleId:'schedule-a',expectedVersion:2,
 previewToken:'signed-token',selected:['2026-10-19']}});
const result={id:'schedule-a',version:3};
const occurrence={scheduleId:'schedule-a',originalRecurrenceId:'2026-10-19',taskId:'task-a',dueDate:'2026-10-23',
 createdBy:'alice',createdAt:'2026-10-19T03:00:00Z',calendarVersion:1};
function storage(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,
 setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};}
function mutex(){let pending=Promise.resolve();return async<T>(_key:string,work:()=>Promise<T>):Promise<T>=>{
 const previous=pending;let done!:()=>void;pending=new Promise<void>(resolve=>{done=resolve;});await previous;
 try{return await work();}finally{done();}
};}
const key=bauRecoveryKey('workspace','alice');

test('BA1 journal parser preserves exact supported commands and rejects authority, unknown fields or malformed selections',()=>{
 assert.deepEqual(parseBauEnvelope(envelope()),envelope());assert.deepEqual(parseBauEnvelope(confirm()),confirm());
 for(const invalid of [{...envelope(),actorId:'pm'},{...envelope(),requestId:'short'},
  {...envelope(),command:{...envelope().command,version:'2'}},
  {...envelope(),command:{...envelope().command,extra:true}},
  {...confirm(),command:{...confirm().command,selected:[]}},
  {...confirm(),command:{...confirm().command,selected:['2026-10-19','2026-10-19']}},
  {...confirm(),command:{...confirm().command,selected:['2026-02-30']}},
  {...envelope(),command:{type:'SKIP_BAU_OCCURRENCE',scheduleId:'schedule-a',version:2,originalRecurrenceId:'2026-10-19',reason:{}}}]){
  assert.throws(()=>parseBauEnvelope(invalid));
 }
 const save={requestId:'bau-save-001',command:{type:'SAVE_BAU_SCHEDULE',definition:{id:'new-a',teamId:'MASTER_ORDER_ALLOCATION',ownerId:'alice',
  task:{title:'New BAU',description:'',workstream:'MASTER_DATA',projectId:'',ownerId:'alice',priority:'NORMAL',estimatedHours:2,requiresReview:false},
  rule:{kind:'MONTHLY_DATE',anchor:'2026-01-01',interval:1,days:['LAST']},dueRule:{kind:'CALENDAR_DAYS',offset:4}}}};
 assert.deepEqual(parseBauEnvelope(save),save);
 assert.throws(()=>parseBauEnvelope({...save,command:{...save.command,definition:{...save.command.definition,role:'ADMIN'}}}));
 assert.throws(()=>parseBauEnvelope({...save,command:{...save.command,definition:{...save.command.definition,
  rule:{...save.command.definition.rule,timezone:'UTC'}}}}));
});

test('BA1 recovery persists exact original envelope before dispatch and verifies the matching version result',async()=>{
 const data=storage();let sends=0;
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async input=>{sends++;assert.deepEqual(JSON.parse(data.getItem(key)!),input);return result;},outcome:async()=>({status:'unfinished'})});
 assert.deepEqual(await writer.write(envelope(),'csrf'),result);assert.equal(sends,1);assert.equal(writer.pending(),null);
});
test('BA1 lost-response Confirm restores receipt without another POST or replacement request ID',async()=>{
 const data=storage();let sends=0,checks=0;
 const ports={storage:data,key,lock:mutex(),owns:()=>true,
  send:async()=>{sends++;throw new ApiError(0,'NETWORK','Lost','unknown');},
  outcome:async(requestId:string):Promise<BauOutcome>=>{checks++;assert.equal(requestId,confirm().requestId);return {status:'completed',result:[occurrence]};}};
 await assert.rejects(createBauRecovery(ports).write(confirm(),'csrf'));
 const restored=createBauRecovery(ports);
 assert.deepEqual(await restored.check(),{status:'completed',result:[occurrence]});
 assert.equal(restored.pending(),null);assert.equal(sends,1);assert.equal(checks,1);
});
test('BA1 explicit retry checks first and reuses only the saved envelope',async()=>{
 const data=storage(),events:string[]=[],sent:BauEnvelope[]=[];let lost=true;
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async input=>{events.push('POST');sent.push(input);if(lost)throw new ApiError(503,'UNAVAILABLE','Unknown','unknown');return result;},
  outcome:async()=>{events.push('GET');return {status:'unfinished'};}});
 await assert.rejects(writer.write(envelope(),'csrf'));
 await assert.rejects(writer.write(envelope('replacement-001'),'csrf'),/previous|pending|Resolve/i);
 lost=false;assert.deepEqual(await writer.retry('csrf'),result);
 assert.deepEqual(events,['POST','GET','POST']);assert.deepEqual(sent,[envelope(),envelope()]);
});
test('BA1 corrupt, unavailable or unverifiable storage and missing locks dispatch nothing',async()=>{
 for(const mode of ['corrupt','throw','mismatch','lock'] as const){
  const data=storage();let sends=0;
  if(mode==='corrupt')data.values.set(key,'{broken');
  if(mode==='throw')data.setItem=()=>{throw Error('Storage denied');};
  if(mode==='mismatch')data.setItem=()=>{};
  const writer=createBauRecovery({storage:data,key,lock:mode==='lock'?undefined:mutex(),owns:()=>true,
   send:async()=>{sends++;return result;},outcome:async()=>({status:'unfinished'})});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(sends,0,mode);
  if(mode==='corrupt')assert.equal(data.getItem(key),'{broken');
 }
});
test('BA1 malformed success or mismatched occurrence sets preserve the original journal',async()=>{
 for(const invalid of [[],[occurrence,occurrence],[{...occurrence,taskId:''}],[{...occurrence,scheduleId:'other'}],
  [{...occurrence,originalRecurrenceId:'2026-10-26'}],{id:'schedule-a',version:3}]){
  const data=storage(),writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
   send:async()=>invalid,outcome:async()=>({status:'completed',result:invalid} as BauOutcome)});
  await assert.rejects(writer.write(confirm(),'csrf'));assert.ok(writer.pending());
  await assert.rejects(writer.check());assert.ok(writer.pending());
 }
 for(const invalid of [{id:'other',version:3},{id:'schedule-a',version:0},null]){
  const data=storage(),writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
   send:async()=>invalid,outcome:async()=>({status:'unfinished'})});
  await assert.rejects(writer.write(envelope(),'csrf'));assert.ok(writer.pending());
 }
});
test('BA1 definite first denial clears only its own journal; denial after uncertainty never clears it',async()=>{
 const data=storage();let uncertain=false;
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async()=>{throw uncertain?new ApiError(0,'NETWORK','Unknown','unknown'):new ApiError(403,'FORBIDDEN','Denied');},
  outcome:async()=>{throw new ApiError(403,'FORBIDDEN','Membership revoked');}});
 await assert.rejects(writer.write(envelope(),'csrf'));assert.equal(writer.pending(),null);
 uncertain=true;await assert.rejects(writer.write(envelope(),'csrf'));uncertain=false;
 await assert.rejects(writer.check());await assert.rejects(writer.retry('csrf'));assert.ok(writer.pending());
});
test('BA1 actor/workspace changes block queued dispatch and retain a response for its original owner',async()=>{
 assert.notEqual(key,bauRecoveryKey('workspace','bob'));assert.notEqual(key,bauRecoveryKey('other','alice'));
 for(const phase of ['queued','response'] as const){
  const data=storage();let owns=true,sends=0;
  const writer=createBauRecovery({storage:data,key,owns:()=>owns,
   lock:async<T>(_key:string,work:()=>Promise<T>)=>{if(phase==='queued')owns=false;return work();},
   send:async()=>{sends++;owns=false;return result;},outcome:async()=>({status:'completed',result})});
  await assert.rejects(writer.write(envelope(),'csrf'),/changed|scope|session/i);
  assert.equal(sends,phase==='queued'?0:1);
  assert.equal(data.getItem(key)===null,phase==='queued');
 }
});
test('BA1 cross-tab writers serialize and failed cleanup cannot authorize a second write',async()=>{
 const data=storage(),lock=mutex();let active=0,max=0,release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const ports={storage:data,key,lock,owns:()=>true,send:async()=>{active++;max=Math.max(max,active);await wait;active--;return result;},
  outcome:async():Promise<BauOutcome>=>({status:'unfinished'})};
 const a=createBauRecovery(ports).write(envelope(),'csrf'),b=createBauRecovery(ports).write(envelope('second-request-001'),'csrf');
 release();await Promise.all([a,b]);assert.equal(max,1);
 data.removeItem=()=>{};
 const blocked=createBauRecovery(ports);await assert.rejects(blocked.write(envelope(),'csrf'));assert.ok(blocked.pending());
 await assert.rejects(blocked.write(envelope('must-not-dispatch'),'csrf'));
});
