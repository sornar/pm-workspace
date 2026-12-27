// Read-only planning aid. This module has no release-host, browser, signing or SQL interface.
// Its clock estimates are never evidence for a permit, a writer state or an authorization.
import {pathToFileURL} from 'node:url';

interface Timing {
 now:number;
 leaseEnd:number;
 availableUntil:number;
 operatorReady:boolean;
 packet?:{
  issuedAt:number;
  expiresAt:number;
  attempt:1|2;
  state:'PENDING'|'UNKNOWN'|'NOT_APPLIED'|'APPLIED';
 };
}

const packetSeconds=300;
const replyMargin=60;
// Allow one five-minute close, two five-minute reopen windows, and 15 minutes for
// route, readbacks, verification and restoring automatic assignment.
const reserveSeconds=3*packetSeconds+15*60;

export function writerWindow(input:Timing){
 const {now,leaseEnd,availableUntil,operatorReady,packet}=input;
 const valid=(v:number)=>Number.isSafeInteger(v)&&v>0&&v<=8.64e15;
 const sharedSeconds=[now,leaseEnd,availableUntil].every(valid)
  ?Math.max(0,Math.floor((Math.min(leaseEnd,availableUntil)-now)/1000)):0;
 const advise=(advice:string,replySeconds=0)=>({advice,sharedSeconds,reserveSeconds,replySeconds});
 if(!packet)return advise(operatorReady===true&&sharedSeconds>=reserveSeconds?'PREPARE':'DEFER');
 const {issuedAt,expiresAt,attempt,state}=packet;
 if(![now,issuedAt,expiresAt,leaseEnd].every(valid)||issuedAt>now||expiresAt<=issuedAt||expiresAt>leaseEnd
  ||expiresAt-issuedAt>packetSeconds*1000||(attempt!==1&&attempt!==2))return advise('RECONCILE');
 if(state==='APPLIED')return advise('VERIFY_WITNESS');
 if(state==='NOT_APPLIED'){
  if(now<expiresAt)return advise('RECONCILE');
  return advise(attempt===1&&operatorReady===true&&sharedSeconds>=packetSeconds+replyMargin?'REVIEW_RETRY':'ESCALATE');
 }
 if(state!=='PENDING'||now>=expiresAt)return advise('RECONCILE');
 const left=Math.min(sharedSeconds,Math.floor((expiresAt-now)/1000))-replyMargin;
 return operatorReady===true&&left>0?advise('REQUEST_CONFIRMATION',left):advise('TOO_LATE');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2);
 const time=(value:string)=>{
  const ms=Date.parse(value);
  if(!Number.isFinite(ms)||new Date(ms).toISOString()!==value)throw Error('Use ISO UTC with milliseconds.');
  return ms;
 };
 if(![3,7].includes(args.length)||!['ready','waiting'].includes(args[2]))throw Error(
  'Provide leaseEnd availableUntil ready|waiting [issuedAt expiresAt attempt state]');
 const [end,available,ready,issued,expiry,attempt,state]=args;
 const base={now:Date.now(),leaseEnd:time(end),availableUntil:time(available),operatorReady:ready==='ready'};
 type Packet=NonNullable<Timing['packet']>;
 if(issued&&(!['1','2'].includes(attempt)||!['PENDING','UNKNOWN','NOT_APPLIED','APPLIED'].includes(state)))throw Error('Check attempt and state.');
 const packet:Packet|undefined=args.length===7?{issuedAt:time(issued),expiresAt:time(expiry),
  attempt:attempt==='1'?1:2,state:state as Packet['state']}:undefined;
 const result=writerWindow({...base,packet});
 console.log(JSON.stringify({advisoryOnly:true,...result}));
 if(!['PREPARE','REQUEST_CONFIRMATION'].includes(result.advice))process.exitCode=2;
}
