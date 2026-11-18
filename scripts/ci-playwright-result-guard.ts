type Result={pass:boolean;reasons:string[]};
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const count=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>=0;

/** Diagnostic only. JSON and scenario IDs controlled by a candidate are not release evidence. */
export function evaluatePlaywrightResults(input:unknown,required:readonly string[]):Result{
 const reasons=new Set<string>(),expected=new Set<string>(),seen=new Set<string>();
 if(!Array.isArray(required)||required.length===0||required.length>100000)reasons.add('INVENTORY_INVALID');
 else for(const value of required){
  try{
   const parts=JSON.parse(value);
   if(!Array.isArray(parts)||parts.length!==2||typeof parts[0]!=='string'||!parts[0]||typeof parts[1]!=='string'||JSON.stringify(parts)!==value){reasons.add('INVENTORY_INVALID');continue;}
   if(expected.has(value))reasons.add('INVENTORY_DUPLICATE');else expected.add(value);
  }catch{reasons.add('INVENTORY_INVALID');}
 }
 if(!record(input)||!Array.isArray(input.suites)||!Array.isArray(input.errors)||!record(input.stats)){
  reasons.add('REPORT_INVALID');return {pass:false,reasons:[...reasons].sort()};
 }
 if(input.errors.length)reasons.add('REPORT_ERRORS');
 const stats=input.stats;
 if(!count(stats.expected)||!count(stats.unexpected)||!count(stats.flaky)||!count(stats.skipped)||
  stats.unexpected!==0||stats.flaky!==0||stats.skipped!==0)reasons.add('REPORT_STATS_INVALID');
 if(input.suites.length>100000){reasons.add('REPORT_INVALID');return {pass:false,reasons:[...reasons].sort()};}
 const queue:unknown[]=[...input.suites],visited=new Set<object>();let examined=0,reported=0;
 while(queue.length){
  const suite=queue.pop();
  if(!record(suite)||visited.has(suite)||++examined>100000){reasons.add('REPORT_INVALID');break;}
  visited.add(suite);
  if(!Array.isArray(suite.specs)||(suite.suites!==undefined&&!Array.isArray(suite.suites))){reasons.add('REPORT_INVALID');continue;}
  if(suite.specs.length>100000-examined){reasons.add('REPORT_INVALID');break;}
  if(Array.isArray(suite.suites)){
   if(queue.length+suite.suites.length+examined>100000){reasons.add('REPORT_INVALID');break;}
   for(const child of suite.suites)queue.push(child);
  }
  for(const spec of suite.specs){
   if(++examined>100000){reasons.add('REPORT_INVALID');break;}
   if(!record(spec)||typeof spec.id!=='string'||!spec.id||typeof spec.ok!=='boolean'||!Array.isArray(spec.tests)||!spec.tests.length){reasons.add('REPORT_INVALID');continue;}
   if(!spec.ok)reasons.add('SCENARIO_NOT_PASSED');
   if(spec.tests.length>100000-examined){reasons.add('REPORT_INVALID');break;}
   for(const scenario of spec.tests){
    if(++examined>100000){reasons.add('REPORT_INVALID');break;}
    if(!record(scenario)||typeof scenario.projectId!=='string'||!Array.isArray(scenario.results)||!Array.isArray(scenario.annotations)){
     reasons.add('REPORT_INVALID');continue;
    }
    reported++;
    const id=JSON.stringify([spec.id,scenario.projectId]);
    if(seen.has(id))reasons.add('SCENARIO_DUPLICATE');else seen.add(id);
    if(!expected.has(id))reasons.add('SCENARIO_UNEXPECTED');
    const result=scenario.results.length===1?scenario.results[0]:undefined;
    if(scenario.expectedStatus!=='passed'||scenario.status!=='expected'||!record(result)||result.status!=='passed'||result.retry!==0||
      !Array.isArray(result.errors)||result.errors.length!==0||scenario.annotations.some(annotation=>!record(annotation)||typeof annotation.type!=='string'||['skip','fixme','fail'].includes(annotation.type))){
     reasons.add('SCENARIO_NOT_PASSED');
    }
   }
  }
 }
 if([...expected].some(id=>!seen.has(id)))reasons.add('SCENARIO_MISSING');
 if(reported===0||stats.expected!==reported)reasons.add('REPORT_STATS_INVALID');
 return {pass:reasons.size===0,reasons:[...reasons].sort()};
}
