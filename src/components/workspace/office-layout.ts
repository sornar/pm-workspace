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
export function nextLevel(level:Level, frameMs:number):Level {
 if(frameMs<=1000/30)return level;
 return level==='Ultra'?'High':level==='High'?'Medium':'Low';
}
export function locationOf(room:Room){
 const index=rooms.indexOf(room);
 return {x:(index%3-1)*6.8,side:index<3?1:-1};
}
export const roomTitles:Record<Room,[string,string]>={
 Projects:['Project office','บริหารโปรเจกต์'],Team:['Team studio','พื้นที่ทีม'],Executive:['Executive','ผู้บริหาร'],
 Review:['Weekly review','ทบทวนรายสัปดาห์'],KPI:['KPI performance','ผล KPI'],Operations:['BAU operations','งานประจำ'],
};
export function roomAt(x:number,z:number):Room{
 return rooms[(z>0?3:0)+(x< -3.4?0:x>3.4?2:1)];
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
