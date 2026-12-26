import {focusOptions,reviewCounts,type BriefLanguage,type ReviewAdvice,type ReviewCounts,type ReviewFocus} from '../src/domain/project-review-brief.ts';

export type ReviewAdvisor=(counts:ReviewCounts,language:BriefLanguage)=>Promise<ReviewAdvice|null>;
const model='gpt-6.1-terra';
const timeoutMs=8_000;

function utcMillis(value:unknown){
 if(typeof value!=='string')return NaN;
 const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(value);
 if(!match)return NaN;
 // Round-trip the UTC components. Date.parse alone can roll February 30 into March.
 const canonical=match[1]+'.'+(match[2]??'').padEnd(3,'0')+'Z';
 const timestamp=Date.parse(canonical);
 return Number.isFinite(timestamp)&&new Date(timestamp).toISOString()===canonical?timestamp:NaN;
}

// The deployment operator verifies zero-cost credit terms, reserve and expiry first.
// A fixed minute bucket can admit two requests in a rolling minute. Reserve
// 4096 input and 256 output tokens per call, with at most 61 calls per grant.
function grantExpiry(value:string|undefined,project:string,now:number){
 if(!value)return 0;
 try{
  const grant=JSON.parse(value);
  const start=utcMillis(grant.verifiedAt),end=utcMillis(grant.expiresAt);
  if(grant.project!==project||grant.model!==model||
   !Number.isFinite(grant.availableAfterReserveUsd)||grant.availableAfterReserveUsd<1||
   !Number.isSafeInteger(grant.requestsPerMinute)||grant.requestsPerMinute<2||
   !Number.isSafeInteger(grant.tokensPerMinute)||grant.tokensPerMinute<2*(4096+256)||
   !(start<=now&&now+timeoutMs<end&&end-start<=3_600_000))return 0;
  return end;
 }catch{return 0;}
}

function parseAdvice(value:unknown,options:ReviewFocus[],language:BriefLanguage):ReviewAdvice|null{
 if(!value||typeof value!=='object'||!('status' in value)||value.status!=='completed'||
  !('output' in value)||!Array.isArray(value.output))return null;
 const messages=value.output.filter(row=>row?.type!=='reasoning');
 const message=messages[0];
 if(messages.length!==1||message?.type!=='message'||message.role!=='assistant'||message.status!=='completed'||
  !Array.isArray(message.content)||message.content.length!==1)return null;
 const part=message.content[0];
 if(part?.type!=='output_text'||typeof part.text!=='string'||part.text.length>1024)return null;
 const result=JSON.parse(part.text);
 if(!result||Object.keys(result).length!==2||!options.includes(result.focus)||typeof result.question!=='string')return null;
 const question=result.question.trim();
 // One plain discussion question, never model-supplied numbers, links or markup.
 if(question.length<8||question.length>180||!/^[\p{L}\p{M} ,’'-]+\?$/u.test(question))return null;
 if(language==='th'){
  if(!/^[\p{Script=Thai} ,’'-]+\?$/u.test(question)||(question.match(/[ก-ฮ]/gu)?.length??0)<3)return null;
 }else if(!/^[A-Za-z ,’'-]+\?$/.test(question)||!/[A-Za-z]{3,}/.test(question)||(question.match(/[A-Za-z]+/g)?.length??0)<2)return null;
 return {focus:result.focus,question};
}

export function createReviewAdvisor(mode:'demo'|'google',env:Record<string,string|undefined>=process.env,
 fetcher:typeof fetch=fetch,now:()=>number=Date.now):ReviewAdvisor|undefined{
 const key=env.OPENAI_API_KEY?.trim(),project=env.OPENAI_PROJECT_ID?.trim();
 if(mode!=='google'||env.CI||env.NODE_ENV==='test'||((env.VERCEL||env.VERCEL_ENV)&&env.VERCEL_ENV!=='production')||
  !key||!project||!/^proj_[A-Za-z0-9_-]{1,120}$/.test(project))return;
 const expires=grantExpiry(env.SMARTKPI_ARSA_GRANT,project,now());
 if(!expires)return;
 return async(facts,language)=>{
  const counts=reviewCounts(facts),options=focusOptions(counts);
  if(!counts.open||!options.length||Object.values(counts).some(n=>!Number.isSafeInteger(n)||n<0)||
   counts.done+counts.open!==counts.total||options.some(key=>counts[key]>counts.open)||
   now()+timeoutMs>=expires)return null;
  try{
   const response=await fetcher('https://api.openai.com/v1/responses',{
    method:'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key,'OpenAI-Project':project},
    body:JSON.stringify({
     model,service_tier:'default',store:false,reasoning:{effort:'none'},max_output_tokens:256,
     instructions:'Prioritize one specific issue for a weekly project meeting from the allowed focus options. '+
      'The counts are current. Blocked, overdue, awaiting review and undated tasks can overlap. Never add them. '+
      'Ask one practical question about that priority. Use plain '+(language==='th'?'Thai':'English')+
      ' and end with ?. No names, invented facts, digits, links or formatting. Stay under 180 characters.',
     input:JSON.stringify(counts),
     text:{format:{type:'json_schema',name:'weekly_review',strict:true,schema:{
      type:'object',additionalProperties:false,required:['focus','question'],
      properties:{focus:{type:'string',enum:options},question:{type:'string'}},
     }}},
    }),
   });
   if(!response.ok){await response.body?.cancel();return null;}
   return parseAdvice(await response.json(),options,language);
  }catch{return null;}
 };
}
