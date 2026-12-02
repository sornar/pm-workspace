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
test('BAU checks a rejection signal without POST and clears only after exact POST confirmation',async()=>{
 const rejected=new ApiError(409,'WRITE_CUTOVER_REJECTED','Original request was not committed.','not_committed');
 const data=storage(),otherKey=bauRecoveryKey('workspace','bob'),sent:BauEnvelope[]=[];
 data.values.set(otherKey,JSON.stringify(envelope('another-actor-request')));
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  send:async(input,csrf)=>{
   sent.push(input);assert.equal(csrf,'csrf');
   if(sent.length===1)throw new ApiError(0,'NETWORK','Lost reply.','unknown');
   throw rejected;
  },
  outcome:async requestId=>{assert.equal(requestId,envelope().requestId);throw rejected;}});
 await assert.rejects(writer.write(envelope(),'csrf'));
 await assert.rejects(writer.check(),/explicit retry/);
 assert.deepEqual(sent,[envelope()]);assert.deepEqual(writer.pending(),envelope());
 await assert.rejects(writer.retry('csrf'),error=>error===rejected);
 assert.deepEqual(sent,[envelope(),envelope()]);assert.equal(writer.pending(),null);assert.ok(data.getItem(otherKey));
});

test('BAU recovery only clears a terminal marker with exact status, code, outcome and live ownership',async()=>{
 const terminal=()=>new ApiError(409,'WRITE_CUTOVER_REJECTED','Original request was not committed.','not_committed');
 for(const [marker,scopeChanges] of [
  [new ApiError(403,'WRITE_CUTOVER_REJECTED','Denied.','not_committed'),false],
  [new ApiError(409,'CONFLICT','Denied.','not_committed'),false],
  [new ApiError(409,'WRITE_CUTOVER_REJECTED','Unknown.','unknown'),false],
  [terminal(),true],
 ] as const){
  const data=storage();let owns=true,sends=0;
  data.values.set(key,JSON.stringify(envelope()));
  const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>owns,
   send:async()=>{sends++;throw Error('The original outcome should stop the retry.');},
   outcome:async()=>{if(scopeChanges)owns=false;throw marker;}});
  await assert.rejects(writer.retry('csrf'),error=>error===marker);
  assert.equal(sends,0);assert.equal(data.getItem(key),JSON.stringify(envelope()));
 }
 const data=storage(),marker=terminal();data.values.set(key,JSON.stringify(envelope()));
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  outcome:async()=>({status:'unfinished'}),send:async input=>{assert.deepEqual(input,envelope());throw marker;}});
 await assert.rejects(writer.retry('csrf'),error=>error===marker);
 assert.equal(writer.pending(),null);
});

test('BAU same-ID digest mismatch and a changed journal both retain pending recovery',async()=>{
 const marker=new ApiError(409,'WRITE_CUTOVER_REJECTED','Original request was not committed.','not_committed');
 const changed=parseBauEnvelope({...envelope(),command:{...envelope().command,status:'ACTIVE'}});
 const serialized=JSON.stringify(changed);
 for(const phase of ['digest','during-get','during-post'] as const){
  const data=storage(),sent:BauEnvelope[]=[];data.values.set(key,phase==='digest'?serialized:JSON.stringify(envelope()));
  const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
   outcome:async()=>{if(phase==='during-get')data.values.set(key,serialized);throw marker;},
   send:async input=>{
    sent.push(input);
    if(phase==='digest')throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Different command with same ID');
    data.values.set(key,serialized);throw marker;
   }});
  await assert.rejects(writer.retry('csrf'));
  assert.deepEqual(sent,phase==='digest'?[changed]:phase==='during-get'?[]:[envelope()]);
  assert.deepEqual(writer.pending(),changed);
 }
});

test('BAU verifies native success from the confirming POST without dispatching twice',async()=>{
 const data=storage();data.values.set(key,JSON.stringify(envelope()));let sends=0;
 const writer=createBauRecovery({storage:data,key,lock:mutex(),owns:()=>true,
  outcome:async()=>{throw new ApiError(409,'WRITE_CUTOVER_REJECTED','Original request was not committed.','not_committed');},
  send:async input=>{assert.deepEqual(input,envelope());sends++;return result;}});
 assert.deepEqual(await writer.retry('csrf'),result);
 assert.equal(sends,1);assert.equal(writer.pending(),null);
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
