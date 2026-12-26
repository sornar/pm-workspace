export const rooms = ['Projects','Team','Executive','Review','KPI','Operations'] as const;
export type Room = typeof rooms[number];
export type Quality = 'Auto'|'Ultra'|'High'|'Medium'|'Low';
export const profiles = {
 Ultra: {dpr:2,shadow:2048,samples:4},
 High: {dpr:1.5,shadow:1024,samples:4},
 Medium: {dpr:1,shadow:0,samples:4},
 Low: {dpr:.87,shadow:0,samples:0},
} as const;
export type Level=keyof typeof profiles;
// Surface, housing and ray hits share the same pose in each bay's local frame.
export const consolePose={
 Review:{width:2.18,height:.48,y:1.013,z:-3.885,tilt:-.76},
 KPI:{width:2.18,height:.48,y:1.295,z:-3.96,tilt:-.68},
} as const;
export function consoleSegment(u:number){
 if(!Number.isFinite(u)||u<0||u>1)return null;
 return Math.min(2,Math.floor(u*3));
}
export function nextLevel(level:Level, frameMs:number):Level {
 if(frameMs<=1000/30)return level;
 return level==='Ultra'?'High':level==='High'?'Medium':'Low';
}
// Demand rendering stops between rooms. Keep active samples across trips,
// ignoring the interval into the first frame and warming up once per level.
export function officeFrameBudget(level:Level){
 let moving=false,warmup=6,frames=0,seconds=0;
 return (active:boolean,delta:number):Level|null=>{
  const continuing=moving;
  moving=active;
  if(!continuing||!active||delta<=0||delta>.35||!Number.isFinite(delta))return null;
  if(warmup>0){warmup--;return null}
  seconds+=delta;
  if(++frames<16)return null;
  const next=nextLevel(level,1000*seconds/frames);
  frames=0;seconds=0;
  return next===level?null:next;
 };
}
export function locationOf(room:Room){
 const index=rooms.indexOf(room);
 return {x:(index%3-1)*6.8,side:index<3?1:-1};
}
// The face, light surround and oak lining share one mounting height.
export function signHeight(room:Room){
 return room==='Operations'?2.29:2.06;
}
// Keep the horizontal field of view wide enough for the whole sign, even
// after OrbitControls limits the radius. Walk starts closer to the wall.
export function officeZoom(width:number,height:number,walk:boolean){
 if(width<=0||height<=0)return 1;
 return Math.min(1,(walk?1.14:1.2)*width/height);
}
// Keep the seven presets clear of the moving Team worker and Operations
// shelving. Manual orbit and walking have their own controls and limits.
export function overviewEye(room:Room,aspect:number,turn:number):[number,number,number]{
 const angle=room==='Team'?.45+turn*.012
  :room==='Operations'?.25+turn*.026
  :(aspect>1?.068:.16)+turn*.032;
 const distance=Math.min(5.08,4.67*Math.max(1,1.24*aspect));
 const height=room==='Team'?2.78:room==='Review'?2.5:room==='KPI'?2.43:room==='Operations'?2.32:1.81;
 return [distance*Math.sin(angle),height,distance*Math.cos(angle)-4.51];
}
export const roomTitles:Record<Room,[string,string]>={
 Projects:['Project office','บริหารโปรเจกต์'],Team:['Team studio','พื้นที่ทีม'],Executive:['Executive','ผู้บริหาร'],
 Review:['Weekly review','ทบทวนรายสัปดาห์'],KPI:['KPI performance','ผล KPI'],Operations:['BAU operations','งานประจำ'],
};
export function roomAt(x:number,z:number):Room{
 return rooms[(z>0?3:0)+(x< -3.4?0:x>3.4?2:1)];
}
interface PointXZ {x:number;z:number}
function ease(value:number){
 const t=Math.min(1,Math.max(0,value));
 return t*t*(3-2*t);
}
// Clear the side partitions before travelling laterally. Reuse the camera
// position as the output during a transition, leaving eye height independent.
export function galleryPosition(from:PointXZ,to:PointXZ,t:number,out:PointXZ={x:0,z:0}){
 const cross=roomAt(from.x,0)!==roomAt(to.x,0);
 const u=cross?ease((t-.2)/.6):ease(t);
 out.x=from.x*(1-u)+to.x*u;
 out.z=cross?from.z*(1-ease(t/.2))+to.z*ease((t-.8)/.2):from.z*(1-u)+to.z*u;
 return out;
}
// A 2.4 m gallery with a clear approach inside each glass bay.
export function canWalk(x:number,z:number){
 if(!Number.isFinite(x+z)||Math.abs(x)>9.7||Math.abs(z)>2.4)return false;
 return Math.abs(z)<=1.14||Math.abs(x-locationOf(roomAt(x,z)).x)<2.36;
}
export function step(x:number,z:number,dx:number,dz:number){
 const nextX=canWalk(x+dx,z)?x+dx:x;
 return {x:nextX,z:canWalk(nextX,z+dz)?z+dz:z};
}
