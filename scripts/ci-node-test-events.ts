import {isAbsolute,relative,resolve,sep} from 'node:path';

type Outcome = {pass:boolean;reasons:string[]};
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const isIndex=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>=0;
const harmless=new Set(['test:enqueue','test:dequeue','test:start','test:complete','test:diagnostic','test:stdout','test:stderr','test:coverage','test:summary','test:watch:drained']);

/** Candidate-owned diagnostic only: this does not authenticate a test or mint release evidence. */
export function createNodeTestEventGate(files:readonly string[],cwd:string){
 const reasons=new Set<string>(),counts=new Map<string,number>();
 const root=typeof cwd==='string'&&isAbsolute(cwd)?resolve(cwd):'';
 const key=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
 if(!root||!Array.isArray(files)||files.length===0)reasons.add('SELECTED_FILES_INVALID');
 if(root&&Array.isArray(files))for(const file of files){
  if(typeof file!=='string'||!file||file.includes('\0')){reasons.add('SELECTED_FILES_INVALID');continue;}
  const absolute=resolve(root,file),inside=relative(root,absolute);
  if(!inside||inside==='..'||inside.startsWith('..'+sep)||isAbsolute(inside)){reasons.add('SELECTED_FILES_INVALID');continue;}
  const id=key(absolute);
  if(counts.has(id))reasons.add('SELECTED_FILES_DUPLICATE');else counts.set(id,0);
 }
 let terminalPlan:number|undefined,topLevelResults=0,finished=false;
 const observe=(event:unknown)=>{
  if(finished){reasons.add('EVENT_AFTER_FINISH');return;}
  if(!isRecord(event)||typeof event.type!=='string'){reasons.add('NODE_EVENT_INVALID');return;}
  if(terminalPlan!==undefined&&['test:enqueue','test:dequeue','test:start','test:complete','test:pass','test:fail','test:plan'].includes(event.type))reasons.add('NODE_TEST_STREAM_INVALID');
  if(event.type==='test:plan'){
   if(!isRecord(event.data)||!isIndex(event.data.nesting)||!isIndex(event.data.count)){reasons.add('NODE_PLAN_INVALID');return;}
   if(event.data.nesting===0&&event.data.file===undefined){
    if(terminalPlan!==undefined)reasons.add('NODE_TEST_STREAM_INVALID');else terminalPlan=Number(event.data.count);
   }
   return;
  }
  if(event.type==='test:fail'){reasons.add('NODE_TEST_FAILED');return;}
  if(event.type!=='test:pass'){
   if(!harmless.has(event.type))reasons.add('NODE_EVENT_UNSUPPORTED');
   return;
  }
  const data=event.data;
  if(!isRecord(data)||typeof data.file!=='string'||!data.file||data.file.includes('\0')||typeof data.name!=='string'||
     !isIndex(data.nesting)||!Number.isSafeInteger(data.line)||Number(data.line)<1||!Number.isSafeInteger(data.column)||Number(data.column)<1||
     !isRecord(data.details)||!['test','suite'].includes(String(data.details.type))){reasons.add('NODE_PASS_INVALID');return;}
  const file=key(resolve(root,data.file));
  if(!counts.has(file)){reasons.add('NODE_TEST_FILE_UNEXPECTED');return;}
  if(data.nesting===0)topLevelResults++;
  for(const field of ['skip','todo']){
   const value=data[field];
   if(value!==undefined&&value!==false){
    if(value===true||typeof value==='string')reasons.add(field==='skip'?'NODE_TEST_SKIPPED':'NODE_TEST_TODO');
    else reasons.add('NODE_PASS_INVALID');
   }
  }
  const wrapper=data.nesting===0&&data.line===1&&data.column===1&&isAbsolute(data.name)&&key(resolve(data.name))===file;
  if(data.details.type==='test'&&!wrapper)counts.set(file,counts.get(file)!+1);
 };
 const finish=():Outcome=>{
  finished=true;
  if(terminalPlan===undefined||terminalPlan!==topLevelResults)reasons.add('NODE_TEST_STREAM_INCOMPLETE');
  if([...counts.values()].some(count=>count===0))reasons.add('NODE_TEST_FILE_EMPTY');
  return {pass:reasons.size===0,reasons:[...reasons].sort()};
 };
 return {observe,finish};
}
