import {useEffect,useLayoutEffect,useRef} from 'react';
import {useFrame,useThree} from '@react-three/fiber';
import {Vector3,MathUtils} from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import type {OfficeView} from './office-visibility';
import {galleryPosition,locationOf,officeZoom,overviewEye,roomAt,step,type Room} from './office-layout';

export interface WalkPose {
 destination:Room;resetId:number;approached:Room;turn:number;
 x:number;z:number;yaw:number;pitch:number;
}
export interface Navigation {
 walkPose:{current:WalkPose|null};
 destination:Room;onApproach:(room:Room)=>void;walk:boolean;turn:number;resetId:number;reduced:boolean;
}
export function CameraRig({destination:room,onApproach,walk,walkPose,turn,resetId,reduced,travelling,viewState}:Navigation&{travelling:{current:boolean};viewState:OfficeView}){
 const {camera,gl,size,invalidate}=useThree();
 const animate=useRef<(delta:number)=>void>(()=>{});
 const previous=useRef('');
 // Update only the lens on a Walk resize. The saved pose and held keys survive.
 const zoom=officeZoom(size.width,size.height,walk);
 useLayoutEffect(()=>{
  camera.zoom=zoom;
  camera.updateProjectionMatrix();
  invalidate();
 },[camera,zoom,invalidate]);
 const aspect=walk?1:size.height/Math.max(1,size.width);
 // Publish one projection after motion and before any bay or actor is tested.
 useFrame((_,dt)=>{animate.current(dt);viewState.update(camera)},-1);
 useEffect(()=>{
  const surface=gl.domElement;
  // OrbitControls points at its own default target during construction.
  // Preserve the actual incoming direction, including a user-adjusted orbit.
  const from=camera.position.clone(),heading=camera.getWorldDirection(new Vector3());
  const sight=new Vector3(),axis=new Vector3(0,1,0);
  const controls=new OrbitControls(camera,surface);
  controls.enablePan=false;controls.minDistance=1.9;controls.maxDistance=5.1;
  controls.minPolarAngle=1.25;controls.maxPolarAngle=1.69;
  const {x,side}=locationOf(room);
  // Restrict the lens to the open front of the bay, clear of the back wall.
  const azimuth=side===1?0:Math.PI;
  controls.minAzimuthAngle=azimuth-.62;controls.maxAzimuthAngle=azimuth+.62;
  // Explicit room visits (even to the same room) and resets start a new walk.
  const last=walkPose.current;
  const resume=walk&&last?.destination===room&&last.resetId===resetId?last:null;
  let approached=resume?.approached??room;
  const moveTo=(x:number,z:number)=>{
   camera.position.set(x,1.69,z);
   if(Math.abs(z)<=1.14)return;
   const next=roomAt(x,z);
   if(approached!==next){approached=next;onApproach(next)}
  };
  const target=new Vector3(x,1.47,-4.51*side);
  // Look over the Team worker and Operations monitors in the room overview.
  const [dx,height,z]=overviewEye(room,aspect,turn);
  const eye=walk
   ?new Vector3(resume?.x??x+(room==='Review'||room==='KPI'?0:.68*side),1.69,resume?.z??-1.23*side)
   :new Vector3(x+side*dx,height,side*z);
  let yaw=resume?resume.yaw+(turn-resume.turn)*.061:(side===1?0:Math.PI)+turn*.061;
  let pitch=resume?.pitch??0;
  const direction=(angle:number,tilt:number)=>sight.set(-Math.sin(angle)*Math.cos(tilt),Math.sin(tilt),-Math.cos(angle)*Math.cos(tilt));
  const pose:WalkPose={destination:room,resetId,approached,turn,x:eye.x,z:eye.z,yaw,pitch};
  const applyWalk=()=>{
   camera.lookAt(direction(yaw,pitch).add(camera.position));
   pose.x=camera.position.x;pose.z=camera.position.z;
   pose.approached=approached;pose.yaw=yaw;pose.pitch=pitch;
   walkPose.current=pose;
  };
  const end=walk?direction(yaw,pitch):target.clone().sub(eye).normalize();
  const startYaw=Math.atan2(-heading.x,-heading.z),endYaw=Math.atan2(-end.x,-end.z);
  const startPitch=Math.asin(MathUtils.clamp(heading.y,-1,1)),endPitch=Math.asin(MathUtils.clamp(end.y,-1,1));
  const duration=Math.min(1.15,.54+from.distanceTo(eye)*.045);
  const arc=Math.atan2(Math.sin(endYaw-startYaw),Math.cos(endYaw-startYaw));
  const view=room+'-'+walk;
  let t=!previous.current||previous.current===view||reduced?1:0;
  previous.current=view;
  controls.enabled=false;
  const change=()=>invalidate();
  const arrive=()=>{
   camera.position.copy(eye);
   if(walk){applyWalk()}
   else{
    controls.target.copy(target);controls.enabled=true;controls.update();
    controls.addEventListener('change',change);
   }
   invalidate();
  };
  if(t===1)arrive();
  const pressed=new Set<string>();
  let drag:{x:number;y:number}|null=null;
  const down=(e:PointerEvent)=>{surface.focus({preventScroll:true});if(walk){drag={x:e.clientX,y:e.clientY};surface.setPointerCapture(e.pointerId)}};
  const move=(e:PointerEvent)=>{
   if(!drag||!walk||t<1)return;
   yaw-=(e.clientX-drag.x)*.005;pitch=MathUtils.clamp(pitch-(e.clientY-drag.y)*.004,-.58,.49);
   drag={x:e.clientX,y:e.clientY};
   applyWalk();invalidate();
  };
  const up=()=>{drag=null};
  const clear=()=>{pressed.clear();up()};
  const key=(e:KeyboardEvent)=>{
   if(e.altKey||e.metaKey||e.ctrlKey)return;
   const k=e.key.toLowerCase();
   if(!['arrowup','arrowdown','arrowleft','arrowright','w','a','s','d'].includes(k))return;
   e.preventDefault();
   if(walk){
    if(e.type==='keydown')pressed.add(k);else pressed.delete(k);
    invalidate();
   }else if(e.type==='keydown'&&t===1){
    const offset=sight.subVectors(camera.position,target);
    if(k==='a'||k==='arrowleft'||k==='d'||k==='arrowright')offset.applyAxisAngle(axis,k==='a'||k==='arrowleft'?-.11:.11);
    else offset.multiplyScalar(k==='w'||k==='arrowup'?.90:1.1);
    camera.position.copy(target).add(offset);controls.update();
   }
  };
  surface.tabIndex=0;surface.addEventListener('pointerdown',down);surface.addEventListener('pointermove',move);
  surface.addEventListener('pointerup',up);surface.addEventListener('pointercancel',up);
  surface.addEventListener('keydown',key);surface.addEventListener('keyup',key);
  surface.addEventListener('blur',clear);window.addEventListener('blur',clear);
  const nudge=(e:Event)=>{
   if(!walk||t<1)return;
   const dir=(e as CustomEvent<string>).detail;
   if(dir==='left'||dir==='right')yaw+=dir==='left'?.26:-.26;
   else{
    const d=dir==='forward'?.38:-.38,p=step(camera.position.x,camera.position.z,-Math.sin(yaw)*d,-Math.cos(yaw)*d);
    moveTo(p.x,p.z);
   }
   applyWalk();invalidate();
  };
  surface.addEventListener('office-step',nudge);
  animate.current=dt=>{
   travelling.current=t<1||(walk&&pressed.size>0);
   if(t<1){
    t=Math.min(1,t+Math.min(dt,.12)/duration);
    const u=t*t*(3-2*t),a=startYaw+arc*u;
    galleryPosition(from,eye,t,camera.position);
    camera.position.y=MathUtils.lerp(from.y,eye.y,u);
    camera.lookAt(direction(a,MathUtils.lerp(startPitch,endPitch,u)).add(camera.position));
    if(t===1)arrive();else invalidate();
   }
   if(!walk||!pressed.size||t<1)return;
   const dir=(k:string)=>Number(pressed.has(k)),speed=Math.min(dt,.05)*2.7;
   yaw+=(dir('arrowleft')-dir('arrowright'))*speed*.72;
   const f=dir('w')+dir('arrowup')-dir('s')-dir('arrowdown'),r=dir('d')-dir('a');
   const scale=speed/Math.max(1,Math.hypot(f,r));
   const pos=step(camera.position.x,camera.position.z,scale*(r*Math.cos(yaw)-f*Math.sin(yaw)),scale*(-r*Math.sin(yaw)-f*Math.cos(yaw)));
   moveTo(pos.x,pos.z);applyWalk();invalidate();
  };
  invalidate();
  return ()=>{
   travelling.current=false;
   controls.removeEventListener('change',change);controls.dispose();
   surface.removeEventListener('pointerdown',down);surface.removeEventListener('pointermove',move);
   surface.removeEventListener('pointerup',up);surface.removeEventListener('pointercancel',up);surface.removeEventListener('office-step',nudge);
   surface.removeEventListener('keydown',key);surface.removeEventListener('keyup',key);
   surface.removeEventListener('blur',clear);window.removeEventListener('blur',clear);
  };
 },[camera,gl,room,onApproach,walk,walkPose,turn,resetId,aspect,invalidate,reduced,travelling]);
 return null;
}
