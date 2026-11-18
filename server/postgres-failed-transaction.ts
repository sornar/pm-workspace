import type {PoolClient} from 'pg';

// Capture the intrinsic before transaction callbacks can replace it.
const defineDiagnosticSlot=Object.defineProperty;
function appendDiagnostic(values:unknown[],value:unknown):void {
 if(values.length===0xffffffff)throw new RangeError('Too many transaction diagnostics.');
 defineDiagnosticSlot(values,values.length,{value,writable:true,enumerable:true,configurable:true});
}

export type TransactionOutcome='committed'|'rejected'|'uncertain';
export type TransactionFailure=Error & {readonly outcome:TransactionOutcome};

/** Internal diagnostics are non-enumerable, not secret storage. */
export function transactionFailure(
 message:string,
 errors:unknown[],
 outcome:TransactionOutcome='uncertain'
):TransactionFailure {
 const failure=new Error(message) as TransactionFailure;
 Object.defineProperties(failure,{
  outcome:{value:outcome,enumerable:false},
  transactionErrors:{value:errors,enumerable:false}
 });
 return failure;
}

type RollbackResult={ok:true}|{ok:false;error:unknown};

async function rollbackWithDeadline(client:PoolClient):Promise<RollbackResult> {
 let timer:ReturnType<typeof setTimeout>|undefined;
 const operation=Promise.resolve().then(()=>client.query('rollback')).then(
  result=>result?.command==='ROLLBACK'
   ?{ok:true as const}
   :{ok:false as const,error:new Error('Rollback did not return the expected command tag.')},
  error=>({ok:false as const,error})
 );
 const deadline=new Promise<RollbackResult>(resolve=>{
  timer=setTimeout(()=>resolve({ok:false,error:new Error('Rollback deadline exceeded.')}),5000);
 });
 try{return await Promise.race([operation,deadline]);}
 finally{if(timer!==undefined)clearTimeout(timer);}
}

export async function postgresTransaction<T>(
 client:PoolClient,
 work:(transaction:{fail:(error:unknown,options?:{outcome:'uncertain'})=>void;markUncertain:()=>void;checkSocket:()=>void})=>Promise<T>,
 beforeRelease?:()=>void,
 options?:{strictSocketErrors?:boolean}
):Promise<T> {
 const strictSocketErrors=options?.strictSocketErrors===true;
 let socketSeen=false;
 let socketError:unknown;
 let explicitUncertain=false;
 const onError=(error:unknown)=>{if(!socketSeen){socketSeen=true;socketError=error;}if(strictSocketErrors)explicitUncertain=true;};
 client.on('error',onError);
 let phase:'work'|'commit'|'rejected'|'committed'='work';
 let latePoison=false;
 let poisoned=false;
 let poison:unknown;
 type PoisonNode=Readonly<{value:unknown;previous:PoisonNode|null}>;
 let additionalPoisons:PoisonNode|null=null,additionalCount=0;
 const additionalSnapshot=()=>{
  const values:unknown[]=[];let index=additionalCount;
  for(let node=additionalPoisons;node;node=node.previous)defineDiagnosticSlot(values,--index,{value:node.value,writable:true,enumerable:true,configurable:true});
  return values;
 };
 const transaction={checkSocket:()=>{if(socketSeen)throw socketError;},markUncertain:()=>{explicitUncertain=true;},fail:(error:unknown,options?:{outcome:'uncertain'})=>{
  if(options?.outcome==='uncertain')explicitUncertain=true;
  if(!poisoned){latePoison=phase!=='work';poisoned=true;poison=error;}
  else if(!Object.is(error,poison)){
   if(additionalCount===0xffffffff)throw new RangeError('Too many transaction failures.');
   additionalPoisons={value:error,previous:additionalPoisons};additionalCount++;
  }
 }};
 let failed=false;
 let original:unknown;
 let poisonCapturedAtFailure=false;
 let rollbackError:unknown;
 let rollbackFailed=false;
 let result!:T;
 try {
  result=await work(transaction);
  if(poisoned)throw poison;
  if(explicitUncertain)throw new Error('Transaction was marked uncertain.');
  if(socketSeen)throw socketError;
  phase='commit';
  const commit=await client.query('commit');
  if(commit?.command==='COMMIT'){
   phase='committed';
  }else{
   if(commit?.command==='ROLLBACK')phase='rejected';
   throw new Error('Transaction did not return a COMMIT command tag.');
  }
 } catch(error) {
  failed=true;
  poisonCapturedAtFailure=poisoned;
  original=poisoned&&!Object.is(error,poison)
   ?transactionFailure('Transaction work and savepoint cleanup failed.',[error,poison])
   :error;
  const rollback=await rollbackWithDeadline(client);
  if(!rollback.ok){rollbackFailed=true;rollbackError=rollback.error;}
 }
 let hookFailed=false;
 let hookError:unknown;
 try {beforeRelease?.();} catch(error) {hookFailed=true;hookError=error;}
 let releaseFailed=false;
 let releaseError:unknown;
 let listenerCleanupFailed=false;
 let listenerCleanupError:unknown;
 try {
  client.release(failed||socketSeen||hookFailed||poisoned||explicitUncertain?new Error('Discard failed transaction client.'):undefined);
 } catch(error) {
  releaseFailed=true;
  releaseError=error;
 } finally {
  if(!releaseFailed)try{client.removeListener('error',onError);}catch(error){listenerCleanupFailed=true;listenerCleanupError=error;}
 }
 if(failed){
  const latePoisons=[...(!poisonCapturedAtFailure&&poisoned&&!Object.is(poison,original)?[poison]:[]),...additionalSnapshot()];
  if(latePoisons.length)original=transactionFailure('Transaction work and savepoint cleanup failed.',[original,...latePoisons]);
 }
 if(failed||poisoned||socketSeen||hookFailed||releaseFailed||listenerCleanupFailed||explicitUncertain){
  const errors:unknown[]=[];
  if(failed)appendDiagnostic(errors,original);
  else if(poisoned){appendDiagnostic(errors,poison);const additional=additionalSnapshot();for(let index=0;index<additional.length;index++)appendDiagnostic(errors,additional[index]);}
  if(rollbackFailed)appendDiagnostic(errors,rollbackError);
  if(socketSeen)appendDiagnostic(errors,socketError);
  if(hookFailed)appendDiagnostic(errors,hookError);
  if(releaseFailed)appendDiagnostic(errors,releaseError);
  if(listenerCleanupFailed)appendDiagnostic(errors,listenerCleanupError);
  if(explicitUncertain||latePoison){
   const failure=transactionFailure('Transaction outcome is uncertain.',errors,'uncertain');
   if(phase==='committed'||phase==='rejected')Object.defineProperty(failure,'commitCommandTag',{
    value:phase==='committed'?'COMMIT':'ROLLBACK',enumerable:false
   });
   throw failure;
  }
  if(phase==='committed'){
   throw transactionFailure('Transaction committed, but a client or transaction failure was reported.',errors,'committed');
  }
  if(phase==='rejected'){
   throw transactionFailure('Transaction was rejected with a ROLLBACK command tag.',errors,'rejected');
  }
  if(phase==='work'&&!rollbackFailed){
   if(!socketSeen&&!hookFailed&&!releaseFailed&&!listenerCleanupFailed)throw original;
   throw transactionFailure('Transaction was rejected, but client cleanup failed.',errors,'rejected');
  }
  if(phase==='commit'||socketSeen){
   throw transactionFailure('Transaction outcome is uncertain.',errors,'uncertain');
  }
  throw transactionFailure('Transaction failed during cleanup.',errors,'uncertain');
 }
 return result;
}
