import type {Issue,IssueFilter} from '../../domain/issue-model.ts';

export const emptyFilter:IssueFilter={name:'',query:'',teamId:'',type:'',severity:'',status:'',scope:''};

export function matchIssue(item:Issue,filter:IssueFilter,actorId:string):boolean {
  const {scope,query,teamId,type,severity,status}=filter;
  const term=query.toLowerCase().trim();
  return (!term||[item.id,item.title,item.description,item.affectedVersion,item.targetVersion,item.fixedVersion].some(field=>field?.toLowerCase().includes(term)))&&
    (!teamId||teamId===item.teamId)&&(!type||type===item.type)&&(!severity||severity===item.severity)&&(!status||status===item.status)&&
    (!scope||(scope==='mine'&&actorId===item.reporterId)||(scope==='assigned'&&actorId===item.assigneeId)||
      (scope==='awaiting'&&!!item.awaitingMe)||(scope==='watching'&&!!item.watching));
}

const normalize=(s:string)=>s.trim().toLowerCase().normalize().replace(/\s+/g,' ');

export function similarIssues(scoped:Issue[],title:string){
  const query=normalize(title);
  if(query.length<3)return [];
  const words=Array.from(new Set(query.split(' ').filter(word=>word.length>=3)));
  return scoped.filter(item=>{
    if(item.duplicate||item.relations.duplicateOf||item.redacted)return false;
    const candidate=normalize(item.title);
    return candidate.includes(query)||(candidate.length>=5&&query.includes(candidate))||
      (words.length>=2&&words.filter(word=>candidate.includes(word)).length/words.length>=0.75);
  }).slice(0,4);
}

function group(items:Issue[],key:(item:Issue)=>string) {
  const buckets=new Map<string,Issue[]>();
  for(const issue of items){
    const name=key(issue);
    const bucket=buckets.get(name);
    if(bucket)bucket.push(issue);
    else buckets.set(name,[issue]);
  }
  return buckets;
}
const percentage=(count:number,total:number)=>total?Math.round(count/total*100):null;
export const unresolved=(item:Issue)=>!['RESOLVED','CLOSED','REJECTED','CANCELLED'].includes(item.status);

// Only the server-scoped view may enter this calculation. Each count retains its drill-down population.
export function issueMetrics(scoped:Issue[],now:string) {
  const total=scoped.filter(item=>!item.duplicate&&!item.relations.duplicateOf);
  const open=total.filter(unresolved);
  const resolved=total.filter(item=>item.resolvedAt&&['RESOLVED','CLOSED'].includes(item.status));
  const compliant=resolved.filter(item=>item.sla.compliant);
  const reopened=total.filter(item=>item.reopenCount>0);
  const ages=group(open,item=>{
    const days=(Date.parse(now)-Date.parse(item.createdAt))/86400000;
    return days<3?'0–2':days<7?'3–6':days<14?'7–13':days<30?'14–29':'30+';
  });
  return {
    total,open,resolved,compliant,reopened,ages,
    overdue:open.filter(item=>item.sla.overdue),
    critical:open.filter(item=>item.severity==='CRITICAL'),
    compliance:percentage(compliant.length,resolved.length),
    average:resolved.length?Math.round(resolved.reduce((sum,item)=>sum+item.sla.resolutionElapsed,0)/resolved.length):null,
    reopenRate:percentage(reopened.length,total.length),
    months:group(total,item=>new Date(Date.parse(item.createdAt)+7*3600000).toISOString().slice(0,7)),
    categories:group(total,item=>item.type),workload:group(open,item=>item.assigneeId),
  };
}
