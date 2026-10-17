import {workplacePose,type WorkplaceWorker} from '../../domain/work-map.ts';

export type JointPoint=[number,number,number];
export interface LimbPose {start:JointPoint;joint:JointPoint;end:JointPoint;}
export const WORKER_SCALE=1.24;
export const WORKER_CONTACT={seat:.54,floor:.043,keyboard:.9665,sole:.045,hip:.76};
const clamp=(n:number,min=0,max=1)=>Math.min(max,Math.max(min,n));
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const smooth=(a:number,b:number,t:number)=>{const u=clamp((t-a)/(b-a));return u*u*(3-2*u);};
const length=(p:JointPoint)=>Math.hypot(...p);
const subtract=(a:JointPoint,b:JointPoint):JointPoint=>a.map((v,i)=>v-b[i]) as JointPoint;

/** Renderer-only two-bone joint solver. A pole fixes the natural bend direction. */
export function solveLimb(start:JointPoint,target:JointPoint,upper:number,lower:number,pole:JointPoint):LimbPose{
 const delta=subtract(target,start),distance=length(delta),d=clamp(distance,Math.abs(upper-lower)+1e-6,upper+lower-1e-6);
 const axis:JointPoint=distance>1e-8?delta.map(v=>v/distance) as JointPoint:[0,-1,0];
 let projection=pole.reduce((sum,v,i)=>sum+v*axis[i],0);
 let normal:JointPoint=pole.map((v,i)=>v-axis[i]*projection) as JointPoint;
 if(length(normal)<1e-8){
  const fallback:JointPoint=Math.abs(axis[0])<.8?[1,0,0]:[0,0,1];
  projection=fallback.reduce((sum,v,i)=>sum+v*axis[i],0);
  normal=fallback.map((v,i)=>v-axis[i]*projection) as JointPoint;
 }
 const size=length(normal),along=(upper*upper-lower*lower+d*d)/(2*d),height=Math.sqrt(Math.max(0,upper*upper-along*along));
 return {start:[...start],joint:start.map((v,i)=>v+axis[i]*along+normal[i]/size*height) as JointPoint,end:start.map((v,i)=>v+axis[i]*d) as JointPoint};
}

/** Uses the existing status/path presentation contract; never reads identity or presence. */
export function humanWorkerPose(status:WorkplaceWorker['status'],seconds:number,seed:number,aisleDirection:1|-1=1){
 const phase=((seconds+seed*2.7)%16+16)%16,active=status==='IN_PROGRESS';
 const stand=active?smooth(6.25,7,phase)*(1-smooth(12,12.75,phase)):0;
 const walking=active&&phase>=7&&phase<12,u=clamp((phase-7)/5);
 // Ease speed at both ends while retaining the domain's exact L-shaped aisle bounds.
 const travelTime=u-Math.sin(u*Math.PI*2)/(Math.PI*2);
 const path=workplacePose(status,7+5*travelTime-seed*2.7,seed);
 const x=walking?path.x:0,z=walking?path.z:0;
 const transition=smooth(7,7.28,phase)*(1-smooth(11.72,12,phase));
 let yaw=Math.PI;
 if(walking){
  // Smooth the two right-angle corners and the turn at the end of the aisle.
  const outward=travelTime<.5,progress=outward?travelTime:1-travelTime;
  const bend=smooth(1/6-.035,1/6+.035,progress);
  const outbound=mix(Math.PI/2,Math.PI,bend);
  const inbound=mix(-Math.PI/2,0,bend);
  const turn=smooth(.34,.66,travelTime);
  yaw=mix(outbound,inbound+Math.PI*2,turn);
  yaw=mix(travelTime<.5?Math.PI:Math.PI*3,yaw,transition);
 }
 const travelled=u<.5?x-z:3.9-(x-z);
 const gait=([-1,1] as const).map(side=>{
  const cycle=((travelled/.70+(side<0?0:.5))%1+1)%1,stance=cycle<.6;
  const swing=clamp((cycle-.6)/.4),stride=.70/WORKER_SCALE;
  const footZ=stance?stride*(.3-cycle):mix(-stride*.3,stride*.3,smooth(0,1,swing));
  return {side,stance,swing,lift:stance?0:Math.sin(Math.PI*swing)*.09*transition,z:mix(.33,.075,stand)+footZ*transition};
 });
 // Keep the supporting leg nearly extended; hips settle slightly as the stride opens.
 const supportHeight=Math.min(...gait.map(foot=>Math.sqrt(.714**2-foot.z**2)+foot.lift));
 const standingY=WORKER_CONTACT.floor+(supportHeight-(.76-WORKER_CONTACT.sole))*WORKER_SCALE;
 const rootY=mix(WORKER_CONTACT.seat-WORKER_CONTACT.hip*WORKER_SCALE,standingY,stand);
 const breath=Math.sin(seconds*1.65+seed)*.0025;
 const lean=mix(.10+breath,.025,stand);
 const shoulder=(side:number):JointPoint=>[side*.205,.80+.435*Math.cos(lean),.435*Math.sin(lean)];
 const typing=(status==='IN_PROGRESS'||status==='IN_REVIEW')&&stand<.05;
 const arms=([-1,1] as const).map(side=>{
  const tap=typing&&status!=='IN_REVIEW'?Math.sin(seconds*6.6+seed+side*1.7)*.003:0;
  const wrist:JointPoint=[side*.12,(.992-rootY)/WORKER_SCALE+tap,.475];
  let handPitch=0;
  if(status==='BLOCKED'&&side===-1){wrist[0]=-.29;wrist[1]=1.47;wrist[2]=.12;handPitch=-Math.PI/2+.16;}
  if(status==='IN_REVIEW'){wrist[0]=side*.135;wrist[1]=1.075;wrist[2]=.35;handPitch=-.45;}
  const swing=Math.sin((x-z)*7+side*Math.PI)*.15*transition;
  const standingWrist:JointPoint=[side*.245,.735,.055+side*swing];
  const target=wrist.map((v,i)=>mix(v,standingWrist[i],stand)) as JointPoint;
  const fingers=Array.from({length:4},(_,finger)=>typing&&status!=='IN_REVIEW'?Math.max(0,Math.sin(seconds*(7.5+finger*.35)+seed+side*2.1+finger*1.8))*.16:.045);
  return {side,...solveLimb(shoulder(side),target,.27,.265,[side*.4,-1,-.05]),handPitch:mix(handPitch,Math.PI/2,stand),fingers};
 });
 const legs=gait.map(foot=>{
  const ankle:JointPoint=[foot.side*.112,(WORKER_CONTACT.floor-rootY)/WORKER_SCALE+WORKER_CONTACT.sole+foot.lift,foot.z];
  return {side:foot.side,...solveLimb([foot.side*.105,.76,0],ankle,.36,.36,[0,0,1]),pitch:foot.stance?0:Math.sin(Math.PI*2*foot.swing)*.13*transition,stance:foot.stance};
 });
 const blinkPhase=((seconds+seed*.73)%4.7+4.7)%4.7;
 const blink=1-.94*Math.max(0,1-Math.abs(blinkPhase-4.45)/.095);
 return {root:[x*aisleDirection,rootY,.65+z+.16*stand] as JointPoint,yaw:yaw*aisleDirection,stand,lean,walking,arms,legs,blink,
  headPitch:status==='IN_REVIEW'?.17:.075+Math.sin(seconds*.9+seed)*.018,
  headYaw:Math.sin(seconds*.55+seed)*(status==='BLOCKED'?.12:.035),typing};
}
