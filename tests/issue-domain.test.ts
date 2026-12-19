import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixture,member} from './fixtures.ts';
import {applyIssueCommand,attachIssueFile,criticalReleaseBlockers,existingIssueKpiIds,issueAttachmentTarget,issueFile,issueView,reconcileIssueRelease,validateIssueCommand} from '../src/domain/issues.ts';
import {emptyAccessState} from '../src/domain/access.ts';
import type {IssueCommand} from '../src/domain/issue-model.ts';

const time='2026-09-14T01:00:00.000Z'; // Monday, 08:00 Bangkok.
const a='MASTER_ORDER_ALLOCATION',b='DATA_REPORT';
const create={type:'issue.create',title:'Order problem',description:'Unexpected delay',severity:'MODERATE',issueType:'OPERATION',teamId:a} as const;
function setup(){
 const state=fixture(),access=emptyAccessState();
 state.current=[{id:'workstream:MASTER_DATA',kind:'workstream',entityId:'MASTER_DATA',body:{id:'MASTER_DATA',teamId:a,name:'Master Data',description:'',version:1}}];
 state.members.push(member('lead'),member('peer'),member('other'));
 state.access=access;access.cutover={mode:'ENFORCED',version:1,updatedAt:time,updatedBy:'pm'};
 access.workspaceRoles=[{id:'w',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:time,updatedAt:time}];
 for(const [id,teamId,pm] of [['lead',a,true],['alice',a,false],['peer',a,false],['bob',b,false],['other',b,true]] as const)
  access.teamMemberships.push({id,memberId:id,teamId,role:pm?'TEAM_PM':'TEAM_MEMBER',active:true,version:1,source:'MANUAL',createdAt:time,updatedAt:time});
 const actor=(id:string)=>state.members.find(m=>m.id===id)!;
 const run=(id:string,cmd:IssueCommand,now=time)=>applyIssueCommand(state,actor(id),validateIssueCommand(cmd),now,{version:'2.9.0'});
 const view=(id:string,now=time)=>issueView(state,actor(id),now);
 const ref=(id='alice',index=0)=>{const {id:issueId,version}=view(id).issues[index];return {id:issueId,version};};
 return {state,run,view,ref,actor};
}

test('confidentiality follows live membership and participants, never admin, mentions, watches or references alone',()=>{
 const {run,view,ref,state,actor}=setup();
 const result=run('alice',{...create,confidential:true});
 assert.deepEqual(result,{id:'ISS-000001',version:1});
 for(const id of ['pm','peer','bob','other']){
  assert.equal(view(id).issues.length,0);
  assert.equal(view(id).notifications.length,0);
  assert.throws(()=>run(id,{type:'issue.watch',...result,watching:true}),/NOT_FOUND/);
 }
 assert.throws(()=>run('lead',{type:'issue.comment',...ref(),text:'hello',mentions:['peer']}),/VALIDATION/);
 run('lead',{type:'issue.triage',...ref(),priority:'HIGH',severity:'MODERATE',assigneeId:'peer'});
 assert.throws(()=>run('alice',{type:'issue.edit',...result,title:'stale',description:'edit',severity:'MINOR'}),/CONFLICT/);
 const note=run('peer',{type:'issue.comment',...ref(),internal:true,text:'private',links:['https://example.test/secret']});
 assert.throws(()=>run('alice',{type:'issue.comment',...ref(),text:'reply',replyTo:note.id}),/VALIDATION/);
 assert.throws(()=>issueAttachmentTarget(state,actor('alice'),result.id,note.id),/NOT_FOUND/);
 assert.equal(view('alice').issues[0].comments.length,0);
 assert.equal(view('alice').issues[0].attachments.length,0);
 assert.equal(view('peer').issues[0].comments[0].text,'private');
 run('lead',{type:'issue.triage',...ref(),priority:'HIGH',severity:'MODERATE',assigneeId:'lead'});
 assert.equal(view('peer').issues.length,0);
 assert.equal(view('peer').notifications.length,0);
});

test('business hours, threshold notices, pauses and reopen preserve elapsed work',()=>{
 const {run,view,ref}=setup();
 run('alice',{...create,severity:'CRITICAL'});
 const initial=view('lead','2026-09-14T01:45:00Z');
 assert.equal(initial.issues[0].sla.ackDueAt,'2026-09-14T02:00:00.000Z');
 assert.ok(initial.notifications.some(n=>n.action==='SLA_ACK_75'));
 run('lead',{type:'issue.status',...ref(),status:'ACKNOWLEDGED'},'2026-09-14T01:46:00Z');
 assert.throws(()=>run('lead',{type:'issue.status',...ref(),status:'PENDING',pause:true},'2026-09-14T03:00:00Z'),/VALIDATION/);
 run('lead',{type:'issue.status',...ref(),status:'PENDING',pause:true,reason:'External dependency'},'2026-09-14T03:00:00Z');
 assert.equal(view('lead','2026-09-15T06:00:00Z').issues[0].sla.resolutionElapsed,120);
 run('lead',{type:'issue.status',...ref(),status:'IN_PROGRESS'},'2026-09-15T06:00:00Z');
 assert.equal(view('lead','2026-09-15T06:00:00Z').issues[0].sla.resolutionDueAt,'2026-09-15T08:00:00.000Z');
 run('lead',{type:'issue.status',...ref(),status:'RESOLVED',resolution:'Restarted'},'2026-09-15T07:00:00Z');
 assert.throws(()=>run('alice',{type:'issue.status',...ref(),status:'CLOSED'}),/VALIDATION/);
 assert.ok(view('alice','2026-09-18T07:00:00Z').notifications.some(n=>n.action==='REMINDER_3'));
 assert.ok(view('lead','2026-09-24T07:00:00Z').notifications.some(n=>n.action==='ESCALATION_7'));
 run('alice',{type:'issue.status',...ref(),status:'REOPENED',reason:'Issue repeated'},'2026-09-25T02:00:00Z');
 const reopened=view('lead','2026-09-25T03:10:00Z');
 assert.equal(reopened.issues[0].sla.resolutionElapsed,250);
 assert.ok(reopened.issues[0].sla.overdue);
 run('lead',{type:'issue.status',...ref(),status:'IN_PROGRESS'},'2026-09-25T03:30:00Z');
 const afterDeadline=view('lead','2026-09-25T03:31:00Z').issues[0];
 assert.equal(afterDeadline.sla.resolutionDueAt,'2026-09-25T03:00:00.000Z');
 assert.equal(afterDeadline.sla.resolutionElapsed,271);
});

test('verified release fixes only listed issues and a verified loss reopens the affected version once',()=>{
 const {run,view,state,ref}=setup();
 const {id}=run('alice',{...create,issueType:'BUG',severity:'CRITICAL'});
 assert.equal(view('alice').issues[0].affectedVersion,'2.9.0');
 assert.deepEqual(criticalReleaseBlockers(state,'2.9.0',[]),[id]);
 assert.deepEqual(criticalReleaseBlockers(state,'2.9.1',[]),[]);
 assert.deepEqual(criticalReleaseBlockers(state,'2.9.0',[id]),[]);
 assert.throws(()=>validateIssueCommand({...create,fixedVersion:'2.9.1'}),/VALIDATION/);
 const event={version:'2.9.1',issueIds:[id],at:'2026-09-14T02:00:00Z',build:'verified-a',rollback:false};
 assert.deepEqual(reconcileIssueRelease(state,event),[id]);
 assert.deepEqual(reconcileIssueRelease(state,event),[]);
 const fixed=view('alice').issues[0];
 assert.equal(fixed.status,'RESOLVED');assert.equal(fixed.fixedVersion,'2.9.1');
 assert.throws(()=>run('alice',{type:'issue.status',...ref(),status:'CLOSED',rca:{rootCause:'x',corrective:'y',preventive:'z',whys:['1']}}),/VALIDATION/);
 run('alice',{type:'issue.status',...ref(),status:'CLOSED',rca:{rootCause:'x',corrective:'y',preventive:'z',whys:['1','2','3','4','5']}},'2026-09-14T03:00:00Z');
 const rollback={...event,at:'2026-09-14T04:00:00Z',rollback:true};
 assert.deepEqual(reconcileIssueRelease(state,{...rollback,version:'2.9.2'}),[]);
 assert.deepEqual(reconcileIssueRelease(state,rollback),[id]);
 assert.deepEqual(reconcileIssueRelease(state,rollback),[]);
 assert.deepEqual(reconcileIssueRelease(state,event),[]);
 const reopened=view('alice','2026-09-14T04:30:00Z').issues[0];
 assert.equal(reopened.status,'REOPENED');assert.equal(reopened.fixedVersion,'2.9.1');assert.equal(reopened.rolledBack,true);
 assert.equal(reopened.sla.resolutionElapsed,90);
});

test('private file metadata does not include object keys and content cannot be fetched outside the live scope',()=>{
 const {run,state,view,actor}=setup();
 const {id,version}=run('alice',create);
 const file={id:'file',name:'notes.pdf',mime:'application/pdf',bytes:500,objectKey:'private-object'};
 assert.throws(()=>attachIssueFile(state,actor('alice'),id,version,{...file,bytes:5242881},time),/VALIDATION/);
 attachIssueFile(state,actor('alice'),id,version,file,time);
 assert.equal(issueFile(state,actor('peer'),id,file.id).objectKey,file.objectKey);
 assert.throws(()=>issueFile(state,actor('bob'),id,file.id),/NOT_FOUND/);
 assert.ok(!JSON.stringify(view('alice')).includes(file.objectKey));
 assert.throws(()=>issueAttachmentTarget(state,actor('peer'),id),/FORBIDDEN/);
 assert.throws(()=>attachIssueFile(state,actor('peer'),id,version+1,{...file,id:'other'},time),/FORBIDDEN/);
 run('pm',{type:'issue.redact',id,version:version+1,reason:'Masked'});
 assert.throws(()=>issueAttachmentTarget(state,actor('alice'),id),/FORBIDDEN/);
 assert.throws(()=>attachIssueFile(state,actor('alice'),id,version+2,{...file,id:'new'},time),/FORBIDDEN/);
});

test('file permissions are rechecked on role withdrawal, internal attachment and terminal writes',()=>{
 const {state,run,actor,ref,view}=setup();
 const {id}=run('alice',{...create,confidential:true});
 run('lead',{type:'issue.triage',...ref(),severity:'MODERATE',priority:'NORMAL',assigneeId:'peer'});
 const note=run('peer',{type:'issue.comment',...ref(),text:'Internal',internal:true});
 const file={id:'file',name:'draft.pdf',mime:'application/pdf',bytes:38,objectKey:'private',commentId:note.id};
 attachIssueFile(state,actor('peer'),id,note.version,file,time);
 assert.equal(issueFile(state,actor('lead'),id,file.id).objectKey,'private');
 assert.throws(()=>issueFile(state,actor('alice'),id,file.id),/NOT_FOUND/);
 state.access!.teamMemberships.find(row=>row.memberId==='peer')!.active=false;
 assert.equal(view('peer').issues.length,0);
 assert.throws(()=>issueFile(state,actor('peer'),id,file.id),/NOT_FOUND/);
 assert.throws(()=>issueAttachmentTarget(state,actor('peer'),id,note.id),/NOT_FOUND/);
 run('alice',{type:'issue.status',...ref(),status:'CANCELLED',reason:'Withdrawn'},'2026-09-14T02:00:00Z');
 assert.throws(()=>issueAttachmentTarget(state,actor('alice'),id),/FORBIDDEN/);
 const cancelled=view('alice','2026-09-30T09:00:00Z').issues[0];
 assert.equal(view('lead').issues[0].comments[0].text,'Internal');
 assert.equal(view('alice').issues[0].comments.length,0);
 assert.equal(cancelled.sla.resolutionElapsed,60);
 assert.equal(cancelled.sla.overdue,false);
 assert.equal(cancelled.sla.resolutionDueAt,'');
});

test('confidential reporter without team PM can withdraw and admins are not granted access',()=>{
 const {state,view,run,ref}=setup();
 state.access!.teamMemberships.find(row=>row.memberId==='lead')!.active=false;
 run('alice',{...create,confidential:true,issueType:'BUG'});
 assert.equal(view('pm').issues.length,0);
 assert.equal(view('alice').issues[0].assigneeId,'');
 run('alice',{type:'issue.status',...ref(),status:'CANCELLED',reason:'Please withdraw'});
 assert.equal(view('alice').issues[0].status,'CANCELLED');
});

test('reporter cannot expose an unauthorized project or KPI and hidden relationships survive edits',()=>{
 const {run,state,actor}=setup();
 state.projects.push({id:'p',title:'Project',description:'',ownerId:'pm',startDate:'',dueDate:'',archived:false,version:1,createdAt:time,updatedAt:time});
 state.access!.projectTeams.push({id:'scope',projectId:'p',teamId:b,version:1,createdAt:time});
 assert.throws(()=>run('alice',{...create,projectId:'p'}),/VALIDATION/);
 assert.throws(()=>run('alice',{...create,kpiIds:[5]}),/VALIDATION/);
 const {id,version}=applyIssueCommand(state,actor('pm'),{...create,projectId:'p',kpiIds:[5]},time,{kpiIds:[5]});
 run('lead',{type:'issue.relate',id,version,projectId:'',kpiIds:[]});
 const scoped=issueView(state,actor('lead'),time).issues[0];
 assert.equal(scoped.relations.projectId,'');
 assert.deepEqual(scoped.relations.kpiIds,[]);
 const all=issueView(state,actor('pm'),time,{kpiIds:[5]}).issues[0];
 assert.equal(all.relations.projectId,'p');
 assert.deepEqual(all.relations.kpiIds,[5]);
});

test('filters, settings, SLA reason and triage ownership are independent and scoped',()=>{
 const {run,view,ref}=setup();
 const config=view('pm').config;
 config.limits.MODERATE={ackMinutes:60,resolutionMinutes:120};
 const edit={type:'issue.config',...config,defaultTeamId:a,reason:'Revised commitment'} as const;
 assert.throws(()=>run('lead',edit),/FORBIDDEN/);
 run('pm',edit);
 assert.throws(()=>run('pm',edit),/CONFLICT/);
 const filter={name:'Assigned',query:'words',teamId:a,type:'',severity:'',status:'',scope:'assigned'};
 run('alice',{type:'issue.filters',version:0,filters:[filter]});
 assert.deepEqual(view('alice').filters,[filter]);
 assert.deepEqual(view('peer').filters,[]);
 run('alice',create);
 assert.equal(view('alice').issues[0].sla.resolutionMinutes,120);
 assert.throws(()=>run('peer',{type:'issue.edit',...ref(),title:'changed',description:'no',severity:'MAJOR'}),/FORBIDDEN/);
 run('alice',{type:'issue.edit',...ref(),title:'changed',description:'more detail',severity:'MAJOR'});
 const triage={type:'issue.triage',severity:'MAJOR',priority:'LOW',assigneeId:'peer',limits:{ackMinutes:120,resolutionMinutes:960},...ref()} as const;
 assert.throws(()=>run('alice',{...triage,reason:'no'}),/FORBIDDEN/);
 assert.throws(()=>run('lead',triage),/VALIDATION/);
 run('lead',{...triage,reason:'Extended due to vendor dependency'});
 assert.equal(view('peer').issues[0].sla.ackMinutes,120);
 assert.ok(view('pm').issues[0].history.some(h=>h.action==='SLA_OVERRIDE'&&h.reason.includes('vendor')));
 const notice=view('peer').notifications.find(n=>n.action==='ASSIGNED')!;
 run('peer',{type:'issue.read',notificationIds:[notice.id]});
 assert.equal(view('peer').notifications.find(n=>n.id===notice.id)?.read,true);
 run('peer',{type:'issue.status',...ref(),status:'ACKNOWLEDGED'});
 assert.throws(()=>run('alice',{type:'issue.edit',...ref(),title:'changed',description:'more detail',severity:'MINOR'}),/FORBIDDEN/);
 run('peer',{type:'issue.status',...ref(),status:'IN_PROGRESS'});
 run('peer',{type:'issue.status',...ref(),status:'RESOLVED',resolution:'Updated forecast'});
 const close={type:'issue.status',...ref(),status:'CLOSED',rca:{rootCause:'Stale forecast',corrective:'Update forecast',preventive:'',whys:[]}} as const;
 assert.throws(()=>run('lead',{...close,rca:{...close.rca,whys:[]}}),/VALIDATION/);
 run('lead',{...close,rca:{...close.rca,whys:[]},reason:'Reporter on leave'});
 assert.equal(view('alice').issues[0].status,'CLOSED');
});

test('transfer requires receiving PM, keeps reporter and elapsed SLA, drops prior team, masks hidden task links',()=>{
 const {run,view,ref}=setup();
 const {id}=run('alice',{...create,taskIds:['task1']});
 run('lead',{type:'issue.transfer',...ref(),teamId:b,reason:'Needs assistance'});
 assert.equal(view('other').transfers[0].id,id);
 assert.equal(view('other').issues.length,0);
 assert.equal(view('lead').issues[0].teamId,a);
 assert.throws(()=>run('bob',{type:'issue.accept',...ref(),accept:true}),/NOT_FOUND/);
 run('other',{type:'issue.accept',...ref(),accept:false});
 assert.equal(view('other').transfers.length,0);
 run('lead',{type:'issue.transfer',...ref(),teamId:b,reason:'Routed to new owner'});
 run('other',{type:'issue.accept',...ref(),accept:true},'2026-09-14T02:00:00Z');
 assert.equal(view('other','2026-09-14T03:00:00Z').issues[0].sla.ackElapsed,120);
 assert.equal(view('alice').issues[0].teamId,b);
 assert.equal(view('lead').issues.length,0);
 assert.equal(view('peer').issues.length,0);
 assert.equal(view('bob').issues.length,1);
 assert.equal(view('other').issues[0].relations.taskIds.length,0);
 run('other',{type:'issue.relate',...ref(),taskIds:[]});
 assert.deepEqual(view('alice').issues[0].relations.taskIds,['task1']);
 assert.throws(()=>run('other',{type:'issue.relate',...ref(),taskIds:['task1']}),/VALIDATION/);
});

test('revision history, watcher and mentions remain scoped, redaction destroys public originals',()=>{
 const {run,view,ref}=setup();
 run('alice',create);
 run('peer',{type:'issue.watch',...ref(),watching:true});
 const {id}=run('alice',{type:'issue.comment',...ref(),text:'sensitive revision',mentions:['peer'],links:['https://example.test/private']});
 assert.ok(view('peer').notifications.some(n=>n.action==='MENTION'));
 assert.throws(()=>run('lead',{type:'issue.revise',...ref(),commentId:id,text:'not the author'}),/FORBIDDEN/);
 run('alice',{type:'issue.revise',...ref(),commentId:id,text:'sensitive comment'});
 run('lead',{type:'issue.comment',...ref(),text:'Reply',replyTo:id});
 assert.equal(view('peer').issues[0].comments[0].revisions[0].text,'sensitive revision');
 run('pm',{type:'issue.redact',...ref(),commentId:id,reason:'Cleanup'});
 assert.doesNotMatch(JSON.stringify(view('pm')),/sensitive|example\.test/);
 run('peer',{type:'issue.watch',...ref(),watching:false});
 assert.throws(()=>run('peer',{type:'issue.link',...ref(),url:'https://example.test/item'}),/FORBIDDEN/);
 run('alice',{type:'issue.link',...ref(),url:'https://example.test/item'});
 const file=view('pm').issues[0].attachments[0];
 run('pm',{type:'issue.redact',...ref(),attachmentId:file.id,reason:'Provider request'});
 run('pm',{type:'issue.redact',...ref(),reason:'Masked'});
 assert.doesNotMatch(JSON.stringify(view('alice')),/Order problem|Unexpected delay|example\.test/);
 assert.equal(view('alice').issues[0].permissions.edit,false);
});

test('feature decision stops SLA, stages cannot be skipped or manually released',()=>{
 const {run,view,ref,state}=setup();
 const {id}=run('alice',{...create,issueType:'FEATURE_REQUEST'});
 assert.equal(view('alice').issues[0].assigneeId,'');
 assert.equal(view('pm').issues[0].assigneeId,'pm');
 const fields={type:'issue.feature',value:'Saves time',impact:'Team',effort:'Medium',targetVersion:'2.10.0',priority:'NORMAL'} as const;
 assert.throws(()=>run('lead',{...fields,...ref(),stage:'APPROVED'}),/FORBIDDEN/);
 assert.throws(()=>validateIssueCommand({...fields,...ref(),stage:'RELEASED'}),/VALIDATION/);
 run('lead',{...fields,...ref(),stage:'UNDER_REVIEW'},'2026-09-14T02:00:00Z');
 run('lead',{type:'issue.transfer',...ref(),teamId:b,reason:'Another team can help'},'2026-09-14T02:01:00Z');
 assert.throws(()=>run('lead',{...fields,...ref(),stage:'DEFERRED'}),/VALIDATION/);
 run('lead',{...fields,...ref(),stage:'DEFERRED',reason:'More research'},'2026-09-14T03:00:00Z');
 assert.equal(view('other').transfers[0]?.id,id);
 assert.equal(view('lead','2026-09-16T06:00:00Z').issues[0].sla.resolutionElapsed,120);
 run('lead',{...fields,...ref(),stage:'UNDER_REVIEW'},'2026-09-16T06:00:00Z');
 run('lead',{...fields,...ref(),stage:'APPROVED'},'2026-09-16T07:00:00Z');
 assert.equal(view('lead','2026-09-17T06:00:00Z').issues[0].sla.resolutionElapsed,180);
 const event={version:'2.10.0',issueIds:[id],at:'2026-09-18T01:00:00Z',build:'verified',rollback:false};
 assert.deepEqual(reconcileIssueRelease(state,event),[]);
 for(const stage of ['BACKLOG','IN_DEVELOPMENT','TESTING'] as const)run('lead',{...fields,...ref(),stage},'2026-09-17T06:00:00Z');
 assert.equal(view('other').transfers[0]?.id,id);
 assert.deepEqual(reconcileIssueRelease(state,event),[id]);
 assert.equal(view('other').transfers.length,0);
 assert.equal(view('alice').issues[0].feature?.stage,'RELEASED');
 assert.equal(view('alice').issues[0].status,'RESOLVED');
 assert.deepEqual(reconcileIssueRelease(state,{...event,at:'2026-09-18T02:00:00Z',rollback:true}),[id]);
 const reopened=view('lead','2026-09-18T02:00:00Z').issues[0];
 assert.equal(reopened.status,'REOPENED');
 assert.equal(reopened.feature?.stage,'IN_DEVELOPMENT');
 assert.equal(reopened.fixedVersion,event.version);
 assert.ok(reopened.permissions.featureStages.includes('TESTING'));
 run('lead',{...fields,...ref(),stage:'TESTING',targetVersion:'2.10.1'},'2026-09-18T03:00:00Z');
 assert.deepEqual(reconcileIssueRelease(state,{...event,version:'2.10.1',build:'fix',at:'2026-09-18T04:00:00Z'}),[id]);
 assert.equal(view('alice').issues[0].fixedVersion,'2.10.1');
});

test('hidden member identities are removed from all visible issue records and preserved by scoped triage',()=>{
 const {run,view,state,actor}=setup();
 const report=run('pm',{...create,confidential:true});
 const assign={type:'issue.triage',priority:'HIGH',severity:'MODERATE',...report} as const;
 const assigned=run('pm',{...assign,assigneeId:'pm',participantIds:['bob']});
 const message=run('pm',{type:'issue.comment',...assigned,text:'Scoped update',mentions:['bob'],links:['https://example.test/notes']});
 const manager=view('lead');
 const masked=manager.issues[0];
 assert.equal(masked.reporterId,'');
 assert.equal(masked.assigneeId,'');
 assert.equal(masked.comments[0].authorId,'');
 assert.equal(masked.attachments[0].authorId,'');
 assert.deepEqual(masked.comments[0].mentions,[]);
 assert.deepEqual(masked.participantIds,[]);
 assert.doesNotMatch(JSON.stringify(manager),/"pm"|"bob"/);
 assert.equal(view('pm').issues[0].reporterId,'pm');
 assert.equal(view('bob').notifications[0].action,'MENTION');
 const edit={...assign,version:message.version,priority:'LOW' as const};
 assert.throws(()=>run('lead',{...edit,assigneeId:'pm'}),/VALIDATION/);
 assert.throws(()=>run('lead',{...edit,assigneeId:'',participantIds:['bob']}),/VALIDATION/);
 run('lead',{...edit,assigneeId:'',participantIds:[]});
 assert.equal(view('pm').issues[0].assigneeId,'pm');
 assert.deepEqual(view('pm').issues[0].participantIds,['bob']);
 assert.equal(issueView(state,actor('lead'),time).issues[0].permissions.manage,true);
});

test('an assigned reporter whose team membership is revoked keeps reporter access without assignee privileges',()=>{
 const {run,view,state,ref}=setup();
 run('alice',{...create,confidential:true,severity:'CRITICAL'});
 run('lead',{type:'issue.triage',...ref(),priority:'URGENT',severity:'CRITICAL',assigneeId:'alice'});
 run('lead',{type:'issue.comment',...ref(),text:'Private team note',internal:true});
 const later='2026-09-14T03:00:00Z';
 assert.equal(view('alice',later).issues[0].permissions.work,true);
 state.access!.teamMemberships.find(m=>m.memberId==='alice')!.active=false;
 const after=view('alice',later),row=after.issues[0];
 assert.equal(row.reporterId,'alice');
 assert.equal(row.assigneeId,'');
 assert.equal(row.permissions.work,false);
 assert.equal(row.permissions.internal,false);
 assert.equal(row.comments.length,0);
 assert.equal(row.awaitingMe,false);
 assert.equal(view('lead',later).issues[0].awaitingMe,true);
 assert.deepEqual(after.notifications,[]);
 assert.throws(()=>run('alice',{type:'issue.status',...ref(),status:'ACKNOWLEDGED'},later),/FORBIDDEN/);
});

test('KPI candidates are limited to authorized editors and a visible removal preserves only unscoped links',()=>{
 const {actor,state}=setup();
 const report=applyIssueCommand(state,actor('alice'),{...create,kpiIds:[3,5]},time,{kpiIds:[3,5]});
 assert.deepEqual(existingIssueKpiIds(state,actor('lead'),report.id),[3,5]);
 assert.deepEqual(existingIssueKpiIds(state,actor('peer'),report.id),[]);
 assert.deepEqual(existingIssueKpiIds(state,actor('bob'),report.id),[]);
 assert.deepEqual(existingIssueKpiIds(state,actor('lead'),'ISS-999999'),[]);
 applyIssueCommand(state,actor('lead'),{...report,type:'issue.relate',kpiIds:[]},time,{kpiIds:[3]});
 assert.deepEqual(existingIssueKpiIds(state,actor('lead'),report.id),[5]);
});

test('delayed verified events skip later decisions, including reports created after the delivery',()=>{
 const {run,view,state,ref}=setup();
 const {id}=run('alice',create);
 const event={at:'2026-09-14T02:00:00.000Z',build:'outbox',version:'2.9.1',rollback:false,issueIds:[id]};
 const before={...event,at:'2026-09-13T01:00:00.000Z'};
 assert.deepEqual(reconcileIssueRelease(state,before),[]);
 run('lead',{type:'issue.status',...ref(),status:'ACKNOWLEDGED'},'2026-09-14T03:00:00Z');
 const previous=structuredClone(state);
 assert.deepEqual(reconcileIssueRelease(state,event),[]);
 assert.deepEqual(state,previous);
 const timely={...event,at:'2026-09-14T04:00:00.000Z'};
 assert.deepEqual(reconcileIssueRelease(state,timely),[id]);
 run('alice',{type:'issue.status',...ref(),status:'CLOSED'},'2026-09-14T06:00:00Z');
 assert.deepEqual(reconcileIssueRelease(state,{...timely,rollback:true,at:'2026-09-14T05:00:00Z'}),[]);
 assert.equal(view('alice').issues[0].status,'CLOSED');
});

test('delayed delivery and rollback survive watches and discussion without losing activity or notification times',()=>{
 const {run,view,state,ref}=setup();
 const {id}=run('alice',{...create,issueType:'BUG'});
 const fixed={at:'2026-09-14T02:00:00Z',build:'outbox',version:'2.9.1',rollback:false,issueIds:[id]};
 const lost={...fixed,at:'2026-09-14T03:00:00Z',rollback:true};
 run('peer',{type:'issue.watch',...ref(),watching:true},'2026-09-14T02:10:00Z');
 const comment=run('alice',{type:'issue.comment',...ref(),text:'Waiting'},'2026-09-14T02:20:00Z');
 const edited='2026-09-14T02:30:00Z';
 run('alice',{type:'issue.revise',...ref(),commentId:comment.id,text:'Updated'},edited);
 assert.deepEqual(reconcileIssueRelease(state,fixed),[id]);
 const resolved=view('alice',edited).issues[0];
 assert.equal(resolved.status,'RESOLVED');
 assert.equal(resolved.resolvedAt,fixed.at);
 assert.equal(resolved.updatedAt,edited);
 assert.equal(resolved.sla.resolutionElapsed,60);
 assert.equal(resolved.comments[0].text,'Updated');
 assert.ok(view('peer',edited).notifications.some(n=>n.action==='RELEASE_FIXED'&&n.at===fixed.at));
 run('lead',{type:'issue.comment',...ref(),text:'Still investigating'},'2026-09-14T03:05:00Z');
 const latest='2026-09-14T03:10:00Z';
 run('peer',{type:'issue.watch',...ref(),watching:false},latest);
 assert.deepEqual(reconcileIssueRelease(state,lost),[id]);
 assert.deepEqual(reconcileIssueRelease(state,lost),[]);
 assert.deepEqual(reconcileIssueRelease(state,fixed),[]);
 const after=view('alice','2026-09-14T03:20:00Z');
 const reopened=after.issues[0];
 assert.equal(reopened.status,'REOPENED');
 assert.equal(reopened.rolledBack,true);
 assert.equal(reopened.updatedAt,latest);
 assert.equal(reopened.comments.length,2);
 assert.equal(reopened.sla.resolutionElapsed,80);
 const times=reopened.history.map(h=>Date.parse(h.at));
 assert.deepEqual(times,[...times].sort((a,b)=>a-b));
 assert.deepEqual(after.notifications.filter(n=>n.action==='ROLLED_BACK').map(n=>n.at),[lost.at]);
 assert.equal(view('peer',latest).issues[0].watching,false);
});

test('later collaboration cannot hide a newer transfer or triage decision from a delayed delivery',()=>{
 for(const decision of ['transfer','triage']){
  const {run,state,ref}=setup();
  const {id}=run('alice',create);
  const decided='2026-09-14T03:00:00Z';
  if(decision==='transfer')run('lead',{type:'issue.transfer',...ref(),teamId:b,reason:'Handoff'},decided);
  else run('lead',{type:'issue.triage',...ref(),priority:'HIGH',severity:'MAJOR',assigneeId:'peer'},decided);
  run('alice',{type:'issue.comment',...ref(),text:'Update'},'2026-09-14T03:15:00Z');
  const before=structuredClone(state);
  assert.deepEqual(reconcileIssueRelease(state,{at:'2026-09-14T02:00:00Z',build:'outbox',version:'2.9.1',rollback:false,issueIds:[id]}),[]);
  assert.deepEqual(state,before);
 }
});

test('unread SLA notices keep stable threshold timestamps and filter conflicts do not discard read state',()=>{
 const {run,view,ref}=setup();
 run('alice',{...create,severity:'CRITICAL'});
 const t75='2026-09-14T01:45:00.000Z';
 const t90='2026-09-14T01:54:00.000Z';
 const after='2026-09-14T02:01:00.000Z';
 const early=view('lead',t75).notifications.find(n=>n.action==='SLA_ACK_75')!;
 assert.equal(early.at,t75);
 const later=view('lead',after).notifications;
 assert.deepEqual(later.find(n=>n.action===early.action),early);
 assert.equal(later.find(n=>n.action==='SLA_ACK_90')?.at,t90);
 assert.equal(later.find(n=>n.action==='SLA_ACK_OVERDUE')?.at,'2026-09-14T02:00:00.000Z');
 const saved=view('lead').filtersVersion;
 run('lead',{type:'issue.read',notificationIds:[early.id]},after);
 run('lead',{type:'issue.filters',version:saved,filters:[]},after);
 assert.throws(()=>run('lead',{type:'issue.filters',version:saved,filters:[]},after),/CONFLICT/);
 assert.equal(view('lead',after).notifications.find(n=>n.id===early.id)?.read,true);
 assert.equal(view('lead').filtersVersion,1);
 run('lead',{type:'issue.status',...ref(),status:'ACKNOWLEDGED'},after);
 run('lead',{type:'issue.status',...ref(),status:'RESOLVED',resolution:'Done'},'2026-09-14T02:10:00Z');
 const day3=view('alice','2026-09-17T07:00:00Z').notifications.find(n=>n.action==='REMINDER_3')!;
 assert.equal(day3.at,'2026-09-17T01:00:00.000Z');
 const laterReminders=view('alice','2026-09-23T07:00:00Z').notifications;
 assert.deepEqual(laterReminders.find(n=>n.action===day3.action),day3);
 assert.equal(laterReminders.find(n=>n.action==='REMINDER_5')?.at,'2026-09-21T01:00:00.000Z');
});

test('service calendar exceptions, lunch and weekend boundaries use Bangkok time',()=>{
 const {run,view,state}=setup();
 state.current!.push({kind:'planning',entityId:'calendar',id:'planning:calendar',body:{id:'calendar',document:{kind:'calendar',version:1,
  effectiveFrom:'2026-09-14',exceptions:[{date:'2026-09-14',name:'Day off',working:false},{date:'2026-09-19',name:'Compensating Saturday',working:true}]}}});
 run('alice',create);
 const issue=view('lead','2026-09-15T05:45:00Z').issues[0];
 assert.equal(issue.sla.ackElapsed,240);
 assert.equal(issue.sla.ackDueAt,'2026-09-15T10:00:00.000Z');
 assert.equal(issue.sla.resolutionDueAt,'2026-09-19T10:00:00.000Z');
 assert.ok(view('lead','2026-09-15T09:55:00Z').notifications.some(n=>n.action==='SLA_ACK_90'));
 assert.ok(view('lead','2026-09-16T01:01:00Z').notifications.some(n=>n.action==='SLA_ACK_OVERDUE'));
});

test('duplicates cannot form cycles or reveal hidden masters and cannot block a release twice',()=>{
 const {run,view,ref,state}=setup();
 const {id}=run('alice',{...create,confidential:true});
 const bug=run('alice',{...create,issueType:'BUG',severity:'CRITICAL'});
 const link={type:'issue.relate',...bug,duplicateOf:id} as const;
 assert.throws(()=>run('pm',link),/VALIDATION/);
 run('lead',link);
 assert.equal(view('peer').issues[0].relations.duplicateOf,'');
 assert.equal(view('peer').issues[0].duplicate,true);
 run('pm',{type:'issue.relate',...ref('pm'),taskIds:[],duplicateOf:''});
 assert.equal(view('peer').issues[0].duplicate,true);
 assert.deepEqual(view('peer').teams.map(t=>t.id),[a]);
 assert.throws(()=>run('lead',{type:'issue.relate',...ref(),duplicateOf:bug.id}),/VALIDATION/);
 assert.deepEqual(criticalReleaseBlockers(state,'2.9.0',[]),[]);
 run('alice',{type:'issue.status',...ref(),status:'CANCELLED',reason:'Withdrawn'});
 assert.equal(view('alice').issues[0].status,'CANCELLED');
});

test('strict schemas reject unsupported identities, release metadata, file URLs and oversized fields',()=>{
 for(const command of [{...create,actorId:'boss'},{...create,links:['javascript:alert(1)']},
  {...create,links:['https://a:b@example.test/']},{...create,description:'x'.repeat(4001)},
  {...create,links:Array(6).fill('https://example.test')},{...create,issueType:'FAKE'},
  {...create,title:''},{...create,confidential:'false'},{...create,taskIds:[1]},
  {type:'issue.triage',id:'id',version:1,priority:'HIGH',severity:'MINOR',assigneeId:'',limits:{ackMinutes:10,resolutionMinutes:1}}]){
  assert.throws(()=>validateIssueCommand(command),/VALIDATION/);
 }
});
