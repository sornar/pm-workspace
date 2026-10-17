/** CPU/serialization benchmark only. No environment file or database connection. */
import {performance} from 'node:perf_hooks';
import {writeFile,mkdir} from 'node:fs/promises';
import {demoSeed} from '../src/domain/seed.ts';
import {materializeCurrent} from '../src/domain/current-state.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {PM_TABLES,tableRows,stateFromTables} from '../server/pm-tables.ts';
import {writePmState} from '../server/postgres-state.ts';

const label=process.argv[2]??'current';
if(!/^[a-z-]+$/.test(label))throw Error('Use a simple report label.');
const samples=15,results=[];
async function measure(fn:()=>unknown|Promise<unknown>){
 const values:number[]=[];for(let i=0;i<samples+3;i++){const start=performance.now();await fn();if(i>=3)values.push(performance.now()-start);}
 values.sort((a,b)=>a-b);return {p50Ms:values[Math.floor(samples*.5)],p95Ms:values[Math.ceil(samples*.95)-1]};
}
for(const count of [1000,10000]){
 const state=materializeCurrent(demoSeed(new Date('2026-09-16T00:00:00Z'))),base=state.tasks[0];
 state.projects=Array.from({length:count/100},(_,i)=>({...state.projects[0],id:`bench-project-${i}`}));
 state.tasks=Array.from({length:count},(_,i)=>({...base,id:`bench-task-${i}`,ownerId:'demo_pm',projectId:state.projects[i%state.projects.length].id,status:'IN_PROGRESS' as const}));
 state.updates=state.tasks.map((t,i)=>({id:`bench-update-${i}`,taskId:t.id,authorId:'demo_pm',kind:'PROGRESS' as const,message:'Synthetic update',createdAt:base.createdAt}));
 state.links=[];state.activity=[];
 const tables=Object.fromEntries(PM_TABLES.map(def=>[def.table,tableRows(state,def)]));
 const encoded=JSON.stringify(tables),memoryBefore=process.memoryUsage();
 const read=await measure(()=>publicData(stateFromTables(JSON.parse(encoded))));
 const command=await measure(()=>applyCommand(state,'demo_pm',{requestId:crypto.randomUUID(),command:{type:'UPDATE_TASK',id:state.tasks[0].id,version:state.tasks[0].version,patch:{title:'Benchmark change'}}},base.createdAt));
 const after=applyCommand(state,'demo_pm',{requestId:crypto.randomUUID(),command:{type:'UPDATE_TASK',id:state.tasks[0].id,version:state.tasks[0].version,patch:{title:'Benchmark change'}}},base.createdAt).state;
 const persistence=await measure(()=>writePmState({query:async()=>({rows:[],rowCount:0})} as never,'synthetic',state,after));
 results.push({tasks:count,projects:state.projects.length,updates:state.updates.length,read,command,persistenceDiff:persistence,payloadBytes:Buffer.byteLength(JSON.stringify(publicData(state))),memoryBefore,memoryAfter:process.memoryUsage()});
}
await mkdir('.data',{recursive:true});
const report={label,node:process.version,samples,scope:'CPU only; mock SQL sink; excludes PostgreSQL/network latency; memory is process usage, not retained heap',results};
await writeFile(`.data/benchmark-${label}.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
