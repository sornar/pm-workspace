import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,NOW,envelope} from './fixtures.ts';
import {releaseMetadata} from '../src/lib/release.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import {applyIssueCommand,issueView} from '../src/domain/issues.ts';
import {applyCommand,publicData} from '../src/domain/engine.ts';
import {
 applyReleaseCenterCommand,validateReleaseCenterCommand,releaseCenterView,
 releaseAnnouncement,releasePrecheck,reconcileRelease,type TrustedReleaseEvent,
 type ReleaseCenterCommand
} from '../src/domain/release-center.ts';

const version=releaseMetadata.version;
const edit:ReleaseCenterCommand={
 type:'release.edit',release:version,version:0,teamId:'',category:'FEATURE',
 th:{title:'หน้าหลัก',description:'ค้นหางาน',highlight:'ค้นหาตามทีม'},
 en:{title:'Home',description:'Find tasks',highlight:'Search by team'},
 image:'https://example.org/home.png',issueIds:[]
};
const verified:TrustedReleaseEvent={
 eventId:'ship_1',kind:'PRODUCTION_VERIFIED',version,commit:'a'.repeat(40),occurredAt:NOW,issueIds:[]
};
const rollback:TrustedReleaseEvent={
 ...verified,eventId:'revert_1',kind:'ROLLED_BACK',occurredAt:'2026-09-12T04:00:00.000Z'
};

test('only a trusted release can set build, status, date and fixed version',()=>{
 const s=fixture(),[pm,user]=s.members;
 assert.equal(releaseAnnouncement(s,user),null);
 const {releases}=releaseCenterView(s,user);
 const [candidate]=releases;
 assert.equal(candidate.version,version);
 assert.equal(candidate.status,'UNVERIFIED');
 // The next release can be either a feature or a fix. Keep the historical
 // category checks bound to the actual releases as new versions are added.
 assert.deepEqual(releases.filter(row=>['2.12.0','2.11.0','2.10.0','2.9.1','2.9.0'].includes(row.version))
  .map(row=>[row.version,row.category]),[['2.12.0','FEATURE'],['2.11.0','FEATURE'],['2.10.0','FEATURE'],['2.9.1','FIX'],['2.9.0','FEATURE']]);
 for(const raw of [
  verified,{...edit,type:'release.verify'},{...edit,commit:verified.commit},
  {...edit,status:'PRODUCTION_VERIFIED'},{...edit,fixedVersion:version},
  {...edit,en:{...edit.en,date:NOW}},{...edit,category:'ADMIN'},
  {...edit,version:-1},{...edit,image:'javascript:alert(1)'},
  {...edit,image:'https://user:pass@example.org/a.png'},{...edit,image:'https://example.org/photo.jpg?token=private'},
  {...edit,th:{...edit.th,description:'See ISS-000001'}},{...edit,issueIds:['bad']}
 ])assert.throws(()=>validateReleaseCenterCommand(raw),/VALIDATION/);
 assert.throws(()=>applyReleaseCenterCommand(s,user,edit,NOW),/FORBIDDEN/);
 assert.throws(()=>applyReleaseCenterCommand(s,pm,{...edit,release:'8.1.1'},NOW),/NOT_FOUND/);
 assert.throws(()=>applyReleaseCenterCommand(s,pm,{...edit,issueIds:['ISS-000099']},NOW),/FORBIDDEN/);
 assert.equal(applyReleaseCenterCommand(s,pm,validateReleaseCenterCommand(edit),NOW).version,1);
 assert.throws(()=>applyReleaseCenterCommand(s,pm,edit,NOW),/CONFLICT/);
 const item=releaseCenterView(s,user).releases[0];
 assert.equal(item.notes[0].th.title,'หน้าหลัก');
 assert.equal(item.notes[0].en.highlight,'Search by team');
 assert.equal(item.date,null);
 assert.equal(item.status,'UNVERIFIED');
 assert.equal(releaseAnnouncement(s,user),null);
});

test('team PM notes have a team audience even when other teams read the same release',()=>{
 const s=fixture(),[pm,alice,bob]=s.members;
 s.access={...emptyAccessState(),cutover:{mode:'ENFORCED',updatedBy:'pm',updatedAt:NOW,version:1},
  teamMemberships:[{id:'m',role:'TEAM_PM',active:true,memberId:alice.id,teamId:'DATA_REPORT',source:'MANUAL',createdAt:NOW,updatedAt:NOW,version:1}]};
 for(const actor of [pm,alice,bob])assert.throws(()=>applyReleaseCenterCommand(s,actor,edit,NOW),/FORBIDDEN/);
 assert.throws(()=>applyReleaseCenterCommand(s,alice,{...edit,teamId:'B'},NOW),/FORBIDDEN/);
 applyReleaseCenterCommand(s,alice,{...edit,teamId:'DATA_REPORT'},NOW);
 assert.equal(releaseCenterView(s,alice).releases[0].notes[0].teamId,'DATA_REPORT');
 assert.equal(releaseCenterView(s,bob).releases[0].notes.length,0);
 assert.equal(releaseCenterView(s,pm).releases[0].notes.length,0);
});

test('preflight binds the full candidate and rejects invalid, duplicate and unknown fix IDs',()=>{
 const s=fixture(),target={version,commit:verified.commit,issueIds:[]};
 assert.deepEqual(releasePrecheck(s,target),{...target,blockers:[]});
 for(const invalid of [{version:'2.9'},{commit:'1234567'},{issueIds:['ISS-000001']},{issueIds:['ISS-000001','ISS-000001']}]){
  assert.throws(()=>releasePrecheck(s,{...target,...invalid}));
 }
});

test('exact replay is harmless, conflicting or stale events cannot rewrite release history',()=>{
 const s=fixture(),[pm,alice,bob]=s.members;
 assert.throws(()=>reconcileRelease(s,rollback));
 assert.equal(reconcileRelease(s,verified).applied,true);
 assert.equal(reconcileRelease(s,verified).applied,false);
 const live=releaseCenterView(s,pm).releases[0];
 assert.equal(live.commit,verified.commit);
 assert.equal(live.date,NOW);
 assert.equal(live.status,'PRODUCTION_VERIFIED');
 assert.equal(releaseAnnouncement(s,bob)?.version,version);
 const dismiss=validateReleaseCenterCommand({type:'release.dismiss',release:version});
 applyReleaseCenterCommand(s,alice,dismiss,NOW);
 assert.equal(releaseAnnouncement(s,alice),null);
 assert.equal(releaseAnnouncement(s,bob)?.version,version);
 assert.throws(()=>reconcileRelease(s,{...verified,commit:'b'.repeat(40)}),/CONFLICT/);
 assert.throws(()=>reconcileRelease(s,{...rollback,occurredAt:'2026-09-11T00:00:00.000Z'}),/CONFLICT/);
 assert.throws(()=>reconcileRelease(s,{...rollback,commit:'b'.repeat(40)}),/CONFLICT/);
 assert.throws(()=>reconcileRelease(s,{...rollback,issueIds:['ISS-000001']}),/CONFLICT/);
 assert.equal(reconcileRelease(s,rollback).applied,true);
 assert.equal(reconcileRelease(s,rollback).applied,false);
 assert.equal(reconcileRelease(s,verified).applied,false);
 assert.equal(releaseAnnouncement(s,bob),null);
 const rolled=releaseCenterView(s,bob).releases[0];
 assert.equal(rolled.status,'ROLLED_BACK');
 assert.equal(rolled.date,NOW);
 assert.equal(rolled.rollbackAt,rollback.occurredAt);
 assert.throws(()=>reconcileRelease(s,{...verified,eventId:'other'}),/CONFLICT/);
});

test('late first delivery preserves newer changes and never lists skipped issues as fixes',()=>{
 const s=fixture(),actor=s.members[1];
 const created=applyIssueCommand(s,actor,{type:'issue.create',title:'Later report',description:'Newly observed',severity:'MODERATE',issueType:'BUG'},'2026-09-13T12:00:00.000Z');
 const late={...verified,issueIds:[created.id]};
 assert.deepEqual(reconcileRelease(s,late).issueIds,[]);
 assert.equal(reconcileRelease(s,late).applied,false);
 assert.equal(issueView(s,actor,'2026-09-13T12:01:00.000Z').issues[0].status,'OPEN');
 assert.deepEqual(releaseCenterView(s,actor).releases[0].fixed,[]);
});

test('confidential links stay scoped through critical preflight, delivery and selective rollback',()=>{
 const s=fixture(),[pm,alice,bob]=s.members;
 const teamId='DATA_REPORT';
 s.access={...emptyAccessState(),teamMemberships:[alice,bob].map((member,i)=>({
  id:'tm'+i,memberId:member.id,teamId,role:i===0?'TEAM_PM':'TEAM_MEMBER',source:'MANUAL',createdAt:NOW,updatedAt:NOW,active:true,version:1
 }))};
 const opened='2026-09-11T08:00:00.000Z';
 const report={type:'issue.create',title:'Private report',description:'Private description',issueType:'BUG',severity:'CRITICAL',teamId,confidential:true} as const;
 const hidden=applyIssueCommand(s,alice,report,opened,{version}).id;
 const other=applyIssueCommand(s,bob,{...report,confidential:false,title:'General report',description:'General description',severity:'MINOR'},opened,{version}).id;
 const scoped={...edit,teamId,issueIds:[hidden,other]};
 applyReleaseCenterCommand(s,alice,scoped,NOW);
 assert.deepEqual(releasePrecheck(s,{version,commit:verified.commit,issueIds:[]}).blockers,[hidden]);
 assert.deepEqual(releasePrecheck(s,{version:'9.9.9',commit:verified.commit,issueIds:[]}).blockers,[]);
 const event={...verified,issueIds:[other,hidden]};
 assert.deepEqual(releasePrecheck(s,event).blockers,[]);
 assert.deepEqual(new Set(reconcileRelease(s,event).issueIds),new Set(event.issueIds));
 assert.deepEqual(issueView(s,alice,NOW).issues.map(i=>i.status),['RESOLVED','RESOLVED']);
 const privateCheck=()=>{
  for(const member of [pm,bob]){
   const view=releaseCenterView(s,member),dto=JSON.stringify(view);
   assert.ok(!dto.includes(hidden));
   assert.doesNotMatch(dto,/Private report|Private description/);
   assert.deepEqual(view.releases[0].fixed.map(i=>i.id),[other]);
   assert.deepEqual(view.releases[0].notes[0].issueIds,[other]);
  }
 };
 privateCheck();
 // A PM who cannot see the confidential link preserves it on an edit.
 applyReleaseCenterCommand(s,pm,{...scoped,version:1,issueIds:[other]},NOW);
 assert.ok(releaseCenterView(s,alice).releases[0].notes[0].issueIds.includes(hidden));
 const reverted={...rollback,issueIds:[hidden]};
 assert.deepEqual(reconcileRelease(s,reverted).issueIds,[hidden]);
 assert.equal(reconcileRelease(s,reverted).applied,false);
 privateCheck();
 assert.equal(releaseCenterView(s,bob).releases[0].lost.length,0);
 assert.equal(releaseCenterView(s,alice).releases[0].lost[0].id,hidden);
 const issues=issueView(s,alice,rollback.occurredAt).issues;
 assert.equal(issues.find(i=>i.id===other)?.status,'RESOLVED');
 const reopened=issues.find(i=>i.id===hidden);
 assert.equal(reopened?.status,'REOPENED');
 assert.equal(reopened?.fixedVersion,version);
});

test('scoped note replay goes through engine without copies in public activity',()=>{
 const s=fixture(),request=envelope(edit);
 const saved=applyCommand(s,'pm',request,NOW);
 assert.equal(saved.result.version,1);
 assert.deepEqual(applyCommand(saved.state,'pm',request,NOW),saved);
 assert.throws(()=>applyCommand(saved.state,'pm',{...request,command:{...edit,image:''}},NOW),/IDEMPOTENCY_CONFLICT/);
 assert.doesNotMatch(JSON.stringify(publicData(saved.state)),/Find tasks|Search by team|example.org/);
});
