import {DEFAULT_TEAMS,type State,type Task,type Status,type Workstream,type Priority,type WorkType} from './model.ts';import {bangkokDate,addDays} from './selectors.ts';
import {emptyFteState} from './fte-model.ts';
/** Fictional development fixtures. Never seed these into a real spreadsheet. */
export function demoSeed(now=new Date()):State{
 const at=now.toISOString(),today=bangkokDate(now);
 const members=[
  {id:'demo_pm',name:'Pakkad · Demo PM',email:'pm@example.invalid',googleSub:'demo:pm',role:'PM' as const,active:true,version:1,createdAt:at,defaultWeeklyCapacityHours:40},
  {id:'demo_mali',name:'Mali · Demo',email:'mali@example.invalid',googleSub:'demo:mali',role:'MEMBER' as const,active:true,version:1,createdAt:at,defaultWeeklyCapacityHours:40},
  {id:'demo_narin',name:'Narin · Demo',email:'narin@example.invalid',googleSub:'demo:narin',role:'MEMBER' as const,active:true,version:1,createdAt:at,defaultWeeklyCapacityHours:40}
 ];
 const projects=[
  {id:'prj_q4',title:'เตรียมความพร้อมสินค้า Q4',description:'ข้อมูลสาธิต: ติดตามความพร้อมของข้อมูลสินค้า การสั่งซื้อ และการจัดสรร',ownerId:'demo_pm',startDate:addDays(today,-7),dueDate:addDays(today,14),archived:false,version:1,createdAt:at,updatedAt:at},
  {id:'prj_allocation',title:'ปรับปรุงรอบการจัดสรร',description:'ข้อมูลสาธิต: ทบทวนขั้นตอนและการส่งต่องานระหว่างทีม',ownerId:'demo_pm',startDate:addDays(today,-3),dueDate:addDays(today,21),archived:false,version:1,createdAt:at,updatedAt:at}
 ];
 const make=(n:number,title:string,workstream:Workstream,ownerId:string,status:Status,offset:number,projectId='',requiresReview=false,priority:Priority='NORMAL',estimatedHours=8,workType?:WorkType):Task=>({id:`demo_task_${String(n).padStart(2,'0')}`,title,description:'ข้อมูลสาธิตสำหรับทดลองติดตามงาน ไม่ใช่รายการธุรกรรมจริงของบริษัท',workstream,ownerId,status,plannedStartDate:'',dueDate:addDays(today,offset),projectId,requiresReview,priority,workType:workType??(projectId?'PROJECT':'BAU'),estimatedHours,version:1,createdBy:'demo_pm',createdAt:at,updatedAt:at});
 const tasks=[
  make(1,'ตรวจสอบข้อมูลสินค้าใหม่ 24 รายการ','MASTER_DATA','demo_mali','IN_PROGRESS',2,'prj_q4',true,'HIGH',24),
  make(2,'ยืนยันรอบสั่งซื้อประจำสัปดาห์','ORDERING','demo_narin','IN_REVIEW',0,'prj_q4',true,'HIGH',12),
  make(3,'ติดตามเงื่อนไขการจัดสรรจากทีมขาย','ALLOCATION','demo_pm','BLOCKED',-1,'prj_allocation',false,'URGENT',16),
  make(4,'ทบทวนรายการข้อมูลซ้ำ','MASTER_DATA','demo_mali','NOT_STARTED',4,'prj_q4',false,'NORMAL',10),
  make(5,'ติดตามเอกสารยืนยันคำสั่งซื้อ','ORDERING','demo_narin','IN_PROGRESS',-2,'',false,'HIGH',6),
  make(6,'สรุปผลการจัดสรรรอบเดือน','ALLOCATION','demo_pm','IN_PROGRESS',5,'prj_allocation',false,'NORMAL',14),
  make(7,'ตรวจสอบหน่วยนับและรหัสอ้างอิง','MASTER_DATA','demo_mali','DONE',-2,'prj_q4',false,'NORMAL',8),
  make(8,'ประสานรายการสั่งซื้อที่ต้องแก้ไข','ORDERING','demo_pm','NOT_STARTED',3,'',false,'NORMAL',5),
  make(9,'เตรียมรายการข้อยกเว้นการจัดสรร','ALLOCATION','demo_narin','NOT_STARTED',7,'prj_allocation',true,'NORMAL',12),
  make(10,'อัปเดตบันทึกการตรวจสอบข้อมูล','MASTER_DATA','demo_mali','DONE',-1,'prj_q4',false,'NORMAL',4),
  make(11,'ยืนยันผู้รับผิดชอบขั้นตอนส่งต่อ','ORDERING','demo_narin','DONE',-3,'prj_q4',false,'NORMAL',5),
  make(12,'รวบรวมประเด็นประชุมทีมครั้งถัดไป','ALLOCATION','demo_pm','NOT_STARTED',1,'',false,'NORMAL',2,'ADHOC')
 ];
 const teamIds=DEFAULT_TEAMS.filter(team=>team.active).map(team=>team.id);
 const access={
  workspaceRoles:[{id:'demo_wr_pm',memberId:'demo_pm',role:'WORKSPACE_ADMIN' as const,version:1,createdAt:at,updatedAt:at}],
  teamMemberships:members.flatMap(member=>teamIds.map(teamId=>({id:`demo_tm_${member.id}_${teamId}`,memberId:member.id,teamId,role:'TEAM_MEMBER' as const,active:true,version:1,createdAt:at,updatedAt:at,source:'MANUAL' as const}))),
  projectTeams:projects.flatMap(project=>teamIds.map(teamId=>({id:`demo_pt_${project.id}_${teamId}`,projectId:project.id,teamId,version:1,createdAt:at}))),
  cutover:{mode:'COMPATIBILITY' as const,version:1,updatedAt:at,updatedBy:'demo_pm'}
 };
 return {members,projects,tasks,links:[{id:'demo_link_1',sourceId:'demo_task_01',targetId:'demo_task_02',active:true,createdAt:at},{id:'demo_link_2',sourceId:'demo_task_02',targetId:'demo_task_03',active:true,createdAt:at}],updates:[{id:'demo_update_1',taskId:'demo_task_03',authorId:'demo_pm',kind:'BLOCKER',message:'ข้อมูลสาธิต: รอทีมขายยืนยันเงื่อนไขล่าสุด นัดติดตามในการประชุมครั้งถัดไป',createdAt:at},{id:'demo_update_2',taskId:'demo_task_02',authorId:'demo_narin',kind:'PROGRESS',message:'ข้อมูลสาธิต: เตรียมรายการครบแล้ว ส่งให้ PM ตรวจสอบก่อนปิดงาน',createdAt:at}],activity:[],fte:emptyFteState(),access};
}
