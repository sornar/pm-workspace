import type {PlanAllocation} from './planning-model.ts';

export interface PlanComparisonRow {
 taskId:string;
 memberId:string;
 weekStart:string;
 baselineHours:number;
 candidateHours:number;
 deltaHours:number;
}

export interface PlanComparisonSummary {
 baselineHours:number;
 candidateHours:number;
 netHours:number;
 replacementHours:number;
 releasedCapacityHours:number;
 additionalCapacityHours:number;
}

const rounded=(value:number)=>Number(value.toFixed(2));
const key=(row:PlanAllocation)=>`${row.taskId}|${row.memberId}|${row.weekStart}`;

export function comparePlanAllocations(baseline:PlanAllocation[],candidate:PlanAllocation[]):{rows:PlanComparisonRow[];summary:PlanComparisonSummary}{
 const baselineByKey=new Map<string,PlanAllocation>(),candidateByKey=new Map<string,PlanAllocation>();
 for(const row of baseline)baselineByKey.set(key(row),row);
 for(const row of candidate)candidateByKey.set(key(row),row);
 const keys=new Set([...baselineByKey.keys(),...candidateByKey.keys()]);
 const rows=[...keys].map(value=>{
  const before=baselineByKey.get(value),after=candidateByKey.get(value),source=after??before!;
  const baselineHours=before?.hours??0,candidateHours=after?.hours??0;
  return {taskId:source.taskId,memberId:source.memberId,weekStart:source.weekStart,baselineHours:rounded(baselineHours),candidateHours:rounded(candidateHours),deltaHours:rounded(candidateHours-baselineHours)};
 }).sort((a,b)=>a.weekStart.localeCompare(b.weekStart)||a.memberId.localeCompare(b.memberId)||a.taskId.localeCompare(b.taskId));
 const baselineHours=rounded(baseline.reduce((sum,row)=>sum+row.hours,0)),candidateHours=rounded(candidate.reduce((sum,row)=>sum+row.hours,0));
 const decreased=rows.reduce((sum,row)=>sum+Math.max(0,-row.deltaHours),0),increased=rows.reduce((sum,row)=>sum+Math.max(0,row.deltaHours),0);
 return {rows,summary:{baselineHours,candidateHours,netHours:rounded(candidateHours-baselineHours),replacementHours:rounded(Math.min(decreased,increased)),releasedCapacityHours:rounded(Math.max(0,decreased-increased)),additionalCapacityHours:rounded(Math.max(0,increased-decreased))}};
}
