import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fixture,NOW} from './fixtures.ts';
import {applyCommand} from '../src/domain/engine.ts';
import {issueView} from '../src/domain/issues.ts';
import {availableCapacity,fileCapacity,prepareUpload,fileAccess,uploadWorker,issueStorage,type IssueStorage} from '../server/issue-storage.ts';
import {parseUpload,ISSUE_FILE_LIMIT,ISSUE_FORMATS} from '../src/domain/upload-command.ts';

test('uploads are disabled without budget and the same file cannot exceed a reservation or cross actor scope',async()=>{
 const report=applyCommand(fixture(),'alice',{requestId:'new_issue',command:{type:'issue.create',issueType:'BUG',title:'Upload example',description:'Private',confidential:true,severity:'MINOR'}},NOW);
 const s=report.state,id=report.result.id,alice=s.members[1],bob=s.members[2];
 const bytes=Buffer.from('%PDF-1.7\nsample\n%%EOF');
 const file=parseUpload({type:'file.reserve',issueId:id,name:'sample.pdf',mime:'application/pdf',bytes:bytes.length});
 assert.throws(()=>parseUpload({...file,name:'file.svg'}));
 assert.throws(()=>parseUpload({...file,bytes:ISSUE_FILE_LIMIT+1}));
 assert.throws(()=>parseUpload({...file,objectKey:'injected'}));
 assert.deepEqual(fileCapacity(undefined,s,false),{enabled:false});
 await assert.rejects(prepareUpload(undefined,s,alice,file));
 let valid=false;
 const storage:IssueStorage={origin:'https://fixture.supabase.co',budget:ISSUE_FILE_LIMIT,check:async()=>true,upload:async()=>'signed-put',download:async()=>'signed-get',read:async()=>valid?bytes:Buffer.alloc(bytes.length)};
  assert.deepEqual(await availableCapacity({...storage,check:async()=>false},s,true),{enabled:false});
  assert.deepEqual(await availableCapacity({...storage,check:async()=>{throw Error();}},s,false),{enabled:false});
  assert.deepEqual(await availableCapacity(storage,s,false),{enabled:true});
 await assert.rejects(prepareUpload(storage,s,bob,file));
 const reserve=await prepareUpload(storage,s,alice,file);
 const {id:reservationId}=reserve(s,NOW);
 assert.equal(fileCapacity(storage,s,true).remainingBytes,0);
 const authorize={op:'upload',reservationId};
 assert.equal((await fileAccess(storage,s,alice,authorize,Date.parse(NOW))).url,'signed-put');
 await assert.rejects(fileAccess(storage,s,alice,authorize,Date.parse(NOW)+900000));
 await assert.rejects(fileAccess(storage,s,bob,authorize,Date.parse(NOW)));
 const command=parseUpload({type:'file.complete',reservationId});
 await assert.rejects(prepareUpload(storage,s,alice,command,Date.parse(NOW)));
 valid=true;
 const finish=await prepareUpload(storage,s,alice,command,Date.parse(NOW));
 finish(s,NOW);
 assert.throws(()=>finish(s,NOW));
 await assert.rejects(fileAccess(storage,s,alice,authorize,Date.parse(NOW)));
 const view=issueView(s,alice,NOW);
 assert.doesNotMatch(JSON.stringify(view),/objectKey|signed-put/);
 const access={op:'download',issueId:id,fileId:view.issues[0].attachments[0].id};
 await assert.rejects(fileAccess(storage,s,bob,access));
 assert.equal((await fileAccess(storage,s,alice,access)).url,'signed-get');
});

const env={
 ISSUE_STORAGE_URL:'https://fixture.supabase.co',ISSUE_STORAGE_BUDGET_BYTES:String(ISSUE_FILE_LIMIT),
 ISSUE_STORAGE_PUBLISHABLE_KEY:'sb_publishable_'+'fixture',ISSUE_STORAGE_USER_ID:'00000000-0000-4000-8000-000000000001',
 ISSUE_STORAGE_EMAIL:'attachments@example.invalid',ISSUE_STORAGE_PASSWORD:'synthetic-only'
};

test('runtime upload policy has one private origin without relaxing the build or exposing credentials',()=>{
 for(const name of Object.keys(env))assert.equal(issueStorage({...env,[name]:'',ISSUE_STORAGE_TOKEN:'legacy'}),undefined);
 assert.equal(issueStorage({...env,ISSUE_STORAGE_URL:'https://fixture.supabase.co.invalid'}),undefined);
 assert.equal(issueStorage({...env,ISSUE_STORAGE_PUBLISHABLE_KEY:'server-only-secret'}),undefined);
 assert.equal(issueStorage({...env,ISSUE_STORAGE_BUDGET_BYTES:'900000000'}),undefined);
 assert.throws(()=>uploadWorker(undefined));
 const settings=issueStorage(env);
 assert.ok(settings);
 const {script,policy}=uploadWorker(settings);
 assert.equal(policy,"default-src 'none'; connect-src https://fixture.supabase.co/storage/v1/object/upload/sign/issue-files/; base-uri 'none'; frame-ancestors 'none'");
 for(const value of [env.ISSUE_STORAGE_EMAIL,env.ISSUE_STORAGE_PASSWORD,env.ISSUE_STORAGE_PUBLISHABLE_KEY,env.ISSUE_STORAGE_USER_ID]){
  assert.ok(!script.includes(value)&&!policy.includes(value)&&!JSON.stringify(settings).includes(value));
 }
});

const bucket={id:'issue-files',public:false,file_size_limit:ISSUE_FILE_LIMIT,allowed_mime_types:Object.keys(ISSUE_FORMATS)};
const identity={id:env.ISSUE_STORAGE_USER_ID,email:env.ISSUE_STORAGE_EMAIL,role:'authenticated',is_anonymous:false};
function grant(n:number,user=identity){
 return Response.json({access_token:'access-'+n,refresh_token:'refresh-'+n,token_type:'bearer',expires_in:3600,user});
}

test('private storage shares login and rotating renewal, keeps project and account credentials separate',async t=>{
 let clock=Date.now(),logins=0;
 t.mock.method(Date,'now',()=>clock);
 const key='00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.pdf';
 const grants:unknown[]=[],calls:string[]=[],violations:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:string,init:RequestInit)=>{
  const url=new URL(input),headers=new Headers(init.headers),path=url.pathname;
  if(url.origin!==env.ISSUE_STORAGE_URL||init.redirect!=='error'||!init.signal||headers.get('apikey')!==env.ISSUE_STORAGE_PUBLISHABLE_KEY)violations.push('transport');
  if(path==='/auth/v1/token'){
   const body=JSON.parse(String(init.body));
   grants.push([url.searchParams.get('grant_type'),body.email,body.password,body.refresh_token]);
   return grant(++logins);
  }
  if(headers.get('authorization')!=='Bearer access-'+logins||String(init.body).includes(env.ISSUE_STORAGE_PASSWORD))violations.push('authorization');
  calls.push(path);
  if(path==='/storage/v1/bucket/issue-files')return Response.json(bucket);
  if(path==='/storage/v1/object/upload/sign/issue-files/'+key){
   if(headers.get('x-upsert')==='true')violations.push('upsert');
   return Response.json({url:'/object/upload/sign/issue-files/'+key+'?token=one'});
  }
  if(path==='/storage/v1/object/sign/issue-files/'+key){
   if(JSON.parse(String(init.body)).expiresIn!==60)violations.push('duration');
   return Response.json({signedURL:'/object/sign/issue-files/'+key+'?token=two'});
  }
  if(path==='/storage/v1/object/issue-files/'+key)return new Response('private');
  return new Response(null,{status:403});
 });
 const storage=issueStorage(env)!;
 assert.equal(logins,0);
 for(let n=1;n<=3;n++){
  assert.deepEqual(await Promise.all([storage.check(),storage.check()]),[true,true]);
  assert.equal(logins,n);
  assert.ok(await storage.check());
  assert.equal(logins,n);
  if(n<3)clock+=3550_000;
 }
 assert.deepEqual(grants,[['password',identity.email,env.ISSUE_STORAGE_PASSWORD,undefined],
  ['refresh_token',undefined,undefined,'refresh-1'],['refresh_token',undefined,undefined,'refresh-2']]);
 assert.equal((await storage.upload(key)),env.ISSUE_STORAGE_URL+'/storage/v1/object/upload/sign/issue-files/'+key+'?token=one');
 assert.equal(new URL(await storage.download(key,'attachment.pdf')).searchParams.get('token'),'two');
 assert.equal((await storage.read(key)).toString(),'private');
 assert.deepEqual(violations,[]);
 assert.equal(calls.length,12);
});

test('a failed refresh suspends storage without retrying a rotated token or sending an expired bearer',async t=>{
 let clock=Date.now(),calls=0,auth=0;
 t.mock.method(Date,'now',()=>clock);
 t.mock.method(globalThis,'fetch',async(input:string)=>{
  if(new URL(input).pathname==='/auth/v1/token'){
   if(++auth===2)throw Error('simulated network failure');
   return grant(auth);
  }
  calls++;
  return Response.json(bucket);
 });
 const storage=issueStorage(env)!;
 assert.ok(await storage.check());
 clock+=3550_000;
 assert.deepEqual(await Promise.all([storage.check(),storage.check()]),[false,false]);
 assert.equal(await storage.check(),false);
 await assert.rejects(storage.upload('blocked'),/storage is unavailable/);
 assert.deepEqual([auth,calls],[2,1]);
 clock+=61_000;
 assert.ok(await storage.check());
 assert.deepEqual([auth,calls],[3,2]);
});

test('a truncated success response or a changed user on refresh cannot trigger a second exchange',async t=>{
 let clock=Date.now(),auth=0,calls=0;
 t.mock.method(Date,'now',()=>clock);
 t.mock.method(globalThis,'fetch',async(input:string)=>{
  const url=new URL(input);
  if(url.pathname==='/auth/v1/token'){
   auth++;
   if(url.searchParams.get('grant_type')==='password')return grant(auth);
   if(auth===2)return new Response('{"access_token":',{status:200});
   return grant(auth,{...identity,id:'substituted'});
  }
  calls++;
  return Response.json(bucket);
 });
 const storage=issueStorage(env)!;
 for(let cycle=1;cycle<=2;cycle++){
  assert.ok(await storage.check());
  clock+=3550_000;
  assert.equal(await storage.check(),false);
  assert.deepEqual([auth,calls],[2*cycle,cycle]);
  clock+=61_000;
 }
});

test('wrong identities never reach storage, invalid buckets and substituted object URLs are rejected',async t=>{
 let user=identity,current=bucket,accesses=0;
 t.mock.method(globalThis,'fetch',async(input:string)=>{
  const path=new URL(input).pathname;
  if(path==='/auth/v1/token')return grant(1,user);
  accesses++;
  if(path==='/storage/v1/bucket/issue-files')return Response.json(current);
  return Response.json({url:'/object/upload/sign/issue-files/other?token=one',signedURL:'/object/sign/other/object?token=two'});
 });
 for(const invalid of [{id:'another'},{email:'wrong@example.invalid'},{role:'service_role'},{is_anonymous:true}]){
  user={...identity,...invalid};
  assert.equal(await issueStorage(env)!.check(),false);
 }
 assert.equal(accesses,0);
 user=identity;
 const storage=issueStorage(env)!;
 for(const invalid of [{id:'other'},{public:true},{file_size_limit:0},{allowed_mime_types:['image/png']}]){
  current={...bucket,...invalid};
  assert.equal(await storage.check(),false);
 }
 current=bucket;
 assert.ok(await storage.check());
 await assert.rejects(storage.upload('object'));
 await assert.rejects(storage.download('object','x.pdf'));
});
