import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {postgresFixture} from './support/postgres-fixture.ts';
import {PostgresKpiPeriodStore} from '../server/kpi-period-postgres.ts';
import {KpiPeriodService} from '../server/kpi-period-service.ts';
import {createApiHandler} from '../server/http.ts';
import {issueSession} from '../server/auth.ts';
import {MemoryStore,Repository} from '../server/store.ts';
import {DemoKpiStore} from '../server/kpi-store.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {fixture,member} from './fixtures.ts';

// Candidate, clock adapter, HTTP client and SQL observer share a process.
// This synthetic diagnostic cannot serve as protected release evidence.
const scope='period-close-acceptance',team='TEAM_A';
const sept='2026-09-10T03:00:00.000Z',septEnd='2026-09-30T17:00:00.000Z';
const oct='2026-10-10T03:00:00.000Z',early='2026-10-31T16:59:59.999Z',end='2026-10-31T17:00:00.000Z';
type Envelope={requestId:string;cycleId:string;command:Record<string,unknown>};
type Actor='author'|'reviewer';
const sorted=(value:unknown):unknown=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'
 ?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,sorted(item)])):value;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
const envelope=(requestId:string,cycleId:string,command:Record<string,unknown>):Envelope=>({requestId,cycleId,command});
const create=(id:string,month:string,scheme:string)=>({type:'CREATE_KPI_CYCLE',id,teamId:team,periodSchemeId:scheme,month,manifest:[{
 kpiId:101,definitionVersion:1,title:'Synthetic quality',unit:'items',aggregation:'SUM',direction:'HIGHER_IS_BETTER',target:'100',weightBps:10000,
 editorIds:['author'],slots:[{inputKey:'monthly',required:true,sourceContract:'synthetic-required'},{inputKey:'optional',required:false,sourceContract:'synthetic-optional'}]
}]});
const save=(version:number,inputKey:string,attested:boolean)=>({type:'SAVE_KPI_MEASUREMENT',version,kpiId:101,
 observation:{inputKey,sourceKey:'synthetic-'+inputKey,value:'100'},evidence:{reference:'fixture:period-close',contentHash:'a'.repeat(64)},attested,reason:'Synthetic source reviewed'});
const submit=(version:number)=>({type:'SUBMIT_KPI_CYCLE',version});
const review=(version:number,revision:number)=>({type:'REVIEW_KPI_MEASUREMENT',version,kpiId:101,inputKey:'monthly',measurementRevision:revision});
const close=(version:number)=>({type:'CLOSE_KPI_CYCLE',version});

test('synthetic HTTP and PostgreSQL enforce independent review and the Bangkok close boundary',{timeout:180000},async()=>{
 const db=await postgresFixture();
 try{
  await db.admin.query('update public.teams set is_active=false');
  await db.admin.query("insert into public.teams(team_id,team_name,sort_order,is_active) values('TEAM_A','Synthetic A',10,true)");
  const state=fixture();state.members=[{...member('author','PM'),email:'author@example.invalid'},{...member('reviewer','PM'),email:'reviewer@example.invalid'}];state.tasks=[];
  const access=emptyAccessState();access.cutover={mode:'ENFORCED',version:1,updatedAt:sept,updatedBy:'author'};
  access.workspaceRoles=[{id:'author-admin',memberId:'author',role:'WORKSPACE_ADMIN',version:1,createdAt:sept,updatedAt:sept}];
  access.teamMemberships=[{id:'reviewer-team',memberId:'reviewer',teamId:team,role:'TEAM_PM',active:true,version:1,createdAt:sept,updatedAt:sept,source:'MANUAL'}];state.access=access;
  for(const [position,actor] of state.members.entries())await db.admin.query(
   'insert into pm_workspace.pm_members(scope,position,"id","name","email","googleSub","role","active","version","createdAt") values($1,$2,$3,$4,$5,$6,$7,true,1,$8)',
   [scope,position,actor.id,actor.name,actor.email,actor.googleSub,actor.role,sept]);
  await db.admin.query('insert into pm_workspace.pm_workspace_roles(scope,id,member_id,role,version,created_at,updated_at) values($1,$2,$3,$4,1,$5,$5)',[scope,'author-admin','author','WORKSPACE_ADMIN',sept]);
  await db.admin.query('insert into pm_workspace.pm_team_memberships(scope,id,member_id,team_id,role,active,version,created_at,updated_at,source) values($1,$2,$3,$4,$5,true,1,$6,$6,$7)',[scope,'reviewer-team','reviewer',team,'TEAM_PM',sept,'MANUAL']);
  await db.admin.query('insert into pm_workspace.pm_access_cutover(scope,mode,version,updated_at,updated_by) values($1,$2,1,$3,$4)',[scope,'ENFORCED',sept,'author']);
  await db.admin.query(`insert into public.kpis(id,name,owner,team,team_id,department,target,actual,unit,start_date,end_date,remark,smart,sort_order,rating_grade,rating_criteria)
   values(101,'Synthetic quality','author','Synthetic A','TEAM_A','',100,0,'items','2026-01-01','2026-12-31','','{}',1,3,'{}')`);

  const service=new KpiPeriodService(new PostgresKpiPeriodStore(db.pool,scope));let clock=sept;
  // Only the test-owned adapter supplies time. The HTTP request has no clock capability.
  const timedService=new Proxy(service,{get(target,property){
   if(property==='execute')return (actor:string,input:unknown,_serverTime:string,subject?:string)=>target.execute(actor,input,clock,subject);
   const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;
  }});
  const cfg={mode:'demo' as const,origin:'http://127.0.0.1',secret:'synthetic-period-close-secret-at-least-thirty-two',googleClientId:''};
  const repository=new Repository(new MemoryStore(state)),handler=createApiHandler(cfg,repository,undefined,new DemoKpiStore(),undefined,{log:()=>{}},{kpiPeriods:timedService});
  const server=createServer((req,res)=>{void handler(req,res);});
  try{
   await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
   cfg.origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
   const sessions=Object.fromEntries(state.members.map(actor=>[actor.id,issueSession(actor,cfg.secret)]));
   let requests=0,observations=0;
   async function request(actor:Actor,body:unknown,time:string){
    clock=time;const session=sessions[actor];assert.ok(session);requests++;
    const response=await fetch(cfg.origin+'/api/kpi-periods/commands',{method:'POST',signal:AbortSignal.timeout(10000),
     headers:{Origin:cfg.origin,Cookie:'pm_session='+session.token,'Content-Type':'application/json','X-CSRF-Token':session.claims.csrf},body:JSON.stringify(body)});
    assert.equal(response.headers.has('set-cookie'),false);
    return {status:response.status,body:await response.json() as {id?:string;version?:number;error?:{code?:string;outcome?:string}}};
   }
   async function snapshot(){
    observations++;
    const cycles=(await db.admin.query('select scope,id,team_id,period_scheme_id,month,version,body from pm_workspace.kpi_period_cycles order by scope,id')).rows;
    const measurements=(await db.admin.query('select scope,cycle_id,kpi_id,input_key,revision,body from pm_workspace.kpi_period_measurements order by scope,cycle_id,kpi_id,input_key,revision')).rows;
    const audit=(await db.admin.query('select scope,actor_id,request_id,cycle_id,body from pm_workspace.kpi_period_audit order by scope,actor_id,request_id')).rows;
    const receipts=(await db.admin.query('select scope,actor_id,request_id,body from pm_workspace.kpi_period_receipts order by scope,actor_id,request_id')).rows;
    const publications=(await db.admin.query('select scope,cycle_id,revision,body from pm_workspace.kpi_period_publications order by scope,cycle_id,revision')).rows;
    const legacy=(await db.admin.query('select * from public.kpis order by id')).rows;
    const members=(await db.admin.query('select * from pm_workspace.pm_members order by scope,position,"id"')).rows;
    const memberships=(await db.admin.query('select * from pm_workspace.pm_team_memberships order by scope,id')).rows;
    const roles=(await db.admin.query('select * from pm_workspace.pm_workspace_roles order by scope,id')).rows;
    const cutover=(await db.admin.query('select * from pm_workspace.pm_access_cutover order by scope')).rows;
    const teams=(await db.admin.query('select * from public.teams order by team_id')).rows;
    return {cycles,measurements,audit,receipts,publications,legacy,members,memberships,roles,cutover,teams,workspace:await repository.read()};
   }
   type Snapshot=Awaited<ReturnType<typeof snapshot>>;
   function unchanged(before:Snapshot,after:Snapshot,allowed:(keyof Snapshot)[]=[]){
    for(const key of Object.keys(before) as (keyof Snapshot)[])if(!allowed.includes(key))assert.deepEqual(after[key],before[key],String(key)+' changed unexpectedly');
   }
   function receipt(before:Snapshot,after:Snapshot,actor:Actor,command:Envelope,result:{version:number}|{rejection:{code:string;status:number}}){
    const matches=after.receipts.filter(row=>row.actor_id===actor&&row.request_id===command.requestId);assert.equal(matches.length,1);
    assert.deepEqual(after.receipts.filter(row=>!(row.actor_id===actor&&row.request_id===command.requestId)),before.receipts);
    const base={hash:digest({cycleId:command.cycleId,command:command.command}),action:command.command.type,cycleId:command.cycleId,
     binding:{version:1,commandHash:digest({version:1,service:'period',envelope:command})}};
    assert.deepEqual(matches[0].body,'version' in result?{...base,result:{id:command.cycleId,version:result.version}}:{...base,rejection:result.rejection});
   }
   async function success(actor:Actor,command:Envelope,time:string,version:number){
    const before=await snapshot(),result=await request(actor,command,time),after=await snapshot();
    assert.equal(result.status,200);assert.deepEqual(result.body,{id:command.cycleId,version});
    receipt(before,after,actor,command,{version});
    const old=before.cycles.find(row=>row.id===command.cycleId),next=after.cycles.find(row=>row.id===command.cycleId);assert.ok(next);
    assert.equal(next.version,version);assert.equal(next.body.version,version);assert.equal(next.body.teamId,team);
    assert.deepEqual(after.cycles.filter(row=>row.id!==command.cycleId),before.cycles.filter(row=>row.id!==command.cycleId));
    assert.equal(after.cycles.length,before.cycles.length+(old?0:1));
    if(!old){
     assert.equal(next.body.status,'OPEN');assert.equal(next.body.period.month,command.command.month);
     assert.equal(next.body.periodSchemeId,command.command.periodSchemeId);assert.deepEqual(next.body.manifest,command.command.manifest);
    }else{
     const prior={...old.body},current={...next.body};
     const changed=['version','updatedAt','events',...(command.command.type==='SAVE_KPI_MEASUREMENT'?['measurements']:[]),
      ...(command.command.type==='SUBMIT_KPI_CYCLE'?['status','submission']:[]),
      ...(command.command.type==='REVIEW_KPI_MEASUREMENT'?['reviews']:[]),
      ...(command.command.type==='CLOSE_KPI_CYCLE'?['status','publishedRevision','publications']:[])];
     for(const key of changed){delete prior[key];delete current[key];}assert.deepEqual(current,prior);
     assert.deepEqual(next.body.events.slice(0,-1),old.body.events);
    }
    assert.deepEqual(next.body.events.at(-1),{version,action:command.command.type,actorId:actor,at:time,reason:command.command.reason??''});
    const newAudit=after.audit.filter(row=>row.actor_id===actor&&row.request_id===command.requestId);assert.equal(newAudit.length,1);
    assert.deepEqual(after.audit.filter(row=>!(row.actor_id===actor&&row.request_id===command.requestId)),before.audit);
    assert.deepEqual(newAudit[0].body,{scope,cycleId:command.cycleId,requestId:command.requestId,actorId:actor,action:command.command.type,beforeVersion:old?.version??null,afterVersion:version,at:time});
    const isSave=command.command.type==='SAVE_KPI_MEASUREMENT',isClose=command.command.type==='CLOSE_KPI_CYCLE';
    unchanged(before,after,['cycles','audit','receipts',...(isSave?['measurements' as const]:[]),...(isClose?['publications' as const]:[])]);
    if(isSave){
     assert.equal(after.measurements.length,before.measurements.length+1);
     const added=after.measurements.filter(row=>!before.measurements.some(previous=>previous.cycle_id===row.cycle_id&&previous.kpi_id===row.kpi_id&&previous.input_key===row.input_key&&previous.revision===row.revision));
     assert.equal(added.length,1);assert.deepEqual(after.measurements.filter(row=>row!==added[0]),before.measurements);
     assert.equal(added[0].cycle_id,command.cycleId);assert.equal(added[0].body.recordedBy,actor);
     assert.deepEqual(added[0].body.observation,command.command.observation);assert.deepEqual(added[0].body.evidence,command.command.evidence);
     assert.equal(added[0].body.attested,command.command.attested);
    }
    if(isClose){
     assert.equal(after.publications.length,before.publications.length+1);
     const added=after.publications.filter(row=>!before.publications.some(previous=>previous.cycle_id===row.cycle_id&&previous.revision===row.revision));
     assert.equal(added.length,1);assert.deepEqual(after.publications.filter(row=>row!==added[0]),before.publications);
     assert.equal(added[0].cycle_id,command.cycleId);assert.equal(added[0].body.publishedBy,actor);assert.equal(added[0].body.publishedAt,time);
    }
    return after;
   }
   async function rejected(actor:Actor,command:Envelope,time:string,code:'VALIDATION'|'FORBIDDEN'){
    const before=await snapshot(),result=await request(actor,command,time),after=await snapshot();
    const status=code==='VALIDATION'?400:403;assert.equal(result.status,status);assert.equal(result.body.error?.code,code);
    if(code==='VALIDATION'){unchanged(before,after,['receipts']);receipt(before,after,actor,command,{rejection:{code,status}});}
    else unchanged(before,after);
    return after;
   }

   // Positive control: this exact admin reviews a different author's submission.
   const control='control-september';
   await success('reviewer',envelope('control-create-001',control,create(control,'2026-09','synthetic-control')),sept,1);
   await success('reviewer',envelope('control-save-0001',control,save(1,'monthly',true)),sept,2);
   await success('reviewer',envelope('control-submit-01',control,submit(2)),sept,3);
   await rejected('author',envelope('control-unreviewed',control,close(3)),septEnd,'VALIDATION');
   const controlReviewed=await success('author',envelope('control-review-01',control,review(3,1)),septEnd,4);
   assert.equal(controlReviewed.cycles.find(row=>row.id===control).body.reviews[0].reviewerId,'author');

   // A populated optional input must not conceal a missing required one.
   const optional='optional-october';
   await success('reviewer',envelope('optional-create-01',optional,create(optional,'2026-10','synthetic-optional')),oct,1);
   await success('author',envelope('optional-save-0001',optional,save(1,'optional',true)),oct,2);
   await rejected('author',envelope('optional-submit-01',optional,submit(2)),oct,'VALIDATION');

   const main='main-october';
   await success('reviewer',envelope('main-create-00001',main,create(main,'2026-10','synthetic-main')),oct,1);
   await rejected('author',envelope('main-missing-0001',main,submit(1)),oct,'VALIDATION');
   await success('author',envelope('main-unattested-01',main,save(1,'monthly',false)),oct,2);
   await rejected('author',envelope('main-unattested-02',main,submit(2)),oct,'VALIDATION');
   await success('author',envelope('main-attested-0001',main,save(2,'monthly',true)),oct,3);
   const submitted=await success('author',envelope('main-submit-00001',main,submit(3)),oct,4);
   const submittedCycle=submitted.cycles.find(row=>row.id===main).body;
   assert.equal(submittedCycle.status,'IN_REVIEW');assert.equal(submittedCycle.submission.actorId,'author');
   assert.equal(submittedCycle.measurements.length,2);assert.equal(submittedCycle.measurements[1].revision,2);
   await rejected('author',envelope('main-self-review-01',main,review(4,2)),oct,'FORBIDDEN');
   const reviewed=await success('reviewer',envelope('main-review-00001',main,review(4,2)),oct,5);
   const reviewedCycle=reviewed.cycles.find(row=>row.id===main).body;
   assert.equal(reviewedCycle.reviews.length,1);assert.equal(reviewedCycle.reviews[0].reviewerId,'reviewer');assert.equal(reviewedCycle.reviews[0].revision,2);

   // Caller-supplied time is rejected before a receipt or any mutation.
   const spoof=envelope('main-clock-spoof-01',main,close(5)),beforeSpoof=await snapshot();
   const spoofResult=await request('reviewer',{...spoof,now:end},early),afterSpoof=await snapshot();
   assert.equal(spoofResult.status,400);assert.equal(spoofResult.body.error?.code,'VALIDATION');unchanged(beforeSpoof,afterSpoof);
   const tooEarly=envelope('main-early-close-01',main,close(5));
   const earlySnapshot=await rejected('reviewer',tooEarly,early,'VALIDATION');
   const earlyReplay=await request('reviewer',tooEarly,end);assert.equal(earlyReplay.status,400);assert.equal(earlyReplay.body.error?.code,'VALIDATION');
   unchanged(earlySnapshot,await snapshot());
   await rejected('author',envelope('main-self-close-001',main,close(5)),end,'FORBIDDEN');
   const publish=envelope('main-publish-0001',main,close(5)),published=await success('reviewer',publish,end,6);
   const cycle=published.cycles.find(row=>row.id===main).body,publication=published.publications.find(row=>row.cycle_id===main).body;
   assert.equal(cycle.status,'CLOSED');assert.equal(cycle.publishedRevision,1);assert.equal(cycle.publications.length,1);
   assert.deepEqual(publication.measurementRefs,[{kpiId:101,inputKey:'monthly',revision:2}]);
   assert.equal(publication.summary.requiredSlots,1);assert.equal(publication.summary.acceptedRequiredSlots,1);assert.equal(publication.summary.scorecard.finalScore,100);
   assert.equal(publication.publishedBy,'reviewer');assert.equal(publication.publishedAt,end);
   const replay=await request('reviewer',publish,end);assert.deepEqual(replay,{status:200,body:{id:main,version:6}});unchanged(published,await snapshot());
   console.log(JSON.stringify({phase:'synthetic-period-close-http-postgres',requests,observations,positiveManagerReview:true,optionalAndAttestationGates:true,
    selfReviewAndCloseDenied:true,unreviewedCloseDenied:true,earlyAndExactBoundary:true,terminalReplays:true,clockSpoofDenied:true,productionEvidence:false}));
  }finally{
   const address=server.address() as AddressInfo|null;
   server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
   if(address)await new Promise<void>((resolve,reject)=>{
    const probe=createServer();probe.once('error',reject);probe.listen(address.port,'127.0.0.1',()=>probe.close(error=>error?reject(error):resolve()));
   });
  }
 }finally{await db.close();}
});
