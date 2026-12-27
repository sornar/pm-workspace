import {DataTexture,LinearFilter,PlaneGeometry,RedFormat,UnsignedByteType} from 'three';
import {locationOf,type Room} from './office-layout.ts';

// Each rear window sees its own section of the skyline atlas. The reverse
// bank looks the other way along the glass. No per-room texture copies.
export function rearWindow(room:Room){
 const geometry=new PlaneGeometry(7.39,3.68);
 const uv=geometry.getAttribute('uv');
 const {side,x}=locationOf(room);
 const left=(x*side/6.8+1)*.16+(side===1?0:.08);
 for(let i=0;i<uv.count;i++)uv.setX(i,left+.6*uv.getX(i));
 return geometry;
}

export interface Surface {
 x:number;
 z:number;
 width:number;
 depth:number;
 height:number;
 thickness:number;
}

const counter={x:0,z:-3.97,width:3.2,depth:.88,height:1.01,thickness:.063};
// Furniture and its contact maps use a single local coordinate system in metres.
export const desks:Record<Room,Surface>={
 Team:{x:0,z:-3.64,width:3.64,depth:.89,height:.895,thickness:.063},
 Executive:{x:0,z:-3.96,width:2.46,depth:1.18,height:.75,thickness:.063},
 Review:{x:0,z:-3.96,width:3.82,depth:1.43,height:.746,thickness:.078},
 Projects:counter,KPI:counter,Operations:{...counter,x:1.22,width:2.6}
};
export const floor={x:0,z:-3.4,width:6.805,depth:6.81};
// Foliage and its floor contact use the same anchors. Keep each canopy
// out of the sight lines to the wall and out of its neighbour's glass.
type Planter=[x:number,z:number,height:number];
export const planters:Record<Room,[Planter,Planter]>={
 Team:[[-2.56,-5.71,1.89],[2.52,-5.22,1.34]],
 Executive:[[-2.61,-5.56,1.35],[2.56,-5.76,1.97]],
 Projects:[[-2.49,-5.37,1.74],[2.51,-5.31,1.81]],
 Operations:[[-2.62,-5.72,1.38],[2.57,-5.64,1.88]],
 KPI:[[-2.53,-5.44,1.61],[2.39,-5.52,1.99]],
 Review:[[-2.62,-5.51,1.94],[2.57,-5.31,1.64]]
};
type Rectangle=Pick<Surface,'x'|'z'|'width'|'depth'>;

// A one-channel contact map fits in 25 KiB. The albedo, grain and daylight
// are shared across rooms. A night switch never rebuilds these contacts.
function occlusion(surface:Rectangle,width:number,height:number){
 const values=new Uint8Array(width*height).fill(255);
 const sx=width/surface.width,sz=height/surface.depth;
 const shade=(x:number,z:number,rx:number,rz:number,strength:number)=>{
  const cx=width/2+(x-surface.x)*sx,cy=height/2-(z-surface.z)*sz;
  const dx=sx*rx,dz=sz*rz;
  const right=Math.min(width,Math.ceil(cx+dx)),top=Math.min(height,Math.ceil(cy+dz));
  for(let j=Math.max(0,Math.floor(cy-dz));j<top;j++){
   const v=(j+.5-cy)/dz;
   for(let i=Math.max(0,Math.floor(cx-dx));i<right;i++){
    const u=(i+.5-cx)/dx,p=1-u*u-v*v;
    if(p>0)values[j*width+i]*=1-strength*p*p;
   }
  }
 };
 const finish=()=>{
  const map=new DataTexture(values,width,height,RedFormat,UnsignedByteType);
  map.magFilter=map.minFilter=LinearFilter;
  map.needsUpdate=true;
  return map;
 };
 return {shade,finish};
}

export function floorContacts(room:Room){
 const {shade,finish}=occlusion(floor,160,160);
 const {x,z,width,depth}=desks[room];
 shade(0,-6.7,6.4,1.18,.66);
 for(const side of [-1,1]){
  shade(side*3.39,-3.9,.57,6.5,.46);
  const leg=x+side*(width/2-.16);
  if(room==='Review')shade(side*1.37,z,.48,.95,.86);
  else{
   shade(leg,z,.19,depth*.93,.72);
   for(const end of [-1,1])shade(leg,z+end*(depth/2-.08),.10,.13,.82);
  }
 }
 shade(x,z,width*.87,depth*.72+.82,.60);
 shade(x-.24,z+.32,width*.84,depth*.8+.5,.26);
 const chair=(x:number,z:number)=>{
  shade(x,z,.57,.51,.58);shade(x,z,.28,.25,.55);
  for(let i=0;i<5;i++)shade(x+Math.sin(i*1.25664)*.29,z+Math.cos(i*1.25664)*.29,.095,.085,.7);
 };
 if(room==='Team'){chair(-.89,-4.57);chair(.89,-4.31)}
 if(room==='Review'){
  for(const x of [-1.17,0,1.17])chair(x,-5.11);
  for(const x of [-1.76,1.76])chair(x,-2.86);
 }
 if(room==='Executive')for(const x of [-.57,.57])for(const z of [-4.9,-3.02])chair(x,z);
 if(room==='Operations')shade(-1.87,-4.21,1.28,.49,.83);
 if(room==='KPI')for(const x of [-1.43,1.43])chair(x,-3.1);
 if(room==='Projects')for(const x of [-1,0,1])chair(x,-3.1);
 for(const [px,pz] of planters[room]){
  shade(px-.07,pz+.1,.68,.6,.64);shade(px,pz,.4,.38,.94);
 }
 shade(0,-6.08,2.57,.75,.78);
 return finish();
}

export function deskContacts(room:Room){
 const desk=desks[room],{shade,finish}=occlusion(desk,192,80);
 const cup=(x:number,z:number)=>{
  shade(x-.04,z+.04,.18,.12,.45);shade(x,z,.09,.09,.92);
 };
 shade(desk.x-.35,desk.z-desk.depth*.45,desk.width,.74,.22);
 if(room==='Team'||room==='Operations'){
  const team=room==='Team',z=team?-3.32:-3.74;
  for(const x of team?[-1.08,.89]:[.67,1.79]){
   shade(x,z,.66,.42,.35);shade(x,z,.32,.2,.86);shade(x,z-.29,.43,.17,.75);
  }
  if(team){cup(.29,-3.65);shade(1.53,-3.55,.28,.29,.72)}
 }
 if(room==='Review'||room==='KPI'){
  const z=room==='Review'?-3.885:-3.96;
  shade(0,z-.04,1.76,.63,.62);shade(0,z+.10,1.62,.28,.81);
  if(room==='Review')for(const s of [-1,1]){
   shade(1.506*s,-3.85,.48,.49,.68);cup(s*1.46,-4.34);
  }
 }
 if(room==='Executive'){
  shade(0,-3.96,1.02,.21,.78);
  for(const s of [-1,1])for(const x of [-.57,.57]){
   shade(x,-3.96+.36*s,.34,.25,.66);cup(x+.27,-3.96+.32*s);
  }
 }
 if(room==='Projects')for(const x of [-1,0,1])shade(x,-3.96,.46,.29,.82);
 return finish();
}
