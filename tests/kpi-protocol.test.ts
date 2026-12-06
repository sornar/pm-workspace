import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {DemoKpiStore} from '../server/kpi-store.ts';import {digest,KpiService,versioned,type KpiTransaction} from '../server/kpi-protocol.ts';
import type {CutoverAdmission,KpiWriteIntent,WriteCutover} from '../server/write-cutover.ts';
const pm={id:'pm',name:'PM',role:'PM'},member={id:'member',name:'Member',role:'MEMBER'};
const row={id:10,name:'Original',owner:'Owner',team:'MASTER&ORDER ALLOCATION',team_id:'MASTER_ORDER_ALLOCATION',workstream_id:null,target:100,actual:0,unit:'%',start_date:'2026-01-01',end_date:'2026-12-31',rating_grade:3,sort_order:0,smart:{},rating_criteria:{},remark:'Preserve'};
const request=<const Command extends {type:string}>(requestId:string,command:Command)=>({requestId,command});
test('annual KPI writes require an explicit writable gate and still replay committed receipts',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);
 const created=request('gate-created',{type:'save',rows:[row],expected:{10:null}});
 const [saved]=await service.execute(pm,created);
 const update=request('gate-update',{type:'save',rows:[{...row,actual:25}],expected:{10:saved.revision}});
 for(const gate of [{readOnly:true},{},{readOnly:null},{readOnly:0},{readOnly:''},{readOnly:'false'}]){
  await store.transaction(tx=>tx.writeDocument('system','writes',gate));
  await assert.rejects(()=>service.execute(pm,update),{code:'READ_ONLY',status:503});
  assert.deepEqual(await service.execute(pm,created),[saved]);
 }
 assert.equal((await store.get([10]))[0].actual,0);
 assert.deepEqual(await service.outcome(pm,'gate-update'),{status:'unfinished'});
 await store.transaction(tx=>tx.writeDocument('system','writes',{readOnly:false}));
 const [updated]=await service.execute(pm,update);
 assert.equal(updated.actual,25);
});
test('Classic holds unresolved outcomes and claims a reserved command before writing its native receipt',async()=>{
 const trail:Array<[string,KpiWriteIntent]>=[];
 let transactionActive=false;
 let decision:CutoverAdmission='held';
 class ControlledStore extends DemoKpiStore {
  cutover?:WriteCutover;
  override transaction<T>(work:(tx:KpiTransaction)=>Promise<T>):Promise<T>{
   return super.transaction(async tx=>{
    transactionActive=true;
    let claimed=false;
    try{
     return await work({...tx,
      claimWrite:async intent=>{claimed=true;trail.push(['claim',intent]);},
      put:async rows=>{if(this.cutover)assert.equal(claimed,true);return tx.put(rows);},
     });
    }finally{transactionActive=false;}
   });
  }
 }
 const store=new ControlledStore(),service=new KpiService(store);
 const created=request('pre-cutover-create',{type:'save',rows:[row],expected:{10:null}});
 const [saved]=await service.execute(pm,created);
 const update=request('guarded-update',{type:'save',rows:[{...row,actual:25}],expected:{10:saved.revision}});
 store.cutover={
  reserve:async intent=>{assert.equal(transactionActive,false);trail.push(['reserve',intent]);return decision;},
  missingOutcomeHeld:async lane=>{assert.equal(transactionActive,false);assert.equal(lane,'classic');return true;},
 };
 assert.deepEqual(await service.execute(pm,created),[saved]);
 assert.deepEqual(await service.outcome(pm,created.requestId),{status:'completed',result:[saved]});
 assert.deepEqual(trail,[]);
 await assert.rejects(()=>service.execute(pm,update),{code:'WRITE_CUTOVER_HELD',status:503});
 await assert.rejects(()=>service.outcome(pm,update.requestId),{code:'WRITE_CUTOVER_HELD',status:503});
 assert.equal((await store.get([10]))[0].actual,0);
 trail.length=0;
 decision='reserved';
 const result=await service.execute(pm,update);
 const intent={lane:'classic',actorId:pm.id,requestId:update.requestId,digest:digest(update.command)};
 assert.deepEqual(trail,[['reserve',intent],['claim',intent]]);
 assert.deepEqual(await service.outcome(pm,update.requestId),{status:'completed',result});
 assert.equal((await store.get([10]))[0].actual,25);
});
test('versioned updates reject stale writes, immutable receipts survive restart, and audit includes before/after',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kpi-protocol-'));try{
  const path=join(dir,'kpis.json'),store=new DemoKpiStore(path),service=new KpiService(store);
  const create=request('create-0001',{type:'save',rows:[row],expected:{10:null}});const [saved]=await service.execute(member,create);
  assert.deepEqual(await new KpiService(new DemoKpiStore(path)).execute(member,create),[saved]);
  assert.equal((await store.list(500,0)).length,1);
  const update=request('update-0001',{type:'save',rows:[{...row,actual:25}],expected:{10:saved.revision}});
  await service.execute(pm,update);await assert.rejects(()=>service.execute(member,request('stale-00001',{type:'save',rows:[{...row,actual:90}],expected:{10:saved.revision}})),/KPI_CONFLICT/);
  await assert.rejects(()=>service.execute(member,request('create-0001',{type:'delete',ids:[10],expected:{10:saved.revision}})),/IDEMPOTENCY_CONFLICT/);
  const audit=await service.read('audit');assert.equal(audit.length,2);assert.equal(audit[0].before?.actual,0);assert.equal(audit[0].after?.actual,25);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('delete archives, only PM restores, and stale delete leaves data intact',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);const [saved]=await service.execute(member,request('create-0001',{type:'save',rows:[row],expected:{10:null}}));
 await assert.rejects(()=>service.execute(member,request('delete-bad1',{type:'delete',ids:[10],expected:{10:'stale'}})),/KPI_CONFLICT/);
 await service.execute(member,request('delete-0001',{type:'delete',ids:[10],expected:{10:saved.revision}}));assert.equal((await store.list(500,0)).length,0);assert.equal((await service.read('archives')).length,1);
 await assert.rejects(()=>service.execute(member,request('restore-001',{type:'restore',id:10})),/FORBIDDEN/);
 await service.execute(pm,request('restore-001',{type:'restore',id:10}));assert.equal((await store.list(500,0))[0].name,row.name);assert.equal((await service.read('archives')).length,0);
});
test('import preview uses ID only, preserves blanks and zeros, rejects duplicates and applies partial success exactly once',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);await service.execute(pm,request('create-0001',{type:'save',rows:[row],expected:{10:null}}));
 const preview=await service.execute(member,request('preview-001',{type:'previewImport',rows:[{id:10,fields:{actual:0,remark:''}},{id:999,fields:row},{fields:{...row,id:undefined}},{id:12,fields:{}},{id:12,fields:{}}]}));
 assert.equal(preview.rows[0].after?.remark,'Preserve');assert.equal(preview.rows[0].after?.actual,0);assert.equal(preview.rows[1].status,'invalid');assert.equal(preview.rows[3].status,'invalid');assert.equal(preview.rows[4].status,'invalid');
 assert.equal((await store.list(500,0)).length,1);
 const input=request('apply-00001',{type:'applyImportRow',importId:preview.id,index:0});const first=await service.execute(member,input);assert.equal(first.status,'updated');assert.deepEqual(await service.execute(member,input),first);
 assert.equal((await service.read('audit')).filter(e=>e.action==='IMPORT_UPDATE').length,1);
 const createFields={...row};delete (createFields as Partial<typeof row>).id;
 const fresh=await service.execute(member,request('preview-002',{type:'previewImport',rows:[{fields:createFields},{id:10,fields:{remark:'Cleared'},clear:['remark']}]}));
 assert.equal(fresh.rows[1].after?.remark,null);
 await service.execute(member,request('apply-00002',{type:'applyImportRow',importId:fresh.id,index:0}));await service.execute(member,request('apply-00003',{type:'applyImportRow',importId:fresh.id,index:0}));assert.equal((await store.list(500,0)).length,2);
});
test('changes since preview skip one row; undo only reverses unchanged imported records',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);const [saved]=await service.execute(pm,request('create-0001',{type:'save',rows:[row],expected:{10:null}}));
 const preview=await service.execute(member,request('preview-001',{type:'previewImport',rows:[{id:10,fields:{actual:50}}]}));
 await service.execute(pm,request('update-0001',{type:'save',rows:[{...row,actual:80}],expected:{10:saved.revision}}));
 assert.equal((await service.execute(member,request('apply-00001',{type:'applyImportRow',importId:preview.id,index:0}))).status,'skipped');
 const p2=await service.execute(member,request('preview-002',{type:'previewImport',rows:[{id:10,fields:{actual:50}}]}));await service.execute(member,request('apply-00002',{type:'applyImportRow',importId:p2.id,index:0}));
 const undo=await service.execute(pm,request('undoprev-01',{type:'previewUndo',importId:p2.id}));assert.equal(undo.rows[0].undoEligible,true);
 await service.execute(pm,request('undo-000001',{type:'undoImportRow',importId:p2.id,index:0}));assert.equal((await store.list(500,0))[0].actual,80);
 const p3=await service.execute(member,request('preview-003',{type:'previewImport',rows:[{id:10,fields:{actual:50}}]}));await service.execute(member,request('apply-00003',{type:'applyImportRow',importId:p3.id,index:0}));
 const current=versioned((await store.list(500,0))[0]);await service.execute(pm,request('update-0002',{type:'save',rows:[{...row,actual:99}],expected:{10:current.revision}}));
 assert.equal((await service.execute(pm,request('undo-000002',{type:'undoImportRow',importId:p3.id,index:0}))).undoStatus,'skipped');assert.equal((await store.list(500,0))[0].actual,99);
});
test('two simultaneous stale writers cannot both acknowledge a save',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);const [saved]=await service.execute(pm,request('create-0001',{type:'save',rows:[row],expected:{10:null}}));
 const results=await Promise.allSettled([20,30].map(actual=>service.execute(member,request('concurrent-'+actual,{type:'save',rows:[{...row,actual}],expected:{10:saved.revision}}))));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
 assert.equal((await service.read('audit')).length,2);
});
test('restore and import undo expire after 30 days',async()=>{
 const store=new DemoKpiStore(),service=new KpiService(store);const [saved]=await service.execute(pm,request('create-0001',{type:'save',rows:[row],expected:{10:null}}));
 await service.execute(pm,request('delete-0001',{type:'delete',ids:[10],expected:{10:saved.revision}}));
 await store.transaction(async tx=>{const doc=(await tx.document('archive','10'))!;doc.expiresAt='2020-01-01';await tx.writeDocument('archive','10',doc);await tx.writeDocument('import','old-import',{createdAt:'2020-01-01',rows:[]});});
 await assert.rejects(()=>service.execute(pm,request('restore-001',{type:'restore',id:10})),/EXPIRED/);assert.deepEqual(await service.read('archives'),[]);
 await assert.rejects(()=>service.execute(pm,request('undo-old001',{type:'previewUndo',importId:'old-import'})),/EXPIRED/);
});
test('known row rejection is durably failed while the unaffected import row succeeds',async()=>{
 class ChangingTeams extends DemoKpiStore{removed=false;async teams(){const teams=await super.teams();return this.removed?teams.filter(t=>t.team_id!=='MASTER_ORDER_ALLOCATION'):teams;}}
 const store=new ChangingTeams(),service=new KpiService(store);const {id,...fields}=row;void id;
 const preview=await service.execute(member,request('preview-001',{type:'previewImport',rows:[{fields},{fields:{...fields,team:'DATA&REPORT',team_id:'DATA_REPORT'}}]}));store.removed=true;
 assert.equal((await service.execute(member,request('apply-00001',{type:'applyImportRow',importId:preview.id,index:0}))).status,'failed');
 assert.equal((await service.execute(member,request('apply-00002',{type:'applyImportRow',importId:preview.id,index:1}))).status,'created');
 assert.equal((await service.read('imports'))[0].rows[0].status,'failed');assert.equal((await store.list(500,0)).length,1);
});
