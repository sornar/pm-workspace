import test from 'node:test';
import assert from 'node:assert/strict';
import type {Issue} from '../src/domain/issue-model.ts';
import {issueMetrics,matchIssue,similarIssues,emptyFilter} from '../src/components/workspace/issue-metrics.ts';

function fixture(fields:Partial<Issue>):Issue {
  return {id:'ISS-000001',title:'Export missing rows',description:'header',type:'OPERATION',status:'OPEN',severity:'MODERATE',
    createdAt:'2026-11-30T19:00:00Z',reporterId:'me',assigneeId:'you',relations:{duplicateOf:''},sla:{overdue:false,compliant:true,resolutionElapsed:0},...fields} as Issue;
}
test('drill downs exclude duplicates, use Bangkok months and retain only scoped records',()=>{
  const items=[fixture({}),fixture({id:'b',status:'CLOSED',reopenCount:1,resolvedAt:'2026-12-10T02:00:00Z',sla:{compliant:false,resolutionElapsed:180} as Issue['sla']}),
    fixture({id:'c',relations:{duplicateOf:'b'} as Issue['relations']})];
  const metrics=issueMetrics(items,'2026-12-11T02:00:00Z');
  assert.equal(metrics.total.length,2);
  assert.equal(metrics.open.length,1);
  assert.equal(metrics.average,180);
  assert.equal(metrics.reopenRate,50);
  assert.equal(metrics.compliance,0);
  assert.equal(metrics.months.get('2026-12')?.length,2);
  assert.equal(metrics.ages.get('7–13')?.length,1);
  assert.equal(metrics.workload.get('you')?.length,1);
  assert.equal(issueMetrics([], '2026-12-11T02:00:00Z').compliance,null);
  const hiddenMaster=fixture({duplicate:true});
  assert.equal(issueMetrics([hiddenMaster], '2026-12-11T02:00:00Z').total.length,0);
  assert.deepEqual(similarIssues([hiddenMaster], 'Export missing rows'),[]);
});
test('personal filters apply together, scoped title suggestions omit duplicates',()=>{
  const issue=fixture({});
  assert.equal(matchIssue(issue,{...emptyFilter,scope:'mine',query:'HEADER'},'me'),true);
  assert.equal(matchIssue(issue,{...emptyFilter,scope:'assigned'},'me'),false);
  assert.equal(matchIssue(issue,{...emptyFilter,scope:'awaiting'},'me'),false);
  assert.equal(matchIssue(issue,{...emptyFilter,severity:'MAJOR'},'me'),false);
  assert.deepEqual(similarIssues([issue,fixture({id:'b',relations:{duplicateOf:issue.id} as Issue['relations']})],'export missing'),[issue]);
  assert.equal(similarIssues([issue],'ex').length,0);
  const thai=fixture({title:'รายงานต้นทุนเปิดไม่ได้',severity:'CRITICAL',status:'PENDING',watching:true,teamId:'local',awaitingMe:true});
  assert.deepEqual(similarIssues([thai],'รายงานต้นทุน'),[thai]);
  assert.equal(matchIssue(thai,{...emptyFilter,scope:'watching',query:'ต้นทุน',status:'PENDING',teamId:'local',severity:'CRITICAL'},'you'),true);
  assert.equal(matchIssue(thai,{...emptyFilter,scope:'awaiting'},'you'),true);
  assert.equal(matchIssue(thai,{...emptyFilter,teamId:'other'},'you'),false);
  assert.equal(matchIssue(thai,{...emptyFilter,scope:'assigned'},'you'),true);
});
