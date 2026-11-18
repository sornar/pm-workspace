import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {SupabaseControl} from '../server/supabase-control.ts';

test('legacy control permits only a valid open gate or verified login during valid maintenance',{concurrency:false},async()=>{
 const proto=Client.prototype,descriptors=new Map<string,PropertyDescriptor>();
 for(const name of ['connect','query','end']){
  const descriptor=Object.getOwnPropertyDescriptor(proto,name);assert.ok(descriptor);descriptors.set(name,descriptor);
 }
 let body:unknown=null,present=true,inserts=0;
 const replace=(name:string,value:unknown)=>Object.defineProperty(proto,name,{...descriptors.get(name),value});
 try{
  replace('connect',async()=>{});
  replace('end',async()=>{});
  replace('query',async(sql:unknown)=>{
   if(typeof sql!=='string')throw Error('Unexpected synthetic query shape');
   if(sql.includes('pg_try_advisory_lock'))return {rows:[{acquired:true}]};
   if(sql==='select 1')return {rows:[{value:1}]};
   if(sql.includes('kpi_documents'))return {rows:present?[{body}]:[]};
   if(sql.startsWith('insert into pm_workspace.pending_writes')){inserts++;return {rows:[],rowCount:1};}
   throw Error('Unexpected synthetic query');
  });
  const control=new SupabaseControl('postgresql://synthetic:synthetic@fixture.supabase.co:5432/fixture','synthetic-scope');
  const cases:Array<{name:string;body:unknown;present?:boolean;business:boolean;login:boolean}>=[
   {name:'missing',body:null,present:false,business:false,login:false},
   {name:'json null',body:null,business:false,login:false},
   {name:'array',body:[],business:false,login:false},
   {name:'boolean document',body:false,business:false,login:false},
   {name:'number document',body:0,business:false,login:false},
   {name:'string document',body:'',business:false,login:false},
   {name:'empty object',body:{},business:false,login:false},
   {name:'null property',body:{readOnly:null},business:false,login:false},
   {name:'zero property',body:{readOnly:0},business:false,login:false},
   {name:'empty property',body:{readOnly:''},business:false,login:false},
   {name:'string property',body:{readOnly:'false'},business:false,login:false},
   {name:'closed',body:{readOnly:true},business:false,login:true},
   {name:'closed with metadata',body:{readOnly:true,reason:'synthetic'},business:false,login:true},
   {name:'open with metadata',body:{readOnly:false,reason:'synthetic'},business:true,login:true},
   {name:'open',body:{readOnly:false},business:true,login:true}
  ];
  for(const item of cases)for(const authenticationOnly of [false,true]){
   body=item.body;present=item.present??true;const before=inserts;
   const attempt=control.exclusive(session=>session.prepare({id:'synthetic',expectedFingerprint:'synthetic',events:[],authenticationOnly}));
   if(authenticationOnly?item.login:item.business)await attempt;
   else await assert.rejects(attempt,{code:'READ_ONLY'},item.name);
   assert.equal(inserts-before,(authenticationOnly?item.login:item.business)?1:0,item.name);
  }
 }finally{
  for(const [name,descriptor] of descriptors)Object.defineProperty(proto,name,descriptor);
 }
});
