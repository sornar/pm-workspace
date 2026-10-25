import {readFileSync,statSync} from 'node:fs';
import {collectHostedCi,getHostedCiEvidence} from '../server/hosted-ci-provenance.ts';

try{
 const [policyPath,candidateSha,runIdText,attemptText,prText,...extra]=process.argv.slice(2);
 const number=(value:string|undefined)=>{
  if(!value||! /^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value)))throw new Error('HOSTED_LOCATOR_INVALID');
  return Number(value);
 };
 if(!policyPath||!candidateSha||!runIdText||!attemptText||extra.length)throw new Error('HOSTED_INPUTS_REQUIRED');
 if(statSync(policyPath).size>1024*1024)throw new Error('HOSTED_POLICY_TOO_LARGE');
 const policy:unknown=JSON.parse(readFileSync(policyPath,'utf8'));
 const locator={runId:number(runIdText),runAttempt:number(attemptText),...(prText?{pullRequestNumber:number(prText)}:{})};
 const result=await collectHostedCi(candidateSha,policy,locator);
 console.log(JSON.stringify({schema:'smartkpi.hosted-ci-observation.v1',...result,evidence:getHostedCiEvidence(result),
  releaseReady:false,note:'Fresh hosted observation only. Saved JSON cannot satisfy CD04; PM UAT and Production remain separate.'}));
 if(!result.pass)process.exitCode=1;
}catch(error){
 const message=error instanceof Error?error.message:'';
 console.error(JSON.stringify({pass:false,code:/^[A-Z][A-Z0-9_]+$/.test(message)?message:'HOSTED_INPUT_READ_OR_PARSE_FAILED'}));
 process.exitCode=1;
}
