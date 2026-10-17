import type {State} from '../../src/domain/model.ts';
import {materializeCurrent} from '../../src/domain/current-state.ts';
import {fixture,member,task,NOW} from '../fixtures.ts';
const week='2026-09-14',A='MASTER_ORDER_ALLOCATION',B='DEMAND_SUPPLY';

export function projectReviewFixture():State{
 const state=materializeCurrent(fixture());state.members.push(member('charlie'),{...member('frank'),name:'FTE requester only'});
 state.projects=['cross','empty','archived','hidden','unrelated'].map(id=>({id,title:id==='hidden'?'HIDDEN PROJECT':id,description:'PRIVATE project narrative',ownerId:id==='cross'?'bob':'pm',startDate:'',dueDate:'',archived:id==='archived',version:1,createdAt:NOW,updatedAt:NOW}));
 state.current!.push({id:'workstream:WS_B',kind:'workstream',entityId:'WS_B',body:{id:'WS_B',teamId:B,name:'B',description:'PRIVATE workstream description',active:true,version:1}});
 state.tasks=[
  task('blocked','alice',{title:'Blocked task',description:'PRIVATE task description',projectId:'cross',workType:'PROJECT',status:'BLOCKED'}),
  task('review','alice',{title:'Review task',projectId:'cross',workType:'PROJECT',status:'IN_REVIEW'}),
  task('returned','alice',{title:'Returned task',projectId:'cross',workType:'PROJECT',status:'IN_PROGRESS',dueDate:'2026-10-20'}),
  task('done','alice',{projectId:'cross',workType:'PROJECT',status:'DONE'}),
  task('cancelled','alice',{projectId:'cross',workType:'PROJECT',status:'CANCELLED'}),
  task('undated','alice',{projectId:'cross',workType:'PROJECT',dueDate:''}),
  task('hidden-task','bob',{title:'HIDDEN TASK',description:'PRIVATE hidden task',projectId:'cross',workstream:'WS_B',workType:'PROJECT',status:'BLOCKED'}),
  task('archived-task','alice',{projectId:'archived',status:'BLOCKED'})
 ];
 const due={id:'due1',fromDueDate:'2026-09-13',toDueDate:'2026-10-20',reasonCategory:'SCOPE_CHANGE',reasonDetail:'PRIVATE due change reason',status:'REQUESTED',requestedBy:'alice',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'PRIVATE decision note',version:1};
 const delivery={id:'delivery1',sequence:1,plannedStartDate:'2026-09-01',dueDate:'2026-09-13',workStartedDate:'2026-09-01',workFinishedDate:'2026-09-10',workStartedSource:'STATUS_TRANSITION',submittedAt:NOW,submittedBy:'alice',reviewRequired:true,status:'RETURNED',returnedAt:NOW,closedAt:'',closedBy:''};
 for(const [id,dueChanges,deliveries] of [['blocked',[due],[]],['returned',[],[delivery]]] as const)state.current!.push({id:'schedule:'+id,kind:'schedule',entityId:id,body:{id,document:{kind:'task_schedule',taskId:id,version:1,firstInProgressDate:'2026-09-01',dueChanges,deliveries}}});
 for(const [id,kind,ownerId,status] of [['decision','DECISION','bob','OPEN'],['risk','RISK','alice','MONITORING']] as const)state.current!.push({id:'governance:'+id,kind:'governance',entityId:id,body:{id,kind,projectId:'cross',title:id,ownerId,description:'PRIVATE governance narrative',mitigation:'PRIVATE mitigation',likelihood:2,impact:3,dueDate:'',status,version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW,outcome:'PROPOSED',rationale:'PRIVATE rationale',decidedBy:'',decidedAt:''}});
 const plan={kind:'plan',id:'plan1',title:'Submitted project plan',version:1,status:'SUBMITTED',startDate:'2026-09-01',dueDate:'2026-10-20',ownerId:'alice',roleMembers:{},tasks:[],allocations:[],templateId:'',templateRevision:0,calendarVersion:0,projectId:'cross',projectTaskSnapshot:[],teamId:A,workstream:'MASTER_DATA',createdBy:'pm',createdAt:NOW,updatedAt:NOW,decisionNote:'PRIVATE plan decision'};
 state.current!.push({id:'planning:plan1',kind:'planning',entityId:'plan1',body:{id:'plan1',document:plan}});
 state.fte.planAllocations=[['allocation1','alice','blocked',week,8],['hidden-allocation','bob','hidden-task',week,20],['old-allocation','alice','blocked','2026-09-07',10]].map(([id,memberId,taskId,weekStart,plannedHours])=>({id,memberId,taskId,weekStart,plannedHours,workType:'PROJECT',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW})) as State['fte']['planAllocations'];
 state.fte.actualEntries=[['actual1','alice','blocked','2026-09-15',2],['hidden-actual','bob','hidden-task','2026-09-15',9],['old-actual','alice','blocked','2026-09-08',7]].map(([id,memberId,taskId,workDate,actualHours])=>({id,memberId,taskId,workDate,actualHours,workType:'PROJECT',entryMode:'DURATION',startTime:'',endTime:'',elapsedHours:null,note:'PRIVATE actual note',version:1,createdBy:memberId,createdAt:NOW,updatedAt:NOW})) as State['fte']['actualEntries'];
 state.fte.planRequests=[{id:'request1',allocationId:'allocation1',memberId:'alice',taskId:'blocked',weekStart:week,currentHours:8,requestedHours:10,reason:'PRIVATE plan reason',status:'REQUESTED',requestedBy:'frank',requestedAt:NOW,decidedBy:'',decidedAt:'',decisionNote:'PRIVATE request decision',version:1}];
 state.fte.ownerReviews=[{id:'owner-review',memberId:'alice',weekStart:week,taskId:'blocked',ownerId:'alice',status:'PENDING',reviewedSubmissionVersion:1,reviewedActualHash:'0'.repeat(64),comment:'PRIVATE review comment',decidedAt:'',version:1}];
 state.access={workspaceRoles:[{id:'wr-pm',memberId:'pm',role:'WORKSPACE_ADMIN',version:1,createdAt:NOW,updatedAt:NOW}],teamMemberships:[['alice',A,'TEAM_MEMBER'],['bob',B,'TEAM_MEMBER'],['charlie',A,'TEAM_PM'],['frank',A,'TEAM_MEMBER']].map(([memberId,teamId,role])=>({id:'tm-'+memberId,memberId,teamId,role,active:true,version:1,createdAt:NOW,updatedAt:NOW,source:'MANUAL'})) as NonNullable<State['access']>['teamMemberships'],projectTeams:[['cross',A],['cross',B],['empty',A],['archived',A],['hidden',B],['unrelated',A]].map(([projectId,teamId])=>({id:'pt-'+projectId+'-'+teamId,projectId,teamId,version:1,createdAt:NOW})),cutover:{mode:'ENFORCED',version:1,updatedAt:NOW,updatedBy:'pm'}};
 state.outcomeLinks=[{id:'link1',kpiId:1,targetKind:'project',targetId:'cross',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW},{id:'link2',kpiId:2,targetKind:'task',targetId:'hidden-task',version:1,createdBy:'pm',createdAt:NOW,updatedAt:NOW}];
 return state;
}
