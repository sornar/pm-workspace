import test from 'node:test';
import assert from 'node:assert/strict';
import type {OverviewTaskSummary,OverviewPage} from '../src/domain/overview-view.ts';
import {groupWorkMap} from '../src/domain/work-map.ts';
import {meetingAgenda,agendaForReason} from '../src/domain/meeting-agenda.ts';

const snap='2026-12-26T17:00:00.000Z'; // Midnight on 27 December in Bangkok.
const weekStart='2026-12-21';
const visible={
 workstreams:[{id:'ws',teamId:'alpha',name:'Studio'},{id:'ws2',teamId:'beta',name:'Workshop'}],
 projects:[{project:{id:'one',title:'First'},reviewTeamIds:['alpha','beta']},{project:{id:'two',title:'Second'}}]
} as OverviewPage;
const row=(id:string,status:OverviewTaskSummary['status'],dueDate='',projectId='one',workstream='ws'):OverviewTaskSummary=>
 ({id,title:'Task '+id,status,dueDate,projectId,workstream,priority:'NORMAL',ownerId:'lead',requiresReview:false});
function build(tasks:OverviewTaskSummary[],teamId=''){
 return meetingAgenda(groupWorkMap(visible,tasks,[]),snap,weekStart,teamId);
}

test('each visible open task counts once, every applicable reason survives a filter',()=>{
 const stuck=row('stuck','BLOCKED','2026-12-26');
 const rows=[row('later','IN_PROGRESS','2026-12-27'),row('next','IN_REVIEW','2026-12-29','two'),stuck,
  row('late','NOT_STARTED','2026-12-26'),row('both','IN_REVIEW','2026-12-25'),{...stuck},
  row('closed','DONE','2026-12-22'),row('void','CANCELLED','2026-12-19'),row('future','IN_PROGRESS')];
 const previous=JSON.stringify(rows);
 const a=build(rows);
 assert.equal(a.total,4);
 assert.deepEqual(a.counts,{BLOCKED:1,OVERDUE:3,IN_REVIEW:2});
 assert.deepEqual(a.groups.map(g=>g.name),['First','Second']);
 assert.deepEqual(a.groups[0].items.map(item=>item.id),['stuck','both','late']);
 assert.deepEqual(a.groups[0].items[0].reasons,['BLOCKED','OVERDUE']);
 const urgent=agendaForReason(a,'OVERDUE');
 assert.equal(urgent.length,1);
 assert.deepEqual(urgent[0].items.map(t=>t.id),['stuck','both','late']);
 assert.deepEqual(agendaForReason(a,'IN_REVIEW').flatMap(g=>g.items.map(t=>t.id)),['both','next']);
 assert.equal(agendaForReason(a,'ALL'),a.groups);
 assert.equal(JSON.stringify(rows),previous);
 assert.equal(a.groups[0].items.length,3);
});

test('team and week handoff uses only supported review parameters and only visible project metadata',()=>{
 const rows=[row('staff','BLOCKED','','one'),row('staff-2','BLOCKED','','one','ws2'),row('hidden','BLOCKED','','two','ws-hidden'),
  row('unfiled','BLOCKED','',''),row('unknown','BLOCKED','','unavailable-project')];
 const a=build(rows,'alpha');
 assert.equal(a.total,3);
 assert.deepEqual(a.groups.map(g=>g.kind),['project','routine','unavailable']);
 assert.equal(a.groups[0].href,'/project-review?project=one&weekStart=2026-12-21&team=alpha');
 for(const g of a.groups.slice(1)){assert.equal(g.href,null);assert.equal(g.name,null)}
 assert.doesNotMatch(JSON.stringify(a),/unavailable-project|hidden|staff-2|ownerId|workstream/);
 const all=build(rows);
 assert.equal(all.total,4);
 assert.equal(all.groups[0].items.length,2);
 assert.equal(all.groups[0].href,'/project-review?project=one&weekStart=2026-12-21');
 const refreshed=meetingAgenda(groupWorkMap({...visible,workstreams:[]},rows,[]),snap,weekStart,'alpha');
 assert.equal(refreshed.total,0);
 assert.deepEqual(refreshed.groups,[]);
 assert.equal(agendaForReason(refreshed,'BLOCKED').length,0);
});

test('a compatibility project with no matching review binding never widens a team handoff',()=>{
 const jobs=[row('pending','BLOCKED','','two')];
 const selected=build(jobs,'alpha');
 assert.equal(selected.total,1);
 assert.equal(selected.groups[0].name,'Second');
 assert.equal(selected.groups[0].href,null);
 assert.equal(build(jobs).groups[0].href,'/project-review?project=two&weekStart=2026-12-21');
});

test('two unbound projects keep distinct stable identities through a topic change',()=>{
 const jobs=[row('first','BLOCKED','','one'),row('second','IN_REVIEW','','two')];
 const agenda=meetingAgenda(groupWorkMap(visible,jobs,[]),snap,'','alpha');
 assert.equal(agenda.groups.length,2);
 assert.ok(agenda.groups.every(group=>group.href===null));
 assert.equal(new Set(agenda.groups.map(group=>group.key)).size,2);
 const [filtered]=agendaForReason(agenda,'IN_REVIEW');
 assert.equal(filtered.key,agenda.groups.find(group=>group.name==='Second')?.key);
 assert.equal(filtered.items[0].title,'Task second');
});

test('the observation time controls overdue at the Bangkok date boundary and missing context fails closed',()=>{
 const groups=groupWorkMap(visible,[row('deadline','IN_PROGRESS','2026-12-26')],[]);
 assert.equal(meetingAgenda(groups,'2026-12-26T16:59:59Z',weekStart,'').total,0);
 assert.equal(meetingAgenda(groups,snap,weekStart,'').total,1);
 assert.equal(meetingAgenda(groups,'invalid',weekStart,'').total,0);
 assert.equal(meetingAgenda(groups,snap,'','').groups[0].href,null);
});

test('review links encode values and never add an owner, a task, status or an implied team',()=>{
 const id='one&owner=forged';
 const overview={...visible,projects:[{...visible.projects[0],project:{...visible.projects[0].project,id}}]};
 const groups=groupWorkMap(overview,[row('item','BLOCKED','',id)],[]);
 const url=new URL(meetingAgenda(groups,snap,weekStart,'').groups[0].href!,'https://example.invalid');
 assert.equal(url.pathname,'/project-review');
 assert.deepEqual([...url.searchParams],[['project',id],['weekStart',weekStart]]);
});
